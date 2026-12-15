// Сервер пульта на учебном каталоге: команды безвредные, прод и скрипты проекта не запускаются.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { COMMANDS, SCHEDULE } from '../catalog.mjs';
import { createPult, todoTarget } from '../server.mjs';
import { areaStatusFixture } from './area-status-git.fixture.mjs';

const say = (js) => ({ node: ['-e', js] });
const fake = {
  SECTIONS: [{ id: 's', title: 'Учебный', icon: '•', hint: 'x' }],
  RISKS: { read: { label: 'r', hint: 'r' }, 'prod-write': { label: 'w', hint: 'w' }, danger: { label: 'd', hint: 'd' } },
  ADVICE: [{ match: 'СТОП', say: 'совет' }],
  NOT_ON_BUTTONS: {},
  COMMANDS: [
    { id: 'ai-key-local', section: 's', title: 'Ключ ИИ', risk: 'local',
      run: { node: ['-e', "if (!process.argv.includes('--stdin')) process.exit(2); process.stdin.pipe(process.stdout)", '--'] } },
    { id: 'hello', section: 's', title: 'Привет', hint: 'h', time: '1', risk: 'read', run: say("console.log('привет'); console.log('A_PASSWORD=qwe')") },
    { id: 'fail', section: 's', title: 'Сбой', hint: 'h', time: '1', risk: 'read', run: say("console.log('СТОП'); process.exit(3)") },
    { id: 'soft', section: 's', title: 'Находки', hint: 'h', time: '1', risk: 'read', run: { ...say("console.log('✗ плохо'); process.exit(1)"), soft: true } },
    { id: 'long', section: 's', title: 'Долго', hint: 'h', time: '1', risk: 'read', run: say('setTimeout(()=>{}, 60000)') },
    { id: 'write', section: 's', title: 'Запись', hint: 'h', time: '1', risk: 'prod-write', confirm: 'да?', run: say('setTimeout(()=>{}, 60000)') },
    { id: 'write2', section: 's', title: 'Запись 2', hint: 'h', time: '1', risk: 'prod-write', confirm: 'да?', run: say("console.log('w2')") },
    { id: 'boom', section: 's', title: 'Опасно', hint: 'h', time: '1', risk: 'danger', confirm: 'да?', word: 'СЛОВО', run: say("console.log('boom')") },
    { id: 'pick', section: 's', title: 'Выбор', hint: 'h', time: '1', risk: 'read', params: [{ name: 'n', label: 'Н', options: [{ value: '1', label: '1' }] }], run: say("console.log('p')") },
  ],
};

const machine = { bash: null, gitRoot: null, docker: null, route: null, home: os.homedir() };
let pult, port, logDir;

before(async () => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-'));
  pult = createPult({ catalog: fake, machine, logDir, statusFn: async () => ({ fake: true }) });
  port = await pult.listen(0);
});
after(async () => {
  for (const j of pult.jobs.values()) if (j.state === 'running') process.kill(j.pid);
  await pult.close();
});

