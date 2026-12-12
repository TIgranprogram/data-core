import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fromJest, verifyFullE2e } from './lib/full-e2e.mjs';
import { createGitFixture } from '../../tools/test-support/git-fixture.mjs';
import { fullGroups, groupEnvironment, runFullE2e } from '../../tools/night/full-e2e.mjs';
import { chooseTestLoopbackPort, parseNetshDynamicRange } from '../../tools/night/loopback-port.mjs';

const reportFile = 'docs/crew/C123-fixture/evidence/full-e2e.json';
const journal = '| сегодня | полный E2E | [Итог](crew/C123-fixture/evidence/full-e2e.json) |';
const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');

function fixture(t, { changes = { 'backend/src/sample.ts': '// Дельта' }, size = 'L' } = {}) {
  const { root: dir, git, env, withEnv } = createGitFixture(t, 'dc-full-proof-');
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = message => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD').trim(); };
  write('deploy/synology/preflight.sh', source('preflight.sh'));
  write('deploy/synology/lib/full-e2e.mjs', source('lib/full-e2e.mjs'));
  write('backend/scripts/review-scope.mjs', '');
  write('backend/scripts/check-map.mjs', '');
  write('tools/dc.mjs', '');
  write('tools/check-backend-deps.mjs', source('../../tools/check-backend-deps.mjs'));
  write('bin/npx', '#!/usr/bin/env bash\necho "Tests: 1 passed"\n');
  chmodSync(path.join(dir, 'bin/npx'), 0o755);
  write('backend/test/jest-e2e.json', source('../../backend/test/jest-e2e.json'));
  write('backend/test/e2e/sample.e2e-spec.ts', '/* набор */');
  write('.gitignore', 'node_modules/\n');
  const lock = "lockfileVersion: '9.0'\n";
  write('backend/package.json', '{}');
  write('backend/pnpm-lock.yaml', lock);
  write('backend/node_modules/.pnpm/lock.yaml', lock);
  write('backend/node_modules/fixture/package.json', '{"version":"1.0.0"}');
  write('backend/node_modules/jest/bin/jest.js', "console.log(JSON.stringify([require('path').resolve('test/e2e/sample.e2e-spec.ts')]));");
  write('docs/TEST-LOG.md', '');
  const base = commit('Подготовка');
  git('tag', 'release-fixture');
  git('remote', 'add', 'origin', '.');
  for (const [file, contents] of Object.entries(changes)) {
    write(file, contents);
    if (file === 'backend/pnpm-lock.yaml') write('backend/node_modules/.pnpm/lock.yaml', contents);
  }
  const tested = commit(`fix: изменить кандидат\n\nКласс: ${size}`);
  const jest = { success: true, numTotalTests: 2, numPassedTests: 2, numRuntimeErrorTestSuites: 0,
    numFailedTestSuites: 0, numPendingTestSuites: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    numTotalTestSuites: 1, numPassedTestSuites: 1, testResults: [{ name: path.join(dir, 'backend/test/e2e/sample.e2e-spec.ts') }] };
  const report = fromJest(dir, tested, jest);
  const publish = (data = report) => {
    write(reportFile, JSON.stringify(data));
    write('docs/TEST-LOG.md', journal);
    commit('docs: записать результат');
  };
  const run = () => {
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    const bin = path.join(dir, 'bin');
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path');
    assert.ok(pathKey, 'Для фикстуры preflight нужен PATH');
    return withEnv(() => spawnSync(bash, ['deploy/synology/preflight.sh'], { cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { ...env, [pathKey]: bin + path.delimiter + env[pathKey] } }));
  };
  const verify = () => withEnv(() => verifyFullE2e(dir));
  return { dir, git, write, commit, base, tested, jest, report, publish, run, verify };
}

test('preflight останавливает выпуск с новой текстовой отметкой о старом E2E', t => {
  const f = fixture(t);
  f.write('docs/TEST-LOG.md', '| сегодня | e2e ✅ для другой версии |');
  f.commit('docs: обновить журнал');
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /нет ссылки на crew/);
});

