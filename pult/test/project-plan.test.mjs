import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import devlog from '../../backend/scripts/devlog-import.js';
import { readAreaGate } from '../../tools/area-gate.mjs';
import plan from '../../tools/starozhil/project-plan.cjs';
import { createPult } from '../server.mjs';
import { areaStatusFixture } from './area-status-git.fixture.mjs';

test('единый план сохраняет ID и статус после перезапуска Пульта и повторной сверки', async t => {
  const { root, write, pult, exec, withEnv } = areaStatusFixture(t);
  const before = '## Код\n### Контракты\n- [~] **C048-8** · Проверить сохранение · QA · M · P2 · На проверке · участок: admin\n'
    + '- [x] **C048** · Исторический ключ этого номера зарезервирован за C048-8\n';
  write(plan.planFile, before);
  write('docs/TASKS.md', '- [ ] C048-8 старая запись backend/admin/orders.js\n');
  write('docs/BACKLOG.md', '- [ ] C048-8 другая запись backend/admin/orders.js\n');
  fs.mkdirSync(path.join(root, 'tools/starozhil'), { recursive: true });
  for (const name of ['tasks-facts.mjs', 'project-plan.cjs', 'lib.mjs']) {
    fs.copyFileSync(new URL('../../tools/starozhil/' + name, import.meta.url), path.join(root, 'tools', 'starozhil', name));
  }
  async function readView(server, port) {
    const res = await fetch(`http://127.0.0.1:${port}/api/project-plan`, { headers: { 'X-Pult-Token': server.token } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return (await res.json()).items;
  }
  function readOtherViews() {
    const result = exec(process.execPath, ['tools/starozhil/tasks-facts.mjs']);
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const facts = fs.readFileSync(path.join(root, 'tools/logs/starozhil/tasks-facts.md'), 'utf8');
    return {
      open: withEnv(() => readAreaGate(root, [])).find(area => area.id === 'admin').open,
      facts: facts.split('\n').filter(line => line.startsWith('| 3 |')),
      archive: devlog.readTasks(root, { C048: 'C048-8' }).map(({ key, status }) => [key, status]),
    };
  }
  const port = await pult.listen(0);
  const url = `http://127.0.0.1:${port}/api/project-plan`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'X-Pult-Token': pult.token } })).status, 404);
  const initial = await readView(pult, port);
  assert.deepEqual(initial.map(row => [row.id, row.state]), [['C048-8', 'на проверке'], ['C048', 'принято']]);
  const { open, facts, archive } = readOtherViews();
  assert.equal(open.length, 1);
  assert.match(open[0], /C048-8 · на проверке/);
  assert.equal(facts.length, 1);
  assert.match(facts[0], /на проверке \| C048-8/);
  assert.deepEqual(archive, [['task:C048', 'open']]);

  write(plan.planFile, before.replace('[~]', '[x]').replace('На проверке', 'Принято'));
  await pult.close();
  const restarted = createPult({ root, machine: {} });
  t.after(() => restarted.close());
  const newPort = await restarted.listen(0);
  for (let i = 0; i < 2; i++) {
    const rows = await readView(restarted, newPort);
    assert.deepEqual(rows.map(row => [row.id, row.state]), [['C048-8', 'принято'], ['C048', 'принято']]);
    assert.deepEqual(readOtherViews(), { open: [], facts: [], archive: [['task:C048', 'done']] });
  }
});

test('повтор главного ID виден всем читателям как ошибка плана', () => {
  const line = '- [ ] **ЗА-5** · Проверить приёмку';
  assert.throws(() => plan.parsePlan(['## Данные', '### Сохранение', line, line].join('\n')), /уникальность ЗА-5/);
  assert.throws(() => plan.parsePlan(['## Данные', '### Сохранение', line + ' · Принято'].join('\n')), /состояние ЗА-5 расходятся/);
});

test('Пульт читает только локальный документ, привязанный к указанной строке плана', async t => {
  const { root, write, pult } = areaStatusFixture(t);
  const header = '## Код\n### Контракты\n';
  write(plan.planFile, header
    + '- [ ] **C317** · Проверить план · [ТЗ](../docs/TASKS.md) · [Архив](../docs/old.md) · [Выход](../docs/../backend/private.md) · [Копия](../docs/alias/private.md)\n'
    + '- [ ] **C318** · Сверить отдельный отчёт · [Отчёт](../docs/other.md)\n');
  write('docs/TASKS.md', '# Учебное ТЗ\n<script>только текст</script>');
  write('docs/other.md', 'Другой отчёт');
  write('backend/private.md', 'Учебный файл за пределами docs');
  fs.symlinkSync(path.join(root, 'backend'), path.join(root, 'docs', 'alias'), 'junction');
  const port = await pult.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const headers = { 'X-Pult-Token': pult.token };
  const endpoint = (task, href) => `${origin}/api/project-plan/document?${new URLSearchParams({ task, href })}`;
  const document = (task, href) => fetch(endpoint(task, href), { headers });
  const { items } = await (await fetch(origin + '/api/project-plan', { headers })).json();
  assert.deepEqual(items[0].links.map(link => link.label), ['ТЗ', 'Архив', 'Копия']);
  const res = await document('C317', '../docs/TASKS.md');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { file: 'docs/TASKS.md', text: '# Учебное ТЗ\n<script>только текст</script>' });
  const missing = await document('C317', '../docs/old.md');
  assert.equal(missing.status, 404);
  assert.match((await missing.json()).error, /архив|отсутствует/);
  for (const href of ['../docs/../backend/private.md', '../docs/other.md', '../docs/alias/private.md', 'https://example.invalid/TZ.md']) {
    assert.equal((await document('C317', href)).status, 404);
  }
  assert.equal((await fetch(endpoint('C317', '../docs/TASKS.md') + '&t=' + pult.token)).status, 401);
  assert.equal((await fetch(endpoint('C317', '../docs/TASKS.md'), { method: 'POST', headers })).status, 404);
});

test('новая строка плана управляет экспортом, прежние и снятые ключи сохраняют владельца', t => {
  const { root, write } = areaStatusFixture(t);
  const header = '## Код\n### Контракты\n';
  const first = '- [~] **C048-8** · Проверить остаток';
  const second = '- [ ] **ПРИЁМ-2** · Подтвердить выбор · архив: receipt-2';
  const keys = { C048: 'C048-8', AIT: null };
  const read = () => devlog.readTasks(root, keys).map(item => [item.key, item.status]);
  write(plan.planFile, [header, first, second].join('\n'));
  assert.deepEqual(read(), [['task:C048', 'open'], ['task:receipt-2', 'open']]);
  write(plan.planFile, [header, first, second.replace('[ ]', '[x]')].join('\n'));
  for (let i = 0; i < 2; i++) assert.deepEqual(read(), [['task:C048', 'open'], ['task:receipt-2', 'done']]);
  for (const key of ['C048', 'AIT']) {
    write(plan.planFile, [header, first, second.replace('receipt-2', key)].join('\n'));
    assert.throws(read, /уже занят/);
  }
  write(plan.planFile, header + second);
  assert.throws(read, /отсутствует C048-8/);
});