function raw(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: s, json: () => JSON.parse(s) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const api = (p, body) => raw(p, { method: body ? 'POST' : 'GET', headers: { 'X-Pult-Token': pult.token, 'Content-Type': 'application/json' }, body });

async function finished(id) {
  for (let i = 0; i < 200; i++) {
    const j = pult.jobs.get(id);
    if (j.state !== 'running') return j;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('команда не завершилась');
}

test('без ключа сессии — отказ, на странице ключ есть', async () => {
  assert.equal((await raw('/api/catalog')).status, 401);
  assert.equal((await raw('/api/run', { method: 'POST', body: { id: 'hello' } })).status, 401);
  assert.ok((await raw('/')).text.includes(pult.token));
});

test('чужой Host и чужой Origin — отказ', async () => {
  const h = { 'X-Pult-Token': pult.token };
  assert.equal((await raw('/api/catalog', { headers: { ...h, Host: 'evil.example' } })).status, 403);
  assert.equal((await raw('/', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await raw('/api/catalog', { headers: { ...h, Origin: 'https://evil.example' } })).status, 403);
});

test('запуск только из каталога', async () => {
  assert.equal((await api('/api/run', { id: 'нет такой' })).status, 404);
  assert.equal((await api('/api/run', { id: 'pick', params: { n: '2' } })).status, 400);
  assert.equal((await api('/api/run', { id: 'pick', params: { n: '1', x: 'y' } })).status, 400);
});

test('вывод, маска пароля, журнал на диске', async () => {
  const { job } = (await api('/api/run', { id: 'hello' })).json();
  const j = await finished(job.id);
  assert.equal(j.state, 'ok');
  assert.deepEqual(j.lines, ['привет', 'A_PASSWORD=***']);
  const file = fs.readdirSync(logDir).find((f) => f.endsWith('-hello.log'));
  await new Promise((r) => setTimeout(r, 50));
  const text = fs.readFileSync(path.join(logDir, file), 'utf8');
  assert.ok(text.includes('привет') && !text.includes('qwe'));
});

test('ключ ИИ передаётся через stdin и скрывается в журнале', async () => {
  const id = 'ai-key-local';
  assert.equal((await api('/api/run', { id, secret: 'kppd_test' })).status, 400);
  const secret = 'sk-ant-' + 'x'.repeat(24);
  const { job } = (await api('/api/run', { id, secret })).json();
  const result = await finished(job.id);
  assert.equal(result.code, 0);
  assert.deepEqual(result.lines, ['[скрыто]']);
  const output = fs.readFileSync(path.join(logDir, path.basename(result.logFile)), 'utf8');
  assert.equal(output.trim(), '[скрыто]');
});

test('код ошибки и подсказка', async () => {
  const { job } = (await api('/api/run', { id: 'fail' })).json();
  const j = await finished(job.id);
  assert.equal(j.state, 'fail');
  assert.equal(j.code, 3);
  assert.deepEqual(j.advice, ['совет']);
});

test('код 1 у команды с находками — не сбой, запуск запомнен', async () => {
  const { job } = (await api('/api/run', { id: 'soft' })).json();
  assert.equal((await finished(job.id)).state, 'found');
  const runs = JSON.parse(fs.readFileSync(path.join(logDir, 'runs.json'), 'utf8'));
  assert.equal(runs.soft.code, 0);
  assert.deepEqual(runs.soft.bad, ['✗ плохо']);
});

test('запись без подтверждения не стартует — проверяет сервер', async () => {
  assert.equal((await api('/api/run', { id: 'write2' })).status, 403);
  assert.equal((await api('/api/run', { id: 'boom', confirmed: true })).status, 403);
  assert.equal((await api('/api/run', { id: 'boom', confirmed: true, word: 'ДРУГОЕ' })).status, 403);
  const ok = await api('/api/run', { id: 'boom', confirmed: true, word: 'СЛОВО' });
  assert.equal(ok.status, 200);
  await finished(ok.json().job.id);
});

test('две записи на сайт разом и повтор команды — отказ, Остановить работает', async () => {
  const { job } = (await api('/api/run', { id: 'write', confirmed: true })).json();
  assert.equal((await api('/api/run', { id: 'write2', confirmed: true })).status, 409);
  assert.equal((await api('/api/run', { id: 'write', confirmed: true })).status, 409);
  for (const action of ['run', 'resume', 'retry']) {
    const blocked = await raw(`/api/document-intake/${action}`, { method: 'POST', headers: { 'X-Pult-Token': pult.token, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }, body: {} });
    assert.equal(blocked.status, 409, `разбор ${action} не запускается одновременно с выкладкой`);
  }
  const read = (await api('/api/run', { id: 'hello' })).json();
  await finished(read.job.id);
  assert.equal((await api('/api/stop', { id: job.id })).status, 200);
  assert.equal((await finished(job.id)).state, 'stopped');
  assert.equal((await api('/api/run', { id: 'write2', confirmed: true })).status, 200);
});

test('вкладка закрывается, идущая команда остаётся', async () => {
  const done = (await api('/api/run', { id: 'hello' })).json().job;
  await finished(done.id);
  const live = (await api('/api/run', { id: 'long' })).json().job;
  const one = (await api('/api/close', { ids: [done.id, live.id] })).json();
  assert.deepEqual(one.closed, [done.id]);
  assert.ok(!pult.jobs.has(done.id));
  const other = (await api('/api/run', { id: 'hello' })).json().job;
  await finished(other.id);
  const all = (await api('/api/close', {})).json();
  assert.ok(all.closed.includes(other.id));
  assert.ok(pult.jobs.has(live.id) && all.running === 1);
  await api('/api/stop', { id: live.id });
  await finished(live.id);
});

test('поручения: чужой id отклоняется', async () => {
  assert.equal((await api('/api/todo', { id: 'нет такого', action: 'done' })).status, 404);
});

test('браузерный batch policy модуль доступен с правильным содержимым', async () => {
  const response = await raw('/chain.mjs');
  assert.equal(response.status, 200);
  assert.match(response.text, /export function isBatchSafe/);
});

test('в каталоге для страницы нет способа запуска', async () => {
  const text = (await api('/api/catalog')).text;
  assert.ok(!text.includes('"run"'));
});

test('поручение: «сделано» хранится в pult/.state/done.json и переживает журнал запусков', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-root-'));
  fs.mkdirSync(path.join(root, 'pult'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pult', 'todo.json'), JSON.stringify([{ id: 'a', added: '2026-01-01', title: 'А', why: 'w', link: 'http://x' }]));
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-logs-'));
  const p2 = createPult({ catalog: fake, machine, root, logDir: logs, statusFn: async () => ({ fake: true }) });
  const port2 = await p2.listen(0);
  try {
    const post = (body) => fetch(`http://127.0.0.1:${port2}/api/todo`, { method: 'POST', headers: { 'X-Pult-Token': p2.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const r = await (await post({ id: 'a', action: 'done' })).json();
    assert.equal(r.done, true);
    const file = path.join(root, 'pult', '.state', 'done.json');
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).a.at > 0);
    fs.rmSync(path.join(logs, 'runs.json'), { force: true }); // журнал запусков пропал — отметка осталась
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).a.how, 'button');
  } finally { await p2.close(); }
});

import { readStatus } from '../server.mjs';
test('T23: фоновый статус только локальный; legacy dcnight не выдаётся за свой стенд', async () => {
  const calls = [];
  const status = await readStatus({ docker: 'docker' }, {}, { standFn: () => null, dockerEnv: { DOCKER_HOST: 'unix:///var/run/docker.sock' }, shFn: async (file, args) => { calls.push([file, ...args]); return { ok: true, out: file === 'docker' ? 'dcnight-mongo\ndcnight-backend\n' : '' }; } });
  assert.equal(status.site, null); assert.equal(status.productionChecked, false);
  assert.equal(status.nightStand, false); assert.equal(status.legacyNightStand, true);
  assert.ok(calls.every((args) => !/https?:|curl|api\.sh/.test(args.join(' '))));
});
test('T23: /api/status использует statusFn-заглушку, без production', async () => {
  const result = await api('/api/status');
  assert.equal(result.status, 200); assert.equal(result.json().fake, true);
});

test('C317: неудачное локальное сравнение Git не равно совпадению', async () => {
  for (const [result, expected] of [
    [{ ok: false, out: '' }, [null, null]],
    [{ ok: true, out: 'пусто' }, [null, null]],
    [{ ok: true, out: '0\t0\n' }, [0, 0]],
    [{ ok: true, out: '2\t3\n' }, [2, 3]],
  ]) {
    const calls = [];
    const state = await readStatus({}, {}, { standFn: () => null, shFn: async (file, args) => {
      calls.push([file, ...args]);
      return args[0] === 'rev-list' ? result : { ok: true, out: '' };
    } });
    assert.deepEqual([state.ahead, state.behind], expected);
    assert.ok(calls.every(([, cmd]) => cmd !== 'fetch' && cmd !== 'pull'));
  }
});

test('C317: смена версии не прерывает команду, просмотр или ввод', async t => {
  const { root } = areaStatusFixture(t);
  const restarts = [];
  const p2 = createPult({ catalog: fake, machine: {}, root, statusFn: async () => ({}), stampFn: () => 'учебная новая версия',
    onRestart: (port, relaunch) => restarts.push({ port, relaunch }) });
  t.after(() => p2.close());
  const port = await p2.listen(0);
  const get = async (hold = false) => (await fetch(`http://127.0.0.1:${port}/api/status`, {
    headers: { 'X-Pult-Token': p2.token, ...(hold ? { 'X-Pult-Hold': '1' } : {}) },
  })).json();
  p2.jobs.set('учебный запуск', { id: 'fixture', state: 'running', cmdId: 'hello' });
  assert.equal((await get()).restarting, false);
  assert.equal((await get()).activeJobs, 1);
  p2.jobs.clear();
  const held = await get(true);
  assert.equal(held.pult.deferred, true);
  assert.equal(held.restarting, false);
  assert.deepEqual(restarts, []);
  assert.equal((await get()).restarting, true);
  const launch = await fetch(`http://127.0.0.1:${port}/api/run`, { method: 'POST',
    headers: { 'X-Pult-Token': p2.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'hello' }) });
  assert.equal(launch.status, 409);
  assert.equal(p2.jobs.size, 0);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.deepEqual(restarts, [{ port, relaunch: true }]);
});
test('T23: ошибка cancellation transport возвращается пользователю; job остаётся running', async () => {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-cancel-'));
  const p2 = createPult({ catalog: fake, machine, logDir: logs, stateDir: path.join(logs, 'state'), statusFn: async () => ({ fake: true }), terminateFn: async () => ({ ok: false, error: 'fake Access denied' }) });
  const port2 = await p2.listen(0);
  const post = async (route, body) => fetch(`http://127.0.0.1:${port2}${route}`, { method: 'POST', headers: { 'X-Pult-Token': p2.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const { job } = await (await post('/api/run', { id: 'long' })).json();
    const response = await post('/api/stop', { id: job.id });
    assert.equal(response.status, 500); assert.match((await response.json()).error, /Access denied/);
    assert.equal(p2.jobs.get(job.id).state, 'running'); assert.equal(p2.jobs.get(job.id).stopped, false);
  } finally {
    for (const j of p2.jobs.values()) if (j.state === 'running') process.kill(j.pid);
    await p2.close();
  }
});

test('поручение разбора открывает текущий локальный порт', () => {
  assert.equal(todoTarget('#document-intake', '127.0.0.1:47899'), 'http://127.0.0.1:47899/#document-intake');
  assert.equal(todoTarget('#document-intake', 'outside.example:47899'), null);
  assert.equal(todoTarget('#unknown', '127.0.0.1:47899'), null);
  assert.equal(todoTarget('https://kppdf-crm.ru/db/app/', '127.0.0.1:47899'), 'https://kppdf-crm.ru/db/app/');
});

test('старое расписание восстановления Sportin игнорируется, другие задания работают', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pult-c333-drill-'));
  const drill = COMMANDS.find((c) => c.id === 'sportin-drill');
  assert.equal(drill.risk, 'prod-write');
  const drillRule = SCHEDULE.filter((r) => r.id === drill.id);
  assert.deepEqual(drillRule, []);
  fs.writeFileSync(path.join(temp, 'schedule.json'), JSON.stringify({
    [drill.id]: { enabled: true, kind: 'monthly', day: 1, time: '12:00' },
  }));
  const probe = 'c333-safe-fixture';
  const panel = createPult({
    logDir: temp, stateDir: path.join(temp, 'state'), machine,
    statusFn: async () => ({ fake: true }),
    now: () => new Date(2026, 11, 15, 13),
    catalog: { ...fake,
      COMMANDS: [{ ...drill, run: say("process.exitCode=91") },
        { id: probe, section: 's', title: 'Учебная команда', risk: 'local', run: say("console.log('fixture')") }],
      SCHEDULE: [...drillRule, { id: probe, kind: 'daily', time: '12:00', enabled: true }],
    },
  });
  try {
    const port = await panel.listen(0);
    const origin = 'http://127.0.0.1:' + port;
    const headers = { 'X-Pult-Token': panel.token, 'Content-Type': 'application/json' };
    const normal = await fetch(origin + '/api/schedule', { headers });
    assert.deepEqual((await normal.json()).items.map((r) => r.id), [probe]);
    const old = await fetch(origin + '/api/schedule', { method: 'POST', headers,
      body: JSON.stringify({ id: drill.id, enabled: true }) });
    assert.equal(old.status, 400);
    const manual = await fetch(origin + '/api/run', { method: 'POST', headers,
      body: JSON.stringify({ id: drill.id, confirmed: true }) });
    assert.equal(manual.status, 409);
    assert.equal(panel.jobs.size, 0);
    assert.equal(panel.tickAuto()?.cmdId, probe);
    assert.equal(panel.jobs.size, 1);
    const deadline = Date.now() + 5000;
    while ([...panel.jobs.values()].some((j) => j.state === 'running') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal([...panel.jobs.values()][0].state, 'ok');
  } finally {
    await panel.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