test('preflight блокирует запуск нативных проверок при устаревшем снимке зависимостей', t => {
  const f = fixture(t);
  f.write('backend/node_modules/.pnpm/lock.yaml', "lockfileVersion: '8.0'\n");
  f.write('bin/npx', '#!/usr/bin/env bash\necho "NATIVE_TESTS_LAUNCHED"\nexit 99\n');
  const result = f.run();
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, /npx pnpm@9\.15\.0 install --frozen-lockfile/);
  assert.match(output, /ВОРОТА: СТОП — зависимости backend/);
  assert.doesNotMatch(output, /NATIVE_TESTS_LAUNCHED/);
});

test('тот же preflight допускает документацию о прогоне при совпадении входов', t => {
  const f = fixture(t);
  f.publish();
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /E2E [a-f0-9]{12}: 1 наборов, 2 тестов/);
  assert.match(result.stdout, /ВОРОТА: ОК/);
});

const dependencyChanges = {
  'backend/package.json': '{"dependencies":{"fixture":"1.0.0"}}\n',
  'backend/pnpm-lock.yaml': "lockfileVersion: '9.0'\n# Новая версия фикстуры\n",
};

for (const [file, contents] of Object.entries(dependencyChanges)) {
  test(`preflight требует полный E2E при изменении ${file} и последующем коммите документации`, t => {
    const f = fixture(t, { changes: { [file]: contents }, size: 'S' });
    f.write('docs/work-note.md', 'Сопровождение');
    f.commit('docs: добавить сопровождение');
    const missing = f.run();
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    assert.match(missing.stdout + missing.stderr, /нет ссылки на crew/);
  });
}

test('preflight проверяет свежесть и полноту E2E отчёта после изменения зависимостей', t => {
  const f = fixture(t, { changes: dependencyChanges, size: 'S' });
  f.publish({ ...f.report, commit: f.base });
  const stale = f.run();
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stdout + stale.stderr, /После прогона изменился вход: backend\//);

  f.publish({ ...f.report, skippedTests: 1 });
  const incomplete = f.run();
  assert.equal(incomplete.status, 1, incomplete.stdout + incomplete.stderr);
  assert.match(incomplete.stdout + incomplete.stderr, /Количество наборов E2E, пропусков или ошибок/);

  f.publish();
  const valid = f.run();
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  assert.match(valid.stdout, /E2E [a-f0-9]{12}: 1 наборов, 2 тестов/);
  assert.match(valid.stdout, /ВОРОТА: ОК/);
});

test('preflight пропускает отдельную проверку E2E для дельты только документации', t => {
  const f = fixture(t, { changes: { 'docs/work-note.md': 'Текст отчёта' }, size: 'S' });
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /E2E [a-f0-9]{12}:/);
  assert.match(result.stdout, /ВОРОТА: ОК/);
});

test('preflight учитывает исходное имя манифеста при переименовании', t => {
  const f = fixture(t, { changes: { 'docs/work-note.md': 'Текст отчёта' }, size: 'S' });
  f.git('mv', 'backend/package.json', 'backend/moved-package.json');
  f.commit('refactor: переместить манифест');
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /сервер менялся/);
  assert.match(result.stdout + result.stderr, /backend\/package\.json отсутствует/);
  assert.doesNotMatch(result.stdout, /ВОРОТА: ОК/);
});

test('preflight останавливается, если Git не смог определить дельту', t => {
  const f = fixture(t, { changes: { 'docs/work-note.md': 'Текст отчёта' }, size: 'S' });
  // Тег существует при определении BASE и исчезает перед вычислением дельты. Только тестовый Git.
  f.write('backend/scripts/review-scope.mjs', "import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['tag', '-d', 'release-fixture']);\n");
  f.commit('test: смоделировать потерю ссылки на тег');
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /ВОРОТА: СТОП — не удалось определить дельту выпуска/);
  assert.doesNotMatch(result.stdout, /ВОРОТА: ОК/);
});

