// Одно распределение Jest по тестовым БД для выделенного Docker и локальной реплики.
import fs from 'node:fs';
import path from 'node:path';
import { checkGroups, fromJest, suitePaths } from '../../deploy/synology/lib/full-e2e.mjs';
import { assertBackendDeps } from '../check-backend-deps.mjs';

const databases = new Map(Object.entries({
  'c170-passport-source': 'datacore-test-c172-release',
  'passport-import': 'datacore-test-c172-release',
  'passports': 'datacore-test-c172-release',
  'new-endpoints-1101': 'datacore-test-c172-release',
  'composition-meaning': 'datacore-test-c172-release',
  'c188-external-writers': 'datacore-test-c188-external',
  'c198-order-acts': 'datacore-test-c198-acts',
  'c240-stock-views': 'datacore-test-c240-c242',
  'c242-stock-catalog-http': 'datacore-test-c240-c242',
  'c244-order-product-photo': 'datacore-test-c244-photo',
  'c274-stock-coordinate': 'datacore-test-c274-stock',
}));
const c318 = new Set(['c318-stock-catalog', 'c318-supplier-catalog']);

export function fullGroups(files, runId, ordinaryGroups = 4) {
  if (!/^[a-f0-9]{24}$/.test(runId) || ![1, 2, 3, 4].includes(ordinaryGroups) || !files.length || new Set(files).size !== files.length) {
    throw new Error('Неверный ID, число обычных групп или список E2E');
  }
  const grouped = new Map();
  let i = 0;
  for (const file of [...files].sort()) {
    if (!/^backend\/test\/(?:[\w-]+\/)*[\w.-]+\.e2e-spec\.ts$/u.test(file)) throw new Error('Неизвестный путь E2E: ' + file);
    const name = path.basename(file, '.e2e-spec.ts');
    const database = c318.has(name) ? 'datacore-test-c318-' + runId : databases.get(name) ?? (name === 'stock-catalog-atomicity'
      ? 'datacore-test-t26-' + runId : 'datacore-test-' + runId + '-' + (++i % ordinaryGroups + 1) + '-night');
    if (!grouped.has(database)) grouped.set(database, []);
    grouped.get(database).push(file);
  }
  return [...grouped].map(([database, files]) => ({ database, files, name: database.slice('datacore-test-'.length) }));
}

export function groupEnvironment(env, owned, group, uploads) {
  // URI и порт только из проверенного паспорта запуска. Ни один адрес с машины
  // разработчика не используется, в том числе для T26 и отдельного клиента C188.
  const c318Db = group.database === 'datacore-test-c318-' + owned.id && group.files?.length &&
    group.files.every(file => c318.has(path.basename(file, '.e2e-spec.ts')));
  if (!/^[a-f0-9]{24}$/.test(owned.id) ||
      !([...databases.values()].includes(group.database) || group.database === 'datacore-test-t26-' + owned.id ||
        c318Db ||
        [1, 2, 3, 4].some(n => group.database === `datacore-test-${owned.id}-${n}-night`))) {
    throw new Error('Неподтверждённое имя тестовой БД');
  }
  const url = new URL(owned.uri);
  if (url.protocol !== 'mongodb:' || url.hostname !== '127.0.0.1' || Number(url.port) !== owned.port ||
      owned.port < 1024 || owned.port > 65535 || [3000, 3001, 3002, 27017, 27018, 27118].includes(owned.port) ||
      url.searchParams.get('directConnection') !== 'true' || url.searchParams.get('replicaSet') !== 'rs0') {
    throw new Error('Полный E2E требует выделенную локальную реплику');
  }
  const uri = database => { const target = new URL(url); target.pathname = '/' + database; return target.toString(); };
  return { ...env, DC_NIGHT_E2E: '1', NODE_ENV: 'test', MONGO_PORT: String(owned.port), MONGO_HOST: url.hostname,
    MONGO_DB: group.database, MONGO_DB_TEST: group.database, MONGO_URI: uri(group.database),
    C188_EXTERNAL_MONGO: uri('datacore-test-c188-external'), STOCK_CATALOG_TEST_DISPOSABLE: '1',
    STOCK_CATALOG_TEST_URI: uri('datacore-test-t26-' + owned.id), UPLOAD_DIR: uploads, UPLOADS_DIR: uploads };
}

