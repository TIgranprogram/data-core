// node --test tools/dc.test.mjs — разбор и форматирование dc, без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, CHECK_PULT_TESTS, parseErrors, formatErrors, parseFill, parseGitStatus, parseAheadBehind, lastTestLog, parseJest, fmtTime, orderStats, listLocalAppTests, parseGateArgs } from './dc.mjs';
import { areaCheckSnapshot, areaGatePack, formatAreaGate, hasLocalReport, readAreaCoverage, readAreaGate, recordAreaCheck, summarizeAreaGate, unverifiedReleaseAreas } from './area-gate.mjs';
import { atlasCodeHashes } from './atlas-code.mjs';

const sample = JSON.stringify({ items: [
  { count: 8, lastAt: '2026-10-30T13:32:10.852Z', message: 'Медленно: products 7907 мс', name: 'SlowScreen', section: 'products', sampleStack: 'первая\nвторая' },
  { count: 3, lastAt: '2026-10-30T09:12:56.262Z', message: 'FN.x is not a function', name: 'TypeError', section: 'stock', sampleStack: 'TypeError\n at' },
] });

test('parseErrors: разбор и мусор', () => {
  assert.equal(parseErrors(sample).length, 2);
  assert.equal(parseErrors('не json'), null);
  assert.equal(parseErrors('{"a":1}'), null);
});

test('formatErrors: стек только у SlowScreen, лимит строк', () => {
  const l = formatErrors(parseErrors(sample));
  assert.equal(l.length, 3);
  assert.match(l[0], /^8× Медленно: products 7907 мс · products · /);
  assert.equal(l[1], '    ↳ первая');
  const many = parseErrors(JSON.stringify({ items: Array.from({ length: 30 }, () => ({ count: 1, message: 'm', name: 'E', lastAt: '2026-01-01T00:00:00Z' })) }));
  assert.equal(formatErrors(many).length, 10);
});

test('parseFill: топ-5 по убыванию', () => {
  const j = JSON.stringify({ total: 30, groups: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ area: 'A', title: 't' + n, count: n })) });
  const f = parseFill(j);
  assert.equal(f.groups.length, 5);
  assert.equal(f.groups[0].count, 7);
  assert.equal(parseFill('x'), null);
});

test('git: статус и отставание', () => {
  assert.deepEqual(parseGitStatus(' M a.js\n?? b\n?? c\nA  d\n'), { changed: 2, untracked: 2 });
  assert.deepEqual(parseAheadBehind('1\t3\n'), { ahead: 1, behind: 3 });
  assert.equal(parseAheadBehind('fatal'), null);
});

test('TEST-LOG и jest', () => {
  assert.match(lastTestLog('| дата |\n| 2026-10-29 | база | full: ok | — |\n| 2026-10-30 | поверх | full: tsc 0 | — |'), /^2026-10-30: full: tsc 0/);
  assert.equal(lastTestLog('нет'), null);
  assert.equal(parseJest('Test Suites: 2 passed\nTests:       5 passed, 5 total').tests, '5 passed, 5 total');
});

test('fmtTime: неверная дата', () => {
  assert.equal(fmtTime('мусор'), '—');
  assert.match(fmtTime('2026-10-30T13:32:00Z'), /^\d\d\.10 \d\d:\d\d$/);
});

test('backupWord: возраст копии из /api/health', async () => {
  const { backupWord } = await import('./dc.mjs');
  assert.deepEqual(backupWord(JSON.stringify({ details: { backup: { status: 'up', ageHours: 5 } } })), { bad: false, text: '5 ч' });
  assert.equal(backupWord(JSON.stringify({ error: { backup: { status: 'down', ageHours: 40 } } })).bad, true);
  assert.equal(backupWord('').text, 'не отвечает');
});

