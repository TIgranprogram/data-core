import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitFixture } from '../../tools/test-support/git-fixture.mjs';
import { createPult } from '../server.mjs';
import * as catalog from '../catalog.mjs';

export const files = {
  admin: 'backend/admin/area-fixture.js',
  pult: 'pult/ui/area-fixture.js',
  requests: 'backend/pwa/sections/requests.js',
  'server-common': 'backend/src/common/area-fixture.ts',
  'server-db': 'backend/src/database/area-fixture.ts',
};
export const lastDate = '2026-11-29T13:05:00+03:00';
export const olderDate = '2026-11-28T12:59:00+03:00';
export const reportFile = 'tools/logs/fixture-area-report.log';

export function runAreaStatusTestIsolated(t, url) {
  if (process.env.DC_TEST_AREA_STATUS_ISOLATED === '1') return false;
  const fixture = createGitFixture(t, 'pult-area-http-');
  // Импорт карты асинхронный. Очищенное окружение принадлежит только дочернему Node.
  const env = { ...fixture.env, DC_TEST_AREA_STATUS_ISOLATED: '1' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', fileURLToPath(url)], {
    cwd: fixture.root, env, encoding: 'utf8', windowsHide: true, timeout: 45_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /(?:# pass|ℹ pass) 1\b/u, result.stdout);
  return true;
}
export function areaStatusFixture(t) {
  let pult;
  t.after(() => pult?.close());
  const fixture = createGitFixture(t, 'pult-area-status-');
  const { root, git } = fixture;
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  fs.mkdirSync(path.join(root, 'backend', 'scripts'), { recursive: true });
  for (const file of Object.values(files)) write(file, 'Учебный файл\n');
  write('tools/atlas-code-reviewed.json', '{}\n');
  write('tools/dc.mjs', '');
  write('starozhil/PLAN.md', '# Учебный план\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  write(reportFile, 'Учебное подтверждение\n');
  const check = (date, result, changed = commit) => ({ date, commit, changed, result, report: reportFile });
  const register = (id, checks) => write('tools/registry/' + id + '.json', JSON.stringify({ checks, open: [] }));
  register('admin', { 'dc-audit': check(olderDate, 'findings', null), 'dc-check': check(lastDate, 'passed') });
  register('requests', {
    'dc-check': check(lastDate, 'passed'), 'dc-audit': check(olderDate, 'findings'),
    legacy: check('2026-11-27T12:59:00+03:00', 'findings'),
  });
  register('server-common', { 'dc-audit': check(olderDate, 'findings', null), 'dc-check': check(lastDate, 'passed', null) });
  const sampleCatalog = { ...catalog, COMMANDS: catalog.COMMANDS.filter(command => command.run.open), NOT_ON_BUTTONS: { 'tools/dc.mjs': 'учебный файл' } };
  pult = createPult({ root, catalog: sampleCatalog, machine: {}, statusFn: async () => ({ gateFiles: [], branch: 'учебная' }) });
  return { ...fixture, pult, commit, write };
}