test('изменённый эталон в документации, тест, lockfile, сценарий и новая фикстура делают отчёт неактуальным', t => {
  const f = fixture(t);
  f.publish();
  for (const file of ['docs/PASSPORTS-STANDARD.md', 'backend/pnpm-lock.yaml', 'backend/test/e2e/sample.e2e-spec.ts', 'tools/night.mjs', 'new-fixture.json']) {
    f.write(file, 'новый вход');
    assert.throws(() => f.verify(), /незакоммиченные входы/);
    f.commit('test: изменить вход');
    assert.throws(() => f.verify(), /После прогона изменился вход/);
    f.git('revert', '--no-edit', 'HEAD');
    assert.match(f.verify(), /E2E/);
  }
});

test('пустые, частичные, повторные и упавшие группы отвергаются по сохранённому JSON', t => {
  const f = fixture(t);
  for (const change of [{ groups: [] }, { expectedSuites: 0 }, { skippedTests: 1 }, { missingSuites: 1 },
    { unexpectedSuites: 1 }, { duplicateSuites: 1 }, { failedTests: 1 }, { passedTests: 3 },
    { groups: [{ ...f.report.groups[0], exitCode: 1 }] }, { groups: [...f.report.groups, ...f.report.groups] },
    { groups: [{ ...f.report.groups[0], files: ['wrong'], DC_NIGHT_E2E: '1' }] },
    { groups: [{ ...f.report.groups[0], files: ['backend/test/e2e/sample.e2e-spec.ts'], DC_NIGHT_E2E: '0' }] }]) {
    f.publish({ ...f.report, ...change });
    assert.throws(() => f.verify(), /E2E/);
  }
});

test('формирование отчёта сверяет имена наборов Jest и отбрасывает пропуски и ошибки', t => {
  const f = fixture(t);
  for (const change of [{ success: false }, { numTodoTests: 1 }, { numPendingTests: 1 }, { numRuntimeErrorTestSuites: 1 },
    { testResults: [] }, { testResults: [{ name: 'чужой набор' }] }, { testResults: [...f.jest.testResults, ...f.jest.testResults] }]) {
    assert.throws(() => fromJest(f.dir, f.tested, { ...f.jest, ...change }));
  }
});

test('обычные и специальные наборы получают только разрешённые БД одного выделенного процесса', () => {
  const owned = { id: 'a'.repeat(24), port: 45555, uri: 'mongodb://127.0.0.1:45555/?directConnection=true&replicaSet=rs0' };
  const names = ['alpha', 'passport-import', 'c198-order-acts', 'c240-stock-views', 'c242-stock-catalog-http',
    'stock-catalog-atomicity', 'c244-order-product-photo', 'c274-stock-coordinate', 'c188-external-writers',
    'c318-stock-catalog', 'c318-supplier-catalog'];
  const files = names.map(name => 'backend/test/e2e/' + name + '.e2e-spec.ts');
  const groups = fullGroups(files, owned.id, 2);
  assert.deepEqual(groups.flatMap(g => g.files).sort(), files.sort());
  assert.equal(groups.find(g => g.database === 'datacore-test-c240-c242').files.length, 2);
  assert.ok(groups.find(g => g.database === 'datacore-test-c198-acts'));
  const catalog = groups.find(g => g.database === 'datacore-test-c318-' + owned.id);
  assert.deepEqual(catalog?.files, files.filter(f => f.includes('/c318-')));
  for (const g of groups) {
    const env = groupEnvironment({ MONGO_URI: 'wrong', MONGO_DB_TEST: 'wrong', C188_EXTERNAL_MONGO: 'wrong', STOCK_CATALOG_TEST_URI: 'wrong' }, owned, g, 'uploads');
    assert.equal(env.DC_NIGHT_E2E, '1');
    assert.equal(new URL(env.MONGO_URI).pathname, '/' + g.database);
    for (const uri of [env.MONGO_URI, env.C188_EXTERNAL_MONGO, env.STOCK_CATALOG_TEST_URI]) assert.equal(new URL(uri).host, '127.0.0.1:45555');
  }
  assert.throws(() => groupEnvironment({}, owned, { database: 'datacore' }, 'uploads'), /имя тестовой БД/);
  assert.throws(() => groupEnvironment({}, owned, { ...catalog, database: 'datacore-test-c318-' + 'b'.repeat(24) }, 'uploads'), /имя тестовой БД/);
  assert.throws(() => groupEnvironment({}, owned, { ...catalog, files: [files[0]] }, 'uploads'), /имя тестовой БД/);
  assert.throws(() => groupEnvironment({}, { ...owned, port: 27017 }, groups[0], 'uploads'), /выделенную/);
});

