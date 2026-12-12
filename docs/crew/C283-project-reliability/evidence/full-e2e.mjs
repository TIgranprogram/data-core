// Тот же полный E2E, что в dc full. Самостоятельная локальная реплика Mongo 4.4
// для машины без Docker. Один PID, выделенный loopback-порт, пустая БД, архив точного SHA.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chooseTestLoopbackPort, readDynamicIpv4Range } from '../../../../tools/night/loopback-port.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const [binary, sha, workersArg = '4', ...extra] = process.argv.slice(2);
assert.ok(/^[1-4]$/.test(workersArg) && extra.length === 0, 'Число параллельных групп должно быть от 1 до 4');
const workers = Number(workersArg);
assert.ok(binary && path.isAbsolute(binary) && /^[a-f0-9]{40}$/.test(sha), 'Нужны абсолютный путь к mongod 4.4 и полный SHA');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
assert.equal(git(['rev-parse', '--verify', sha + '^{commit}']).trim(), sha);
git(['diff', '--quiet', sha, '--', 'backend/package.json', 'backend/pnpm-lock.yaml']);
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'datacore-c283-full-'));
const checkout = path.join(temporary, 'checkout');
const dbpath = path.join(temporary, 'mongo');
const logs = await fs.mkdtemp(path.join(root, 'tools/logs/c283-full-' + sha.slice(0,12) + '-'));
console.log('Полный E2E ' + sha + ' · журналы ' + logs);
let mongo, closed, client;
const controller = new AbortController();
const cancel = () => controller.abort();
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
try {
  await fs.mkdir(checkout);
  await fs.mkdir(dbpath);
  const archive = path.join(temporary, 'snapshot.tar');
  git(['archive', '--format=tar', '--output', archive, sha]);
  execFileSync('tar', ['-xf', archive, '-C', checkout], { windowsHide: true });
  await fs.symlink(path.join(root, 'backend/node_modules'), path.join(checkout, 'backend/node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const require = createRequire(path.join(checkout, 'backend/package.json'));
  const { MongoClient } = require('mongoose').mongo;
  const { runFullE2e } = await import(pathToFileURL(path.join(checkout, 'tools/night/full-e2e.mjs')).href);
  const { runAsync, checkNightEnvFiles } = await import(pathToFileURL(path.join(checkout, 'tools/night.mjs')).href);
  checkNightEnvFiles(checkout);
  const port = await chooseTestLoopbackPort(readDynamicIpv4Range());
  const owned = { id: randomBytes(12).toString('hex'), port, uri: `mongodb://127.0.0.1:${port}/?directConnection=true&replicaSet=rs0` };
  mongo = spawn(binary, ['--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', dbpath,
    '--replSet', 'rs0', '--wiredTigerCacheSizeGB', '1', '--logpath', path.join(temporary, 'mongod.log')], { windowsHide: true, stdio: 'ignore' });
  let startError;
  mongo.on('error', error => { startError = error; });
  closed = new Promise(resolve => mongo.once('close', resolve));
  if (!mongo.pid) throw new Error('Не удалось запустить mongod');
  client = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const admin = client.db('admin');
  async function verifyOwner() {
    controller.signal.throwIfAborted();
    if (startError || mongo.exitCode !== null) throw new Error('Собственный mongod остановлен');
    const info = await admin.command({ serverStatus: 1 });
    assert.equal(info.pid, mongo.pid, 'Порт принадлежит другому процессу');
    assert.match(info.version, /^4\.4\./);
    return info.version;
  }
  const version = await verifyOwner();
  await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
  const isReady = async () => {
    const hello = await admin.command({ isMaster: 1 });
    return hello.setName === 'rs0' && hello.ismaster === true;
  };
  for (let i = 0; !(await isReady()); i++) {
    if (i === 120) throw new Error('Не дождались primary выделенной реплики');
    await sleep(250);
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(MONGO|DC_|NIGHT_|CONTROL_|STOCK_CATALOG_|C188_EXTERNAL|JWT_|ADMIN_|UPLOAD)/i.test(key)));
  Object.assign(env, { JWT_SECRET: 'synthetic-c283-full-access-only', JWT_REFRESH_SECRET: 'synthetic-c283-full-refresh-only',
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'SyntheticFixture283', LOG_LEVEL: 'error', DISABLE_THROTTLE: '1' });
  const verifyReady = async () => {
    await verifyOwner();
    assert.ok(await isReady(), 'Собственный mongod больше не PRIMARY rs0');
  };
  const result = await runFullE2e({ root: checkout, commit: sha, runDir: logs, uploadsRoot: path.join(temporary, 'uploads'), owned, verifyOwner: verifyReady, workers,
    env, execute: runAsync, signal: controller.signal, say: line => console.log(line) });
  if (result.code) throw new Error(result.out);
  await verifyReady();
  const report = { ...result.report, mongoVersion: version, mongoPid: mongo.pid };
  await fs.writeFile(path.join(logs, 'full-e2e.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(sha + ' · ' + result.out + ' · ' + path.join(logs, 'full-e2e.json'));
} finally {
  await client?.close();
  if (mongo && mongo.exitCode === null && mongo.pid) mongo.kill();
  if (closed) await closed;
  if (path.dirname(temporary) !== path.resolve(os.tmpdir()) || !path.basename(temporary).startsWith('datacore-c283-full-')) {
    throw new Error('Неверный путь временной копии');
  }
  await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
}
