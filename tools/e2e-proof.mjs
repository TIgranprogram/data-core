// Прямой полный прогон E2E по группам тестовых БД локальной реплики (без UI-сценариев).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { suitePaths, fromJest, checkGroups } from '../deploy/synology/lib/full-e2e.mjs';
import { fullGroups } from './night/full-e2e.mjs';
import { assertBackendDeps } from './check-backend-deps.mjs';

const root = process.cwd();
assertBackendDeps(root);
const backend = path.join(root, 'backend');
const runId = process.env.PROOF_ID || randomBytes(12).toString('hex');
const commit = process.env.PROOF_COMMIT || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const port = process.env.PROOF_PORT || process.env.MONGO_PORT;
if (!/^\d+$/.test(port || '') || +port < 1024 || +port > 65535 || [27017, 27018, 27118].includes(+port)) {
  throw new Error('Для полного E2E укажите порт выделенной тестовой реплики MongoDB');
}
const crew = process.env.PROOF_CREW || 'C141-passport-book-etalon';
if (!/^C\d+-[a-z0-9-]+$/.test(crew)) throw new Error('Некорректный каталог задания Crew');
const logs = path.join(root, 'tools/logs');
fs.mkdirSync(logs, { recursive: true });
const runDir = fs.mkdtempSync(path.join(logs, 'e2e-proof-'));
console.log('Журналы E2E: ' + runDir);
const auth = process.env.PROOF_NOAUTH === '1' ? '' : `${encodeURIComponent(process.env.MONGO_ROOT_USER)}:${encodeURIComponent(process.env.MONGO_ROOT_PASSWORD)}@`;
const base = new URL(`mongodb://${auth}127.0.0.1:${port}/?authSource=admin&replicaSet=rs0&directConnection=true`);
const uri = db => { const u = new URL(base); u.pathname = '/' + db; return u.toString(); };

const files = suitePaths(root);
const groups = fullGroups(files, runId);
const totals = [];
const failed = [];
for (const group of groups) {
  const outFile = path.join(runDir, group.name + '.json');
  const logFile = path.join(runDir, group.name + '.log');
  const hardcoded = group.files.some(f => /\/(passports|new-endpoints-1101)\.e2e-spec\.ts$/.test(f));
  const uploads = hardcoded ? path.join(backend, 'uploads') : path.join(runDir, group.name + '-uploads');
  fs.mkdirSync(uploads, { recursive: true });
  const env = { ...process.env, DC_NIGHT_E2E: '1', NODE_ENV: 'test', MONGO_HOST: '127.0.0.1', MONGO_PORT: port,
    MONGO_DB: group.database, MONGO_DB_TEST: group.database, MONGO_URI: uri(group.database),
    C188_EXTERNAL_MONGO: uri('datacore-test-c188-external'), STOCK_CATALOG_TEST_DISPOSABLE: '1',
    STOCK_CATALOG_TEST_URI: uri('datacore-test-t26-' + runId), UPLOAD_DIR: uploads, UPLOADS_DIR: uploads };
  const args = ['--max-old-space-size=8192', path.join(backend, 'node_modules/jest/bin/jest.js'), '--config', './test/jest-e2e.json',
    '--runInBand', '--forceExit', '--json', '--outputFile', outFile, '--runTestsByPath', ...group.files.map(f => path.join(root, f))];
  console.log(`E2E ${group.name}: ${group.files.length} наборов...`);
  const run = spawnSync(process.execPath, args, { cwd: backend, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60000 });
  const safe = (run.stdout || '') + (run.stderr || '');
  const pw = process.env.MONGO_ROOT_PASSWORD;
  fs.writeFileSync(logFile, pw ? safe.replaceAll(pw, '***') : safe);
  if (run.status !== 0) { failed.push(group.name + ': код ' + run.status); console.log('FAIL ' + failed.at(-1)); continue; }
  const raw = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  const proof = fromJest(root, commit, raw, group.name, group.files);
  totals.push({ ...proof.groups[0], files: group.files, DC_NIGHT_E2E: '1' });
  console.log(`OK ${group.name}: ${proof.groups[0].suites} наборов, ${proof.groups[0].passed} тестов`);
}
if (failed.length) { console.error('Провал: ' + failed.join('; ')); process.exit(1); }
const report = { commit, expectedSuites: files.length, passedSuites: totals.reduce((s, g) => s + g.suites, 0),
  passedTests: totals.reduce((s, g) => s + g.passed, 0), skippedTests: 0, failedTests: 0,
  missingSuites: 0, unexpectedSuites: 0, duplicateSuites: 0, groups: totals.sort((a, b) => a.name.localeCompare(b.name)) };
checkGroups(report, files.length);
const out = path.join(root, 'docs', 'crew', crew, 'evidence', 'full-e2e.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log('ОТЧЁТ ' + out + ' · ' + report.passedSuites + ' наборов, ' + report.passedTests + ' тестов · ' + commit);
