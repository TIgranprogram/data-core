import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { createPult } from '../server.mjs';

const secret = 'sk-ant-' + 'x'.repeat(24);
const command = (id, js) => ({ id, section: 'demo', title: id, risk: 'read', run: { node: ['-e', js] } });
const clock = () => new Date('2026-12-12T10:00:00.000Z');
function mkDeferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t, commands, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-log-test-'));
  const logDir = path.join(root, 'pult', 'logs');
  fs.mkdirSync(path.join(root, 'backend', 'scripts'), { recursive: true });
  const catalog = { SECTIONS: [], RISKS: {}, ADVICE: [], NOT_ON_BUTTONS: {}, COMMANDS: commands };
  const machine = { bash: null, gitRoot: null, docker: null, route: null, home: root };
  const pult = createPult({ catalog, machine, root, logDir, now: clock, statusFn: async () => ({}), ...options });
  const origin = 'http://127.0.0.1:' + await pult.listen(0);
  const headers = { 'X-Pult-Token': pult.token, 'Content-Type': 'application/json' };
  const abort = new AbortController();
  t.after(async () => {
    abort.abort();
    await pult.close();
    fs.rmSync(root, { force: true, recursive: true });
  });
  const events = await fetch(origin + '/api/events', { headers, signal: abort.signal });
  assert.equal(events.status, 200);
  const iterator = events.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function nextEvent() {
    for (;;) {
      const split = buffer.indexOf('\n\n');
      if (split >= 0) {
        const part = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (part.startsWith('data: ')) return JSON.parse(part.slice(6));
      } else {
        const { value, done } = await iterator.read();
        if (done) throw new Error('Поток событий закрыт');
        buffer += value;
      }
    }
  }
  async function end(id) {
    for (;;) {
      const event = await nextEvent();
      if (event.type === 'end' && event.job.id === id) return event.job;
    }
  }
  async function api(route, body) {
    const res = await fetch(origin + route, { headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  }
  async function start(id, extras) {
    const reply = await api('/api/run', { id, ...extras });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.job;
  }
  return { root, logDir, api, end, nextEvent, start };
}

test('журнал доступен целиком к /api/jobs и SSE end, пока запись удерживается команда занята', { timeout: 8000 }, async t => {
  const startOfFinal = mkDeferred();
  const release = mkDeferred();
  const keyed = command('ai-key-local', 'process.stdin.pipe(process.stdout)');
  keyed.run.node.push('--');
  const f = await fixture(t, [keyed, command('sentinel', 'console.log("next")')]);
  const writeFile = fs.writeFileSync;
  let historyWrites = 0;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (file === path.join(f.logDir, 'runs.json')) historyWrites += 1;
    return writeFile(file, ...args);
  });
  const original = fs.createWriteStream;
  t.mock.method(fs, 'createWriteStream', (file, options) => {
    if (!String(file).startsWith(f.logDir + path.sep)) return original(file, options);
    const chunks = [];
    return new Writable({
      write(chunk, _encoding, done) { chunks.push(chunk); done(); },
      final(done) {
        startOfFinal.resolve();
        release.promise.then(() => {
          fs.writeFileSync(file, Buffer.concat(chunks));
          done();
        }, done);
      },
    });
  });
  const job = await f.start('ai-key-local', { secret });
  try {
    await startOfFinal.promise;
    const before = (await f.api('/api/jobs')).body.items.find(item => item.id === job.id);
    assert.equal(before.state, 'running');
    assert.equal(fs.existsSync(path.join(f.logDir, 'runs.json')), false);
    assert.equal((await f.api('/api/run', { id: 'ai-key-local', secret })).status, 409);
    assert.equal((await f.api('/api/stop', { id: job.id })).status, 409);
  } finally { release.resolve(); }
  const ended = await f.end(job.id);
  const now = (await f.api('/api/jobs')).body.items.find(item => item.id === job.id);
  assert.equal(now.state, 'ok');
  assert.equal(ended.state, 'ok');
  assert.deepEqual(now.lines, ['[скрыто]']);
  assert.equal(fs.readFileSync(path.resolve(f.root, ended.logFile), 'utf8'), '[скрыто]\n');
  assert.equal(historyWrites, 1);
  const sentinel = await f.start('sentinel');
  for (;;) {
    const event = await f.nextEvent();
    assert.ok(event.type !== 'end' || event.job.id !== job.id);
    if (event.type === 'end' && event.job.id === sentinel.id) break;
  }
});