export async function runFullE2e({ root, commit, runDir, uploadsRoot = runDir, owned, verifyOwner, env, execute, say, signal, workers = 1 }) {
  if (![1, 2, 3, 4].includes(workers)) throw new Error('Число одновременных процессов E2E должно быть от 1 до 4');
  const started = Date.now();
  const backend = path.join(root, 'backend');
  if (fs.realpathSync(backend) !== path.join(fs.realpathSync(root), 'backend')) throw new Error('backend выходит за пределы тестового снимка');
  assertBackendDeps(root);
  const files = suitePaths(root);
  const groups = fullGroups(files, owned.id);
  const totals = [];
  const failed = [];
  let next = 0;
  async function worker() {
    while (next < groups.length && !signal?.aborted) {
      const group = groups[next++];
      const outFile = path.join(runDir, group.name + '.tmp.json');
      let startedJest = false;
      try {
        await verifyOwner();
        if (fs.lstatSync(outFile, { throwIfNoEntry: false })) throw new Error('Остался JSON другого запуска');
        // Два старых набора ожидают backend/uploads буквально. Другие группы
        // получают отдельные uploads, чтобы параллельные прогоны не делили файлы.
        const hardcoded = group.files.some(f => /\/(passports|new-endpoints-1101)\.e2e-spec\.ts$/.test(f));
        const uploads = hardcoded ? path.join(backend, 'uploads') : path.join(uploadsRoot, group.name + '-uploads');
        if (fs.lstatSync(uploads, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Ссылка вместо отдельного uploads');
        fs.mkdirSync(uploads, { recursive: true });
        const args = ['--max-old-space-size=8192', path.join(backend, 'node_modules/jest/bin/jest.js'), '--config', './test/jest-e2e.json',
          '--runInBand', '--forceExit', '--json', '--outputFile', outFile, '--runTestsByPath', ...group.files.map(f => path.join(root, f))];
        const groupEnv = groupEnvironment(env, owned, group, uploads);
        startedJest = true;
        const run = await execute(process.execPath, args, { cwd: backend, env: groupEnv, timeoutMs: 30 * 60000, signal });
        const pw = decodeURIComponent(new URL(owned.uri).password);
        const safeLog = pw ? run.out.replaceAll(pw, '***') : run.out;
        fs.writeFileSync(path.join(runDir, group.name + '.log'), safeLog, { flag: 'wx' });
        if (run.code !== 0) {
          const lines = safeLog.split(/\r?\n/);
          const diagnostic = lines.find(line => /^\s*FAIL\s/.test(line)) ?? lines.find(line => /^\s*Error:/.test(line));
          throw new Error('FAIL код ' + run.code + (diagnostic ? ' · ' + diagnostic.trim().slice(0, 200) : ''));
        }
        const raw = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        const proof = fromJest(root, commit, raw, group.name, group.files);
        totals.push({ ...proof.groups[0], files: group.files, DC_NIGHT_E2E: groupEnv.DC_NIGHT_E2E });
        say(`E2E ${group.name}: ${proof.passedSuites} наборов, ${proof.passedTests} тестов`);
      } catch (e) {
        failed.push(group.name + ': ' + e.message.split('\n')[0]);
        say('E2E ' + failed.at(-1));
      } finally {
        if (startedJest) fs.rmSync(outFile, { force: true });
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  const ms = Date.now() - started;
  if (signal?.aborted) return { code: 130, ms, out: 'Полный E2E остановлен' };
  if (failed.length) return { code: 1, ms, out: failed.join('\n') };
  const report = { commit, expectedSuites: files.length,
    passedSuites: totals.reduce((s, g) => s + g.suites, 0), passedTests: totals.reduce((s, g) => s + g.passed, 0),
    skippedTests: 0, failedTests: 0, missingSuites: 0, unexpectedSuites: 0, duplicateSuites: 0, groups: totals.sort((a,b) => a.name.localeCompare(b.name)) };
  checkGroups(report, files.length);
  return { report, code: 0, ms, out: `${report.passedSuites} наборов, ${report.passedTests} тестов` };
}