import { cmdStatus } from './dc.mjs';
test('T23: dc status — отдельный live transport; в тесте только fake GET/curl', () => {
  const calls = [], lines = [];
  const code = cmdStatus({
    prodGetFn: (route) => { calls.push(['GET', route]); return { ok: true, text: JSON.stringify({ status: 'ok', info: { backup: { ageHours: 1 } } }) }; },
    runFn: (file, args) => { calls.push([file, ...args]); return { code: 0, stdout: file === 'git' ? 'abcdef0' : JSON.stringify({ v: 'abcdef0', n: 1, date: '2026-11-03' }) }; },
    sayFn: (s) => lines.push(s), logFn() {}, testLogFn: () => 'fake unit', nightFn: () => 'fake night',
  });
  assert.equal(code, 0); assert.deepEqual(calls[0], ['GET', '/api/health']);
  assert.equal(calls[1][0], 'curl'); assert.ok(calls[1].at(-1).endsWith('/app/version.json'));
  assert.match(lines[0], /Прод: health ok/);
});
test('T23: check и full не вызывают dc status неявно', () => {
  const source = fs.readFileSync(new URL('dc.mjs', import.meta.url), 'utf8');
  for (const [start, end] of [['function cmdCheck()', 'export function cmdStatus'], ['function cmdFull()', 'function cmdLogs']]) assert.doesNotMatch(source.slice(source.indexOf(start), source.indexOf(end)), /cmdStatus\s*\(|['"]status['"]|prodGet\s*\(/);
});

test('C317: dc check берёт PWA и админку, рисунок паспорта проверяется отдельно', () => {
  const tests = listLocalAppTests().map(file => file.replaceAll('\\', '/'));
  assert.ok(fs.existsSync(new URL('../backend/pwa/sections/passports/modules.test.mjs', import.meta.url)));
  assert.ok(!tests.includes('backend/pwa/sections/passports/modules.test.mjs'));
  assert.ok(tests.includes('backend/pwa/sections/passports/funnel/pick-steps.test.mjs'));
  assert.ok(tests.includes('backend/admin/control-switch.test.mjs'));
  assert.ok(tests.includes('backend/admin/c240-role-stock-views.test.mjs'));
});

test('C317: все открытые строки главного плана видимы хотя бы в одном штатном gate', async t => {
  const { NODES } = await import('../backend/pwa/sections/atlas-data.js');
  const { total, covered, missing } = readAreaCoverage(ROOT, NODES);
  t.diagnostic(`Охват открытого плана: ${covered}/${total}`);
  assert.deepEqual(missing, [], `Нет участка dc gate: ${missing.map(({ id, line }) => id + '@' + line).join(', ')}`);
});

test('C317: обычный dc check включает каталог со справкой и оба теста плана', () => {
  for (const file of ['pult/test/catalog.test.mjs', 'pult/test/project-plan.test.mjs', 'tools/dc.test.mjs']) {
    assert.ok(CHECK_PULT_TESTS.includes(file), file);
  }
});

test('orderStats: экран чист, если его файлов нет среди нарушений', () => {
  const st = orderStats({ total: 7, byFile: { 'backend/pwa/sections/home.js': 3, 'backend/pwa/sections/products/a.js': 2, 'backend/pwa/ui/base.css': 2 } }, ['home.js', 'products', 'qr.js', 'chat.js']);
  assert.deepEqual(st, { pct: 50, clean: 2, screens: 4, violations: 7 });
});

test('C128: журнал берёт последний коммит участка, включает удаление и читает отметки карты', t => {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'dc-area-gate-')));
  assert.equal(path.dirname(root), temp);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (args, env = process.env) => execFileSync('git', ['--no-optional-locks',
    '-c', 'user.name=DataCore fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(root, '.git', 'hooks'),
    ...args,
  ], { cwd: root, env, encoding: 'utf8', windowsHide: true }).trim();
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const commit = (message, date) => {
    git(['add', '-A']);
    git(['commit', '--quiet', '-m', message], { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    return git(['rev-parse', 'HEAD']);
  };
  const nodes = [
    { id: 'stock', code: ['backend/src/modules/supply'] },
    { id: 'requests', code: ['backend/src/modules/supply/requests'] },
    { id: 'home', code: ['backend/pwa/sections/home.js'] },
    { id: 'orders', code: ['backend/src/modules/orders'] },
  ];
  const update = 'backend/src/modules/supply/requests/строка заказа.ts';
  const removed = 'backend/src/modules/supply/requests/obsolete.ts';
  const reviewsFile = 'tools/atlas-code-reviewed.json';
  git(['init', '--quiet']);
  write('starozhil/PLAN.md', '# Учебный план\n');
  write(update, '0');
  write(removed, '0');
  write('backend/src/modules/supply/items.ts', '0');
  write('backend/pwa/sections/home.js', '0');
  write('backend/src/modules/orders/orders.ts', '0');
  write('tools/dc-fixture.mjs', '0');
  const initial = commit('initial', '2026-11-26T10:00:00+03:00');
  write(reviewsFile, JSON.stringify(atlasCodeHashes(root, nodes.filter(node => node.id !== 'orders'))));
  write(update, '1');
  fs.unlinkSync(path.join(root, removed));
  const changed = commit('requests', '2026-11-27T11:30:00+03:00');
  write('backend/src/modules/orders/orders.ts', '1');
  write('tools/logs/routine.txt', 'skip');
  commit('orders', '2026-11-28T10:00:00+03:00');
  write('backend/admin/new.js', 'без коммита');
  const before = git(['status', '--porcelain']);
  const marks = fs.readFileSync(path.join(root, reviewsFile), 'utf8');

  const areas = readAreaGate(root, nodes);
  const byId = Object.fromEntries(areas.map(area => [area.id, area]));
  assert.deepEqual(byId.requests, { id: 'requests', n: 1, mapStatus: 'changed', change: {
    commit: changed, date: '2026-11-27T11:30:00+03:00', files: [removed, update],
  }, checks: {}, open: [] });
  assert.equal(byId.stock.change.commit, initial, 'вложенный участок сохраняет своего владельца');
  assert.equal(byId.stock.mapStatus, 'changed', 'сверка карты охватывает вложенный код по своим префиксам');
  assert.equal(byId.home.mapStatus, 'current');
  assert.equal(byId.orders.mapStatus, 'missing');
  assert.equal(byId['tools-dc'].change.commit, changed, 'история игнорирует logs по общей схеме');
  assert.equal(byId['tools-dc'].mapStatus, 'outside');
  assert.equal(byId.admin.change, null, 'для нового файла нет истории HEAD');
  assert.equal(git(['status', '--porcelain']), before);
  assert.equal(fs.readFileSync(path.join(root, reviewsFile), 'utf8'), marks);

  const todo = formatAreaGate(areas, 'next');
  assert.equal(todo.code, 0);
  assert.match(todo.lines.slice(2).join('\n'), /^requests .+\nstock .+\norders .+$/);
  assert.deepEqual(JSON.parse(formatAreaGate(areas, 'next', { json: true }).lines[0]), todo.lines.slice(2));
  assert.deepEqual(JSON.parse(formatAreaGate([], 'next', { json: true }).lines[0]), []);
  assert.match(summarizeAreaGate(areas), /сверено 1, ждут сверки 3.*актуальными тестами 0/);
  assert.match(formatAreaGate(areas, 'requests').lines.join('\n'), /строка заказа\.ts/);
  assert.equal(formatAreaGate(areas, 'no-such-area').code, 1);

  const check = { commit: git(['rev-parse', 'HEAD']), date: '2026-11-28T10:00:00+03:00', result: 'passed', report: 'tools/logs/fixture.log' };
  assert.equal(hasLocalReport(root, 'backend/admin'), false, 'каталог не является доказательством');
  assert.equal(hasLocalReport(root, '../'), false, 'цели за корнем проекта не сверяются');
  recordAreaCheck(root, byId.requests, check);
  assert.deepEqual(areaCheckSnapshot(root).paths, ['backend/admin/new.js'], 'новая запись не помечает сам код изменённым');
  const withoutReport = readAreaGate(root, nodes).find(area => area.id === 'requests');
  assert.deepEqual(withoutReport.checks['dc-check'], {
    ...check, changed, codeCurrent: true, reportAvailable: false, current: false,
  });
  assert.match(formatAreaGate([withoutReport], 'requests').lines.join('\n'), /не подтверждена · отчёт недоступен/);
  assert.ok(unverifiedReleaseAreas(root, nodes, initial).includes('requests'));
  write(check.report, 'локальный отчёт');
  const verified = readAreaGate(root, nodes).find(area => area.id === 'requests');
  assert.equal(verified.checks['dc-check'].codeCurrent, true);
  assert.equal(verified.checks['dc-check'].reportAvailable, true);
  assert.equal(verified.checks['dc-check'].current, true);
  const unverified = unverifiedReleaseAreas(root, nodes, initial);
  assert.ok(unverified.includes('orders') && !unverified.includes('requests'));
  fs.unlinkSync(path.join(root, check.report));
  assert.equal(readAreaGate(root, nodes).find(area => area.id === 'requests').checks['dc-check'].current, false);
  assert.ok(unverifiedReleaseAreas(root, nodes, initial).includes('requests'), 'удалённый отчёт возвращает участок в advisory');
  write(check.report, 'локальный отчёт снова доступен');
  recordAreaCheck(root, byId.requests, { ...check, result: 'findings' }, 'screen-walk');
  assert.ok(unverifiedReleaseAreas(root, nodes, initial).includes('requests'), 'актуальный отказ виден вместе с успешной проверкой');
  const pack = areaGatePack(verified, nodes, [['stock', 'requests'], ['requests', 'home']]);
  assert.deepEqual(pack.related, ['stock', 'home']);
  assert.equal(pack.checks[0][1].commit, check.commit);
  const withEtalon = areaGatePack(verified, nodes, [], { etalon: 'Действующий экран', entries: ['backend/pwa/main.js'] });
  assert.equal(withEtalon.etalon, 'Действующий экран');
  assert.equal(withEtalon.files[0], 'backend/pwa/main.js');
  const large = areaGatePack({ ...verified, open: Array.from({ length: 100 }, () => 'длинное название задачи '.repeat(5)) }, nodes, []);
  assert.ok(large.truncated && Buffer.byteLength(JSON.stringify(large)) <= 4096);
  write(update, '2');
  write('starozhil/PLAN.md', '## Код\n### Границы\n- [ ] **C100** · Проверить backend/src/modules/orders/orders.ts\n- [x] **C101** · Старый тест orders.ts\n- [ ] **C156** · Локальная разработка · участок: tools-dc\n- [ ] **C317** · Охват ворот · участок: tools-dc, local-ai\n- [ ] **C317-HIDDEN** · Невидимая строка · участок: ghost\n');
  assert.match(readAreaGate(root, nodes).find(area => area.id === 'orders').open.join(), /starozhil\/PLAN\.md:3 C100 · готово к работе · Проверить/);
  const tooling = readAreaGate(root, nodes).find(area => area.id === 'tools-dc');
  assert.match(tooling.open.join('\n'), /:5 C156\b[\s\S]*:6 C317\b/);
  assert.deepEqual(readAreaCoverage(root, nodes), {
    total: 4, covered: 3, missing: [{ id: 'C317-HIDDEN', line: 7 }],
  });
  const dirty = readAreaGate(root, nodes).find(area => area.id === 'requests');
  assert.equal(dirty.checks['dc-check'].current, false, 'старый тест не относится к локальной правке');
  write('starozhil/PLAN.md', '## Код\n### Границы\n- [x] **C100** · Остаток закрыт\n');
  assert.deepEqual(readAreaCoverage(root, nodes), { total: 0, covered: 0, missing: [] });
});

test('parseGateArgs: свой запуск, чужой источник с отчётом, --since и ошибки', () => {
  assert.deepEqual(parseGateArgs(['requests', '--json']), { release: null, id: 'requests', json: true, record: null, report: null, result: null });
  assert.equal(parseGateArgs(['requests', '--record']).record, 'dc-check');
  assert.deepEqual(parseGateArgs(['requests', '--record', 'ai-tester', '--report', 'tools/logs/x.md', '--result', 'passed']),
    { release: null, id: 'requests', json: false, record: 'ai-tester', report: 'tools/logs/x.md', result: 'passed' });
  assert.equal(parseGateArgs(['--record=starozhil', '--report', 'docs/crew/x.md', '--result', 'findings', 'requests']).record, 'starozhil');
  assert.equal(parseGateArgs(['--since', '4cff0608']).release, '4cff0608');
  assert.ok(parseGateArgs(['requests', '--report']).error);
  assert.ok(parseGateArgs(['requests', '--bogus']).error);
  assert.ok(parseGateArgs(['--since']).error);
});
