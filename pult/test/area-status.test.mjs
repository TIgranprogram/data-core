import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { areaStatusFixture, runAreaStatusTestIsolated, files, lastDate, olderDate } from './area-status-git.fixture.mjs';

test('состояние участков доступно с ключом, различает проверки и только читает реестр', async t => {
  if (runAreaStatusTestIsolated(t, import.meta.url)) return;
  const fixture = areaStatusFixture(t);
  const { pult, root, commit, git, write } = fixture;
  const port = await pult.listen(0);
  const url = `http://127.0.0.1:${port}/api/area-status`;
  const auth = { 'X-Pult-Token': pult.token };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'X-Pult-Token': 'bad-token' } })).status, 401);
  assert.equal((await fetch(url, { headers: { ...auth, Origin: 'https://foreign.invalid' } })).status, 403);
  assert.equal((await fetch(url, { headers: auth, method: 'POST' })).status, 404);
  const before = git('status', '--porcelain', '--untracked-files=all');
  const registry = path.join(root, 'tools', 'registry');
  const contents = () => fs.readdirSync(registry).map(file => fs.readFileSync(path.join(registry, file), 'utf8'));
  const previous = contents();

  async function read() {
    const res = await fetch(url, { headers: auth });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const { items } = await res.json();
    return Object.fromEntries(items.map(area => [area.id, area]));
  }
  const areas = await read();
  assert.deepEqual(areas.admin, {
    id: 'admin', title: 'Администрирование', state: 'passed',
    check: { source: 'dc-check', date: lastDate, commit },
  });
  assert.equal(areas.requests.title, 'Заявки');
  assert.equal(areas.requests.state, 'findings', 'актуальная находка сохраняется при более позднем PASS другого источника');
  assert.deepEqual(areas.requests.check, { source: 'dc-audit', date: olderDate, commit });
  assert.equal(areas['server-common'].state, 'stale');
  assert.deepEqual(areas['server-common'].check, { source: 'dc-check', date: lastDate, commit });
  assert.deepEqual(areas['server-db'], { id: 'server-db', title: 'База данных', state: 'empty', check: null });
  assert.deepEqual(areas.pult, { id: 'pult', title: 'Пульт', state: 'empty', check: null });
  assert.deepEqual(contents(), previous);
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), before);
  assert.equal(pult.jobs.size, 0);

  write(files.admin, 'Изменение после проверки');
  const dirty = await read();
  assert.equal(dirty.admin.state, 'stale');
  assert.equal(dirty.admin.check.commit, commit);
  assert.equal(dirty.requests.state, 'findings');
});
