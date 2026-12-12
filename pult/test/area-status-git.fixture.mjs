import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

export function areaStatusFixture(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'pult-area-status-')));
  assert.equal(path.dirname(root), temp);
  let pult;
  t.after(async () => {
    try { await pult?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  const git = (...args) => execFileSync('git', ['--no-optional-locks',
    '-c', 'user.name=DataCore fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(root, '.git', 'hooks'),
    ...args,
  ], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  git('init', '--quiet');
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
  return { root, pult, commit, git, write };
}