test('диапазон Windows IPv4 TCP читается без зависимости от языка подписей', () => {
  assert.deepEqual(parseNetshDynamicRange('Start Port : 49152\r\nNumber of Ports : 16384\r\n'), { first: 49152, last: 65535 });
  assert.deepEqual(parseNetshDynamicRange('Начальный порт: 48000\nЧисло портов: 1000\n'), { first: 48000, last: 48999 });
  assert.throws(() => parseNetshDynamicRange('Start Port : 49152'), /Не удалось прочитать/);
  assert.throws(() => parseNetshDynamicRange('Start Port : 65000\nNumber of Ports : 1000'), /Некорректный диапазон|Некорректный динамический диапазон/);
});

test('тестовый loopback-порт исключает динамический, уже выбранный и занятый порт и закрывает пробу', async () => {
  const occupied = net.createServer();
  occupied.listen({ host: '127.0.0.1', port: 0, exclusive: true });
  await once(occupied, 'listening');
  const { port } = occupied.address();
  const desired = { first: port, last: port };
  const otherwise = { first: 1, last: 1 };
  try {
    await assert.rejects(chooseTestLoopbackPort(desired, desired), /нет свободного тестового/i);
    await assert.rejects(chooseTestLoopbackPort(otherwise, desired), /нет свободного тестового/i);
  } finally {
    await new Promise((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
  }
  await assert.rejects(chooseTestLoopbackPort(otherwise, { ...desired, excluded: [port] }), /нет свободного тестового/i);
  assert.equal(await chooseTestLoopbackPort(otherwise, desired), port);
  assert.equal(await chooseTestLoopbackPort(otherwise, desired), port);
});

test('локальный E2E ограничивает параллелизм и сохраняет имена всех исходных наборов', () => {
  const cli = new URL('../../docs/crew/C283-project-reliability/evidence/full-e2e.mjs', import.meta.url);
  const id = 'a'.repeat(24);
  const files = ['alpha', 'bravo', 'charlie', 'delta', 'passports', 'c198-order-acts'].map(n => 'backend/test/e2e/' + n + '.e2e-spec.ts');
  for (const workers of [1, 2, 3, 4]) {
    const groups = fullGroups(files, id, workers);
    assert.equal(groups.filter(g => g.database.endsWith('-night')).length, workers);
    assert.deepEqual(groups.flatMap(g => g.files).sort(), [...files].sort());
  }
  for (const value of [['0'], ['5'], ['2.5'], ['2', 'лишний']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(cli), process.execPath, 'a'.repeat(40), ...value], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Число параллельных групп должно быть от 1 до 4/);
  }
});

test('четыре части E2E сохраняют план при 1, 2 или 4 процессах', async t => {
  const f = fixture(t);
  const ordinary = Array.from({ length: 125 }, (_, n) => 'ordinary-' + n);
  const owned = { id: 'a'.repeat(24), port: 45555, uri: 'mongodb://127.0.0.1:45555/?directConnection=true&replicaSet=rs0' };
  const special = {
    'c172-release': ['c170-passport-source', 'composition-meaning', 'new-endpoints-1101', 'passport-import', 'passports'],
    'c188-external': ['c188-external-writers'],
    'c198-acts': ['c198-order-acts'],
    'c240-c242': ['c240-stock-views', 'c242-stock-catalog-http'],
    'c244-photo': ['c244-order-product-photo'],
    'c274-stock': ['c274-stock-coordinate'],
    ['t26-' + owned.id]: ['stock-catalog-atomicity'],
    ['c318-' + owned.id]: ['c318-stock-catalog', 'c318-supplier-catalog'],
  };
  const toSuite = name => 'backend/test/e2e/' + name + '.e2e-spec.ts';
  const files = [...ordinary, ...Object.values(special).flat()].map(toSuite);
  f.write('backend/node_modules/jest/bin/jest.js', 'console.log(JSON.stringify(' + JSON.stringify(files.map(file => path.join(f.dir, file))) + '));');
  const plan = fullGroups(files, owned.id);
  const parts = plan.filter(group => group.database.endsWith('-night'));
  assert.deepEqual(parts.map(group => group.files.length), [32, 31, 31, 31]);
  assert.equal(new Set(parts.map(group => group.database)).size, 4);
  assert.deepEqual(Object.fromEntries(plan.filter(group => !group.database.endsWith('-night')).map(group => [group.name, group.files])),
    Object.fromEntries(Object.entries(special).map(([name, suites]) => [name, suites.map(toSuite)])));
  for (const workers of [1, 2, 4]) {
    const runDir = mkdtempSync(path.join(f.dir, 'parallel-'));
    const outputs = new Set();
    const ordinaryUploads = new Set();
    let active = 0;
    let peak = 0;
    const result = await runFullE2e({ root: f.dir, commit: f.tested, owned, runDir, workers, env: {}, verifyOwner() {}, say() {},
      async execute(cmd, args, { env }) {
        const suites = args.slice(args.indexOf('--runTestsByPath') + 1);
        const output = args[args.indexOf('--outputFile') + 1];
        assert.ok(!outputs.has(output));
        outputs.add(output);
        assert.equal(new URL(env.MONGO_URI).pathname, '/' + env.MONGO_DB_TEST);
        if (env.MONGO_DB_TEST.endsWith('-night')) ordinaryUploads.add(env.UPLOAD_DIR);
        if (env.MONGO_DB_TEST === 'datacore-test-c172-release') assert.equal(env.UPLOAD_DIR, path.join(f.dir, 'backend/uploads'));
        assert.deepEqual(suites, plan.find(group => group.database === env.MONGO_DB_TEST)?.files.map(file => path.join(f.dir, file)));
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setImmediate(resolve));
        writeFileSync(output, JSON.stringify({ ...f.jest, numTotalTestSuites: suites.length, numPassedTestSuites: suites.length,
          numTotalTests: suites.length, numPassedTests: suites.length, testResults: suites.map(name => ({ name })) }));
        active--;
        return { code: 0, out: '' };
      } });
    assert.equal(result.code, 0, result.out);
    assert.equal(peak, workers);
    assert.equal(outputs.size, plan.length);
    assert.equal(ordinaryUploads.size, 4);
    assert.deepEqual(result.report.groups.flatMap(group => group.files).sort(), [...files].sort());
  }
});

