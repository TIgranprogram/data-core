import { EventEmitter } from 'node:events';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { Writable } from 'node:stream';

const source = fileURLToPath(new URL('../../', import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c287-job-streams-test-'));
const secret = 'sk-ant-' + 'x'.repeat(24);
const left = secret.slice(0, 15);
const right = secret.slice(15);
const hidden = '[скрыто]';
const maskLine = 'ключ ' + hidden;
let blockedWrites = 0;
const logDir = path.join(root, 'logs');
fs.mkdirSync(path.join(root, 'backend', 'scripts'), { recursive: true });
const originalWrite = fs.createWriteStream;
fs.createWriteStream = (file, options) => {
  const sink = originalWrite(file, options);
  if (!String(file).startsWith(logDir + path.sep)) return sink;
  const write = sink.write.bind(sink);
  sink.write = (chunk, ...args) => {
    if (String(chunk).includes(left) || String(chunk).includes(right)) {
      blockedWrites++;
      return write('Недопустимый учебный вывод заблокирован\n', ...args);
    }
    return write(chunk, ...args);
  };
  return sink;
};
let child;
let spawnCount = 0;
let blockedGit = 0;
childProcess.spawn = () => {
  spawnCount++;
  child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new Writable({ write(_, __, done) { done(); } });
  return child;
};
childProcess.execFile = (file, args, _, callback) => {
  if (file !== 'git' || args.join(' ') !== 'rev-parse HEAD') throw new Error('Внешняя команда запрещена');
  blockedGit++;
  queueMicrotask(() => callback(null, '94ea3698'));
};
syncBuiltinESMExports();

const { createPult } = await import(pathToFileURL(path.join(source, 'pult/server.mjs')));
const commands = [{ id: 'ai-key-local', title: 'Учебная команда', risk: 'read', run: { node: ['-e', '', '--'] } }];
const pult = createPult({
  root, logDir, statusFn: async () => ({}), stampFn: () => 'fixture',
  catalog: { SECTIONS: [], RISKS: {}, ADVICE: [], NOT_ON_BUTTONS: {}, COMMANDS: commands },
  machine: { bash: null, gitRoot: null, docker: null, route: null, home: root },
});
const abort = new AbortController();
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const summary = (lines, expected) => ({
  lines: lines.length,
  masks: lines.filter(line => line.includes(hidden)).length,
  fragments: lines.filter(line => line.includes(left) || line.includes(right)).length,
  exact: equal(lines, expected),
});
let pass = true; let eventsCancel = async () => abort.abort();
try {
  const origin = 'http://127.0.0.1:' + await pult.listen(0);
  const headers = { 'X-Pult-Token': pult.token, 'Content-Type': 'application/json' };
  const events = await fetch(origin + '/api/events', { headers, signal });
  if (!events.ok) throw new Error('SSE');
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  eventsCancel = () => reader.cancel();
  let buffer = '';
  async function next() {
    for (;;) {
      const split = buffer.indexOf('\n\n');
      if (split >= 0) {
        const part = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (part.startsWith('data: ')) return JSON.parse(part.slice(6));
      } else {
        const { value, done } = await reader.read();
        if (done) throw new Error('SSE закрыт');
        buffer += value;
      }
    }
  }
  async function run(name, drive, expected) {
    const start = await fetch(origin + '/api/run', {
      method: 'POST', headers,
      body: JSON.stringify({ id: 'ai-key-local', secret }),
    });
    if (!start.ok) throw new Error('Запуск учебной команды: ' + start.status);
    const { job } = await start.json();
    const send = (stream, data) => child[stream].emit('data', Buffer.from(data, 'utf8'));
    const end = (stream) => child[stream].emit('end');
    drive(send, end);
    child.emit('exit', 0);
    child.emit('close', 0);
    const sse = [];
    let terminal;
    for (;;) {
      const event = await next();
      if (event.type === 'line' && event.id === job.id) sse.push(event.line);
      if (event.type === 'end' && event.job.id === job.id) {
        terminal = event.job;
        break;
      }
    }
    const result = await (await fetch(origin + '/api/jobs', { headers })).json();
    const state = result.items.find(item => item.id === job.id);
    const file = path.resolve(root, terminal.logFile);
    const published = fs.existsSync(file) && !fs.existsSync(file + '.part');
    const fileLines = fs.readFileSync(file, 'utf8').replace(/\n$/, '').split('\n');
    const rows = [state.lines, sse, fileLines].map(lines => summary(lines, expected));
    const ok = published && terminal.state === 'ok' && rows.every(row => row.exact);
    pass &&= ok;
    console.log(JSON.stringify({ name, ok, published, state: rows[0], sse: rows[1], file: rows[2] }));
  }
  const word = Buffer.from('ключ ');
  await run('раздельно, разорванные CRLF и UTF-8', (send, end) => {
    send('stdout', word.subarray(0, 1));
    send('stdout', Buffer.concat([word.subarray(1), Buffer.from(left)]));
    send('stdout', right + '\r');
    send('stderr', 'соседняя строка\n');
    send('stdout', '\n');
    end('stdout');
    send('stderr', 'хвост');
    end('stderr');
  }, [maskLine, 'соседняя строка', 'хвост']);
  for (const [main, neighbor] of [['stdout', 'stderr'], ['stderr', 'stdout']]) {
    await run('чередование, секрет в ' + main, (send, end) => {
      send(main, word.subarray(0, 1));
      send(main, Buffer.concat([word.subarray(1), Buffer.from(left)]));
      send(neighbor, 'контроль\n');
      end(neighbor);
      send(main, right);
      end(main);
    }, ['контроль', maskLine]);
  }
  await run('досрочное закрытие и два хвоста', (send, end) => {
    send('stdout', 'первый');
    child.stdout.emit('close');
    end('stdout');
    send('stderr', 'второй');
    end('stderr');
    child.stderr.emit('close');
  }, ['первый', 'второй']);
  await run('финализация декодера при завершении процесса', (send) => {
    send('stdout', Buffer.from([0xd0]));
    send('stderr', 'второй');
  }, ['\uFFFD', 'второй']);
  console.log(JSON.stringify({ spawnCount, blockedGit, blockedWrites, expectedScenarios: 5 }));
  if (!pass || spawnCount !== 5 || blockedGit !== 5 || blockedWrites !== 0) process.exitCode = 1;
} finally {
  await eventsCancel();
  await pult.close();
  fs.rmSync(root, { recursive: true, force: true });
}