test('та же команда в одну секунду оставляет два журнала и сохраняет суффикс ИИ', { timeout: 8000 }, async t => {
  const originalNow = Date.now;
  t.mock.method(Date, 'now', () => clock().getTime());
  const f = await fixture(t, [command('ait-report', 'console.log("result")')]);
  try {
    const first = await f.end((await f.start('ait-report')).id);
    const second = await f.end((await f.start('ait-report')).id);
    assert.notEqual(first.logFile, second.logFile);
    for (const job of [first, second]) {
      assert.match(job.logFile, /-ait-report\.log$/);
      assert.equal(fs.readFileSync(path.resolve(f.root, job.logFile), 'utf8'), 'result\n');
    }
  } finally { Date.now = originalNow; }
});




test('ошибка записи журнала сохраняет успешный итог команды и не публикует файл', { timeout: 3000 }, async t => {
  const f = await fixture(t, [command('write-error', 'console.log("result")')]);
  const original = fs.createWriteStream;
  t.mock.method(fs, 'createWriteStream', (file, options) => {
    if (!String(file).startsWith(f.logDir + path.sep)) return original(file, options);
    return new Writable({ write(_chunk, _encoding, done) { done(Object.assign(new Error('учебный I/O'), { code: 'ENOSPC' })); } });
  });
  const result = await f.end((await f.start('write-error')).id);
  assert.equal(result.state, 'ok');
  assert.equal(result.code, 0);
  assert.equal(result.logFile, null);
  assert.match(result.logError, /журнал/i);
  const runs = JSON.parse(fs.readFileSync(path.join(f.logDir, 'runs.json'), 'utf8'));
  assert.equal(runs['write-error'].code, 0);
  assert.ok(fs.readdirSync(f.logDir).every(file => !file.endsWith('.log') && !file.endsWith('.part')));
});

test('после остановки читается полный журнал, команда не считается выполненной', { timeout: 5000 }, async t => {
  const f = await fixture(t, [command('stop', 'console.log("начала"); setInterval(()=>{},1000)')], {
    terminateFn: async pid => { process.kill(pid); return { ok: true }; },
  });
  const job = await f.start('stop');
  for (;;) {
    const event = await f.nextEvent();
    if (event.type === 'line' && event.id === job.id) break;
  }
  assert.equal((await f.api('/api/stop', { id: job.id })).status, 200);
  const ended = await f.end(job.id);
  assert.equal(ended.state, 'stopped');
  assert.equal(fs.readFileSync(path.resolve(f.root, ended.logFile), 'utf8'), 'начала\n');
  assert.equal(fs.existsSync(path.join(f.logDir, 'runs.json')), false);
});

test('ошибка запуска создаёт один завершённый отчёт с кодом 127', { timeout: 6000 }, async t => {
  const machine = { bash: path.join(os.tmpdir(), 'nonexistent-c287-pult-fixture.exe'), docker: null, route: null, gitRoot: null };
  const broken = { id: 'launch-error', section: 'demo', title: 'launch-error', risk: 'read', run: { bash: [] } };
  const f = await fixture(t, [broken], { machine });
  const ended = await f.end((await f.start('launch-error')).id);
  assert.equal(ended.state, 'fail');
  assert.equal(ended.code, 127);
  assert.match(fs.readFileSync(path.resolve(f.root, ended.logFile), 'utf8'), /^Не удалось запустить:/);
  const runs = JSON.parse(fs.readFileSync(path.join(f.logDir, 'runs.json'), 'utf8'));
  assert.equal(runs['launch-error'].code, 127);
  assert.equal(fs.readdirSync(f.logDir).filter(name => name.endsWith('-launch-error.log')).length, 1);
});

test('ротация сохраняет новый журнал при откате часов и прежний суффикс ИИ', { timeout: 6000 }, async t => {
  const f = await fixture(t, [command('rotation', 'console.log("data")')]);
  fs.mkdirSync(f.logDir, { recursive: true });
  for (let i = 0; i < 205; i += 1) {
    fs.writeFileSync(path.join(f.logDir, '20991231000000-' + i + '-legacy.log'), 'fixture');
  }
  const ai = path.join(f.logDir, '20000101000000-ait-run.log');
  fs.writeFileSync(ai, 'fixture AI');
  const finished = await f.end((await f.start('rotation')).id);
  assert.equal(fs.readFileSync(path.resolve(f.root, finished.logFile), 'utf8'), 'data\n');
  assert.equal(fs.readFileSync(ai, 'utf8'), 'fixture AI');
  assert.ok(fs.readdirSync(f.logDir).filter(file => file.endsWith('-legacy.log')).length < 205);
});