test('подложенный отчёт, отсутствие JSON и остановка Jest исключают успешный итог', async t => {
  const f = fixture(t);
  const owned = { id: 'a'.repeat(24), port: 45555, uri: 'mongodb://127.0.0.1:45555/?directConnection=true&replicaSet=rs0' };
  const options = { root: f.dir, commit: f.tested, owned, env: {}, verifyOwner() {}, say() {} };
  for (const mode of ['stale', 'missing', 'exit']) {
    const runDir = mkdtempSync(path.join(f.dir, mode + '-'));
    const [group] = fullGroups(['backend/test/e2e/sample.e2e-spec.ts'], owned.id);
    const old = path.join(runDir, group.name + '.tmp.json');
    if (mode === 'stale') writeFileSync(old, JSON.stringify(f.jest));
    let called = 0;
    const result = await runFullE2e({ ...options, runDir, execute() { called++; return { code: mode === 'exit' ? 134 : 0, out: '' }; } });
    assert.equal(result.code, 1);
    assert.equal(result.report, undefined);
    assert.equal(called, mode === 'stale' ? 0 : 1);
    if (mode === 'stale') assert.equal(readFileSync(old, 'utf8'), JSON.stringify(f.jest));
    if (mode === 'missing') assert.match(result.out, /ENOENT/);
    if (mode === 'exit') assert.match(result.out, /код 134/);
  }
});

