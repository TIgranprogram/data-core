// Одноразовый Nest и MongoDB 4.4 на loopback. База и uploads принадлежат только этому процессу.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'backend/package.json'));

export async function withTestApp(journey, { binary = process.argv[2], compiledBackend } = {}) {
  const dbName = 'datacore-test-c283-journey';

  assert.ok(binary && path.isAbsolute(binary), 'Укажите абсолютный путь к локальному mongod версии 4.4');
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'datacore-c283-journey-'));
  const data = path.join(tmp, 'db');
  const uploads = path.join(tmp, 'uploads');
  const originalDirectory = process.cwd();
  const originalEnv = { ...process.env };
  await mkdir(data);
  await mkdir(uploads);
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const mongo = spawn(binary, ['--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', data,
    '--replSet', 'rs0', '--logpath', path.join(tmp, 'mongod.log')], { windowsHide: true, stdio: 'ignore' });
  let startError;
  mongo.on('error', error => { startError = error; });
  const closed = new Promise(resolve => mongo.once('close', resolve));
  const uri = 'mongodb://127.0.0.1:' + port;
  const { MongoClient } = require('mongoose').mongo;
  const client = new MongoClient(uri + '/?directConnection=true', { serverSelectionTimeoutMS: 25000 });
  let ctx, server;
  try {
    if (!mongo.pid) throw new Error('Не удалось запустить mongod');
    await client.connect();
    const admin = client.db('admin');
    const info = await admin.command({ serverStatus: 1 });
    assert.equal(info.pid, mongo.pid, 'Порт принадлежит другому экземпляру MongoDB');
    assert.match(info.version, /^4\.4\./);
    await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
    for (let i = 0; !(await admin.command({ isMaster: 1 })).ismaster; i++) {
      if (i === 120) throw new Error('Не дождались primary отдельной учебной БД');
      await sleep(250);
    }
    // Новый пустой cwd исключает загрузку .env репозитория. Весь маршрут привязан к нашему процессу Mongo.
    process.chdir(tmp);
    Object.assign(process.env, {
      MONGO_URI: uri + '/' + dbName + '?replicaSet=rs0&directConnection=true', MONGO_DB: dbName, MONGO_DB_TEST: dbName,
      ADMIN_USERNAME: 'admin', UPLOAD_DIR: uploads, UPLOADS_DIR: uploads, NODE_ENV: 'test', DISABLE_THROTTLE: '1',
      JWT_SECRET: 'synthetic-c283-ait1-access-only', JWT_REFRESH_SECRET: 'synthetic-c283-ait1-refresh-only',
      ADMIN_PASSWORD: 'SyntheticFixture283', LOG_LEVEL: 'error', TS_NODE_PROJECT: path.join(root, 'backend/tsconfig.json'),
      TS_NODE_FILES: 'true', TS_NODE_TRANSPILE_ONLY: 'false',
    });
    if (!compiledBackend) require('ts-node/register');
    const { createTestApp } = require(compiledBackend ? path.join(compiledBackend, 'test/setup/test-db.js') : './test/setup/test-db.ts');
    const credentials = require(compiledBackend ? path.join(compiledBackend, 'test/setup/admin.fixture.js') : './test/setup/admin.fixture.ts');
    const express = require('express');
    ctx = await createTestApp({ preserveDatabase: true, strictValidation: true });
    assert.equal(ctx.connection.db.databaseName, dbName);
    const router = express();
    router.use('/app', express.static(path.join(root, 'backend/pwa')));
    router.use(ctx.app.getHttpAdapter().getInstance());
    server = router.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const result = await journey('http://127.0.0.1:' + server.address().port, ctx.connection.db, credentials);
    console.log('Действительный сервер MongoDB ' + info.version);
    return result;
  } finally {
    try {
      try {
        if (server) await new Promise(resolve => server.close(resolve));
        await ctx?.app.close();
        await ctx?.module.close();
      } finally {
        try {
          await client.close();
        } finally {
          if (mongo.exitCode === null && !startError) mongo.kill();
          await closed;
        }
      }
    } finally {
      process.chdir(originalDirectory);
      // ConfigModule и тестовая инициализация также устанавливают значения по умолчанию.
      for (const key of Object.keys(process.env)) {
        if (!Object.hasOwn(originalEnv, key)) delete process.env[key];
      }
      for (const [key, value] of Object.entries(originalEnv)) {
        if (process.env[key] !== value) process.env[key] = value;
      }
      // Только созданный этим вызовом каталог mkdtemp после завершения собственного mongod.
      await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