test('ошибка владельца или прерывание исключают успешный отчёт и запуск следующих групп', async t => {
  const f = fixture(t);
  const owned = { id: 'a'.repeat(24), port: 45555, uri: 'mongodb://127.0.0.1:45555/?directConnection=true&replicaSet=rs0' };
  const options = { root: f.dir, commit: f.tested, owned, runDir: f.dir, env: {}, say() {} };
  let launched = 0;
  const failed = await runFullE2e({ ...options, verifyOwner() { throw Error('Чужой PID'); }, execute() { launched++; } });
  assert.equal(launched, 0); assert.equal(failed.code, 1); assert.equal(failed.report, undefined);
  const controller = new AbortController();
  const cancelled = await runFullE2e({ ...options, signal: controller.signal, verifyOwner() {}, execute() {
    launched++; controller.abort(); return { code: 130, out: 'Прерывание' };
  } });
  assert.equal(launched, 1); assert.equal(cancelled.code, 130); assert.equal(cancelled.report, undefined);
});

test('сбор по трём БД проверяет имена каждого набора, скрывает пароль и сохраняет причину сбоя', async t => {
  const f = fixture(t);
  const names = ['sample', 'c198-order-acts', 'passports'];
  f.write('backend/node_modules/jest/bin/jest.js', 'console.log(JSON.stringify(' + JSON.stringify(names) +
    '.map(n=>require("path").resolve("test/e2e/"+n+".e2e-spec.ts"))));');
  const owned = { id: 'b'.repeat(24), port: 45555, uri: 'mongodb://root:synthetic-password@127.0.0.1:45555/?directConnection=true&replicaSet=rs0' };
  for (const failing of [false, true]) {
    const runDir = mkdtempSync(path.join(f.dir, 'run-'));
    let checks = 0;
    const result = await runFullE2e({ root: f.dir, commit: f.tested, runDir, owned, workers: 2,
      verifyOwner() { checks++; }, env: {}, say() {}, execute(cmd, args, options) {
        assert.equal(options.env.DC_NIGHT_E2E, '1');
        const suite = args.at(-1);
        if (suite.endsWith('passports.e2e-spec.ts')) assert.equal(options.env.UPLOAD_DIR, path.join(f.dir, 'backend/uploads'));
        if (failing && suite.endsWith('c198-order-acts.e2e-spec.ts')) return { code: 1, out: '  ● Console\nFAIL c198-order-acts synthetic-password' };
        const report = { ...f.jest, testResults: [{ name: suite }] };
        writeFileSync(args[args.indexOf('--outputFile') + 1], JSON.stringify(report));
        return { code: 0, out: 'synthetic-password' };
      } });
    assert.equal(checks, 3);
    assert.ok(!readFileSync(path.join(runDir, 'c198-acts.log'), 'utf8').includes('synthetic-password'));
    if (failing) {
      assert.equal(result.code, 1);
      assert.match(result.out, /FAIL c198-order-acts \*\*\*/);
      assert.equal(result.report, undefined);
    } else {
      assert.equal(result.code, 0, result.out);
      assert.equal(result.report.passedSuites, 3);
      assert.equal(result.report.passedTests, 6);
      assert.equal(result.report.commit, f.tested);
      assert.equal(result.report.groups.flatMap(g => g.files).length, 3);
      assert.ok(result.report.groups.every(g => g.DC_NIGHT_E2E === '1'));
    }
  }
});
