#!/usr/bin/env node
// Пульт data-core: локальный сервер окна с кнопками. Без зависимостей. Запуск — pult/Pult.cmd.
//   node pult/server.mjs [--no-open]   --no-open: без окна и без автовыхода (проверка, отладка)
// Доступ только с этого ПК: адрес 127.0.0.1, проверка Host и Origin, ключ сессии в каждом запросе.
// Запускается только то, что есть в catalog.mjs. Подтверждение рабочего сайта проверяет сервер, не страница.
import { labMonitor } from './lab-monitor.mjs';
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { testerState } from './tester.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import * as defaultCatalog from './catalog.mjs';
import { advise, LEVELS, runKey, todoDone } from './advisor.mjs';
import { auditCatalog, auditProblems } from './audit.mjs';
import { terminateProcess } from './process.mjs';
import { assertRun, dockerEndpointProbe, localDockerEndpoint } from '../tools/night-owner.mjs';
import { readAreaGate } from '../tools/area-gate.mjs';
import { aiLive, aiStopAll } from './ai-live.mjs';
import { createDocumentIntake } from './document-intake.mjs';
import { KINDS, SAFE_RISKS, WEEKDAYS, cleanRule, isDue, lastSlot, mergeRules, nextSlot, ruleText } from './schedule.mjs';
import { ROOT, ROUTE_LABEL, adviceFor, buildRun, childEnv, cleanLine, detectMachine, listProdScripts, missingNeeds, validateParams } from './dispatch.mjs';

import plan from '../tools/starozhil/project-plan.cjs';

const UI_DIR = path.join(ROOT, 'pult', 'ui');
const INTAKE_DIR = path.join(ROOT, 'tools', 'document-intake');
const AREA_GATE_SOURCES = [
  'tools/area-gate.mjs', 'tools/areas.mjs', 'tools/atlas-code.mjs', 'tools/starozhil/project-plan.cjs',
  'backend/pwa/sections/atlas-data.js', 'backend/pwa/sections/atlas-desk.js',
  'backend/pwa/sections/atlas-stock.js', 'backend/pwa/sections/help-guide-data.js',
];

/** Отпечаток кода пульта. Изменился — пульт перезапускается сам. */
export function codeStamp() {
  const dirs = [path.join(ROOT, 'pult'), UI_DIR, INTAKE_DIR];
  const parts = [];
  for (const d of dirs) {
    for (const f of fs.readdirSync(d).sort()) {
      if (d === INTAKE_DIR) {
        if (!/\.(mjs|ps1|py)$/.test(f) || /\.(test|fixture)\.mjs$/.test(f)) continue;
      } else if (d !== UI_DIR && !f.endsWith('.mjs') && f !== 'document-intake-folder.ps1') continue;
      const full = path.join(d, f);
      const st = fs.statSync(full);
      if (st.isFile()) parts.push(path.relative(ROOT, full) + ':' + st.mtimeMs);
    }
  }
  for (const file of AREA_GATE_SOURCES) parts.push(file + ':' + fs.statSync(path.join(ROOT, file)).mtimeMs);
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
}
const STAMP = codeStamp();
const SELF = fileURLToPath(import.meta.url);
/** Новый процесс пульта на том же порту (окно не открывать: старое окно перезагрузится само). */
function respawn(port) {
  const child = spawn(process.execPath, [SELF, '--no-open', '--respawned'], { cwd: ROOT, detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, PULT_PORT: String(port) } });
  child.unref();
}
const STATIC = { '/app.js': 'text/javascript; charset=utf-8', '/chain.mjs': 'text/javascript; charset=utf-8', '/area-status.js': 'text/javascript; charset=utf-8', '/project-plan.js': 'text/javascript; charset=utf-8', '/document-intake.js': 'text/javascript; charset=utf-8', '/document-intake-images.js': 'text/javascript; charset=utf-8', '/style.css': 'text/css; charset=utf-8', '/icon.svg': 'image/svg+xml' };

const AREA_NAMES = {
  admin: 'Администрирование', aitester: 'ИИ-тестировщик', 'backend-misc': 'Настройки сервера',
  'design-checks': 'Проверки интерфейса', 'local-ai': 'Локальный ИИ', pult: 'Пульт', 'pwa-core': 'Основа приложения',
  'pwa-sections': 'Разделы приложения', 'server-common': 'Общие службы сервера', 'server-core': 'Основа сервера',
  'server-db': 'База данных', 'server-modules': 'Модули сервера', 'server-scripts': 'Скрипты сервера',
  'server-test': 'Серверные тесты', starozhil: 'Старожил', 'tools-dc': 'Инструменты проекта',
};

async function areaStatus(root) {
  const { NODES } = await import('../backend/pwa/sections/atlas-data.js');
  const names = new Map(NODES.map(node => [node.id, node.t]));
  return readAreaGate(root, NODES).map(({ id, checks }) => {
    const results = Object.entries(checks).sort(([, a], [, b]) => Date.parse(b.date) - Date.parse(a.date));
    const selected = results.find(([, item]) => item.current && item.result === 'findings')
      ?? results.find(([, item]) => item.codeCurrent && item.result === 'findings')
      ?? results.find(([, item]) => item.current) ?? results[0];
    const [source, record] = selected ?? [];
    const state = record ? (record.current ? record.result : record.codeCurrent && record.reportAvailable === false ? 'report-unavailable' : 'stale') : 'empty';
    const check = record ? { source, date: record.date, commit: record.commit } : null;
    return { id, title: names.get(id) || AREA_NAMES[id] || id, state, check };
  }).sort((a, b) => a.title.localeCompare(b.title, 'ru'));
}
const MAX_JOB_LINES = 20000;
const KEEP_LOGS = 200;
const NEEDS_CONFIRM = new Set(['prod-write', 'danger']);
const MAX_PLAN_DOCUMENT = 512 * 1024;

function planDocumentPath(href) {
  if (href === '../pult/todo.json') return href.slice(3);
  if (!href.startsWith('../docs/') || !href.endsWith('.md')) return null;
  const file = href.slice(3);
  return file.split('/').every(part => part && !part.startsWith('.') && !/[\\:?#%\u0000-\u001f]/u.test(part)) ? file : null;
}

// Упоминание в журнале не меняет статус задачи в основном плане.
function releaseMentions(root) {
  const versions = new Map();
  try {
    const history = fs.readFileSync(path.join(root, 'docs', 'HISTORY.md'), 'utf8');
    for (const line of history.split(/\r?\n/)) {
      const match = line.match(/^- (?:\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2}) · (v\d+(?:\.\d+)+)(?: \(тег [^)]+\))? · (.+)$/u);
      if (!match) continue;
      for (const part of match[2].replace(/\[(C[\d-]+)\]\([^)]+\)/gu, '$1').split(/,\s*/u)) {
        const ids = part.match(/^C(\d+)(?:[–—-]C(\d+)|(-\d+))?(?=[ .]|$)/u);
        if (!ids) break;
        if (!ids[2]) versions.set(ids[0], match[1]);
        else if (+ids[2] - +ids[1] <= 100 && Number.isSafeInteger(+ids[2])) {
          for (let n = +ids[1]; n <= +ids[2]; n++) versions.set('C' + String(n).padStart(ids[1].length, '0'), match[1]);
        }
      }
    }
  } catch {
    return null;
  }
  return versions;
}

function projectPlanLinks(detail) {
  return [...detail.matchAll(/\[([^\]]+)\]\(([^)]+)\)/gu)].flatMap(([, label, href]) =>
    planDocumentPath(href) ? [{ label, href }] : []);
}

function readPlanDocument(root, task, href) {
  const row = plan.readPlan(root).find(item => item.id === task);
  if (!row || !projectPlanLinks(row.detail).some(link => link.href === href)) return null;
  const file = planDocumentPath(href);
  try {
    const repository = fs.realpathSync(root);
    const target = path.join(repository, file);
    const resolved = fs.realpathSync(target);
    if (path.relative(target, resolved) !== '') return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_PLAN_DOCUMENT) return null;
    return { file, text: fs.readFileSync(resolved, 'utf8') };
  } catch {
    return null;
  }
}

const sh = (file, args, timeout = 8000) => new Promise((res) => {
  execFile(file, args, { cwd: ROOT, timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout) => res({ ok: !err, out: stdout || '' }));
});

async function fetchJson(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return { ok: r.ok, code: r.status, json: await r.json().catch(() => null) };
  } catch { return { ok: false, code: 0, json: null }; }
}

function openExternal(target) {
  const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(opener, [target], { detached: true, stdio: 'ignore', windowsHide: true })
    .on('error', (error) => console.error('Не удалось открыть адрес: ' + error.message)).unref();
}

/** Внутреннее поручение открывается на текущем порту, включая PULT_PORT. */
export function todoTarget(link, host) {
  if (typeof link !== 'string') return null;
  if (!link.startsWith('#')) return link;
  if (link !== '#document-intake' || !/^(?:127\.0\.0\.1|localhost):[0-9]{1,5}$/.test(host || '')) return null;
  return `http://${host}/${link}`;
}

/** Пока запущен локальный интерфейс, автоподтягивание не меняет привязанные файлы. */
export function canAutoPull(status, activeJobs, elapsedMs) {
  return status.behind > 0 && status.dirty === 0 && !status.ahead && status.localBackendRunning === false && activeJobs === 0 && elapsedMs > 600000;
}

/** Команды, что пишут в тестовую БД: вместе не запускаются (иначе ложные красные e2e). */
const TEST_GROUP = new Set(['check-full', 'code-check', 'code-e2e', 'night-run', 'site-audit']);

/** Полоса состояния вверху окна: только локальное чтение, без production transport. */
export async function readStatus(machine, runs = {}, { shFn = sh, dockerEnv = process.env, standFn = () => {
  try { const run = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', '.night', 'current-stand.json'), 'utf8')); return assertRun(run); } catch { return null; }
} } = {}) {
  const manual = standFn();
  const empty = { ok: false, out: '' };
  const localDocker = (async () => {
    if (!machine.docker) return false;
    const { args, host } = dockerEndpointProbe(dockerEnv);
    const endpoint = args ? await shFn('docker', args) : { ok: true, out: host };
    return endpoint.ok && localDockerEndpoint(endpoint.out);
  })();
  const [branch, counts, gate, all, docker, admin, owned] = await Promise.all([
    shFn('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    shFn('git', ['rev-list', '--left-right', '--count', 'HEAD...@{u}']),
    shFn('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '--', 'backend', 'deploy', 'docker-compose.prod.yml']),
    shFn('git', ['status', '--porcelain']),
    localDocker.then((isLocal) => isLocal ? shFn('docker', ['ps', '--format', '{{.Names}}'], 6000) : empty),
    shFn('net', ['session']),
    localDocker.then((isLocal) => isLocal && manual ? shFn('docker', ['ps', '--filter', `label=dc.night.run=${manual.id}`, '--filter', `label=com.docker.compose.project=${manual.project}`, '--format', '{{.ID}}'], 6000) : empty),
  ]);
  const counters = counts.ok && /^(\d+)\s+(\d+)$/u.exec(counts.out.trim());
  const parsed = counters ? counters.slice(1).map(Number) : [];
  const [ahead, behind] = parsed.length && parsed.every(Number.isSafeInteger) ? parsed : [null, null];
  const lines = (s) => s.split(/\r?\n/).filter(Boolean);
  const undeployed = 0; // Без live-проверки версия production неизвестна.
  return {
    branch: branch.out.trim() || '?',
    ahead,
    behind,
    gateFiles: lines(gate.out).map((l) => l.slice(3)),
    dirty: lines(all.out).length,
    docker: !!docker.ok,
    nightStand: !!owned.ok && !!owned.out.trim(),
    testerRunning: testerRunning(), // ИИ-тестировщик работает на стенде — не советовать остановить стенд
    legacyNightStand: /^dcnight/m.test(docker.out),
    localSite: /^datacore-backend$/m.test(docker.out),
    localBackendRunning: docker.ok ? lines(docker.out).some((name) => /^(?:datacore-backend|dcnight-backend|dc-[a-f0-9]{24}-night-backend)$/.test(name.trim())) : null,
    admin: !!admin.ok,
    route: machine.route ? ROUTE_LABEL[machine.route] : null,
    undeployed,
    site: null,
    version: null,
    productionChecked: false,
  };
}

/** ИИ-тестировщик идёт: run.json с пульсом не старше 4 минут (tools/ai-tester/run.mjs). */
export function testerRunning(root = ROOT) {
  try { const r = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'logs', 'ai-tester', 'run.json'), 'utf8')); return Date.now() - Number(r.beat) < 4 * 60000 && !(r.until && Date.now() > Number(r.until) + 20 * 60000); } catch { return false; }
}

export function createPult({ catalog = defaultCatalog, machine = detectMachine(), root = ROOT, logDir = path.join(root, 'pult', 'logs'), stateDir = path.join(root, 'pult', '.state'), onIdle = null, idleDelayMs = 15_000, onRestart = null, stampFn = codeStamp, statusFn = readStatus, terminateFn = terminateProcess, now = () => new Date(), documentIntake = {} } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const jobs = new Map();
  let restartAt = 0; // время, когда пульт ушёл на перезапуск после обновления кода
  let restartTimer;
  let pulledAt = 0; // автообновление из GitHub (не чаще раза в 10 минут)
  const autoPull = statusFn === readStatus; // только с настоящим состоянием (не в тестах)
  const clients = new Set();
  let port = 0;
  let idleTimer = null;
  let closing = false;
  const prodScripts = () => listProdScripts(root);
  const laptop = labMonitor(root, logDir);
  const runsFile = path.join(logDir, 'runs.json');
  const scheduleFile = path.join(logDir, 'schedule.json'); // правки автозапуска — у каждого ПК свои
  const autoTried = {}; // id → срок, на который уже пробовали: не повторять каждую минуту, если команда не запустилась

  /** Поручения Claude пользователю. Файл в git: одинаков дома и на работе. */
  function readTodo() {
    try { return JSON.parse(fs.readFileSync(path.join(root, 'pult', 'todo.json'), 'utf8')); } catch { return []; }
  }

  /** Журнал последних запусков как он лежит в файле. */
  function readRunsRaw() {
    try { return JSON.parse(fs.readFileSync(runsFile, 'utf8')); } catch { return {}; }
  }

  /** Что сделано из поручений: pult/.state/done.json, { id поручения: { at, how } }. Живёт, пока лежит файл, а не последние запуски. */
  const doneFile = path.join(stateDir, 'done.json');
  function readDone() {
    try { return JSON.parse(fs.readFileSync(doneFile, 'utf8')); } catch { return {}; }
  }
  function markDone(id, how) {
    const d = readDone();
    d[id] = { at: Date.now(), how };
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(doneFile, JSON.stringify(d, null, 1));
  }

  /** Когда и чем кончился последний запуск каждой команды: основа экрана «Что делать сейчас».
   *  Отметки из done.json (если не старше постановки поручения) выглядят как «todo:<id>»; нет файла — прежнее поведение по журналу запусков. */
  function readRuns() {
    const runs = readRunsRaw();
    const done = readDone();
    for (const t of readTodo()) {
      const d = done[t.id];
      if (d && d.at >= Date.parse(t.added)) runs[`todo:${t.id}`] = { at: d.at, code: 0 };
    }
    return runs;
  }

  function saveRun(job) {
    if (job.state === 'stopped') return;
    const runs = readRunsRaw();
    const text = job.lines.filter((l) => l.trim());
    runs[job.cmdId] = {
      at: job.endedAt, code: job.state === 'found' ? 0 : job.code, commit: job.commit,
      last: (text[text.length - 1] || '').slice(0, 200),
      bad: text.filter((l) => l.startsWith('✗')).slice(0, 3).map((l) => l.slice(0, 200)),
    };
    // команда с полями (какой скрипт) — ещё и под ключом с ними: пункт дел со своим скриптом закрывается только своим запуском
    const pk = runKey(job.cmdId, job.params); if (pk !== job.cmdId) runs[pk] = runs[job.cmdId];
    fs.writeFileSync(runsFile, JSON.stringify(runs, null, 1));
    // успешный запуск команды поручения после его постановки — навсегда в done.json
    if (runs[job.cmdId].code === 0) {
      for (const t of readTodo()) if (t.cmd && runKey(t.cmd, t.params) === pk && runs[pk].at >= Date.parse(t.added)) markDone(t.id, 'run');
    }
  }

  const send = (event) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of clients) c.write(data);
  };

  const running = () => [...jobs.values()].filter((j) => j.state === 'running');
  const intake = createDocumentIntake({ ...documentIntake, stateDir, changed: () => {
    send({ type: 'document-intake' });
    checkIdle();
  } });
  const activeCount = () => running().length + Number(intake.busy());

  function checkIdle() {
    clearTimeout(idleTimer);
    if (closing || !onIdle || clients.size || activeCount()) return;
    idleTimer = setTimeout(() => { if (!clients.size && !activeCount()) onIdle(); }, idleDelayMs);
  }

  function publicCatalog() {
    const scripts = prodScripts();
    return {
      groups: catalog.GROUPS,
      levels: LEVELS,
      switches: catalog.SWITCHES || [],
      sections: catalog.SECTIONS,
      risks: catalog.RISKS,
      problems: auditProblems(auditCatalog(catalog, root)),
      commands: catalog.COMMANDS.map(({ run, ...c }) => ({
        ...c,
        blocked: missingNeeds(c, machine),
        kind: run.open ? 'link' : run.folder ? 'folder' : 'job',
        params: (c.params || []).map((p) => (p.from === 'prodScripts'
          // первым — «не выбран»: без явного выбора запись не начнётся (раньше по умолчанию брался первый скрипт)
          ? { ...p, options: [{ value: '', label: '— выберите скрипт —' }, ...scripts.map((s) => ({ value: s, label: s }))] } : p)),
      })),
    };
  }

  function rotateLogs(keepFile) {
    const files = fs.readdirSync(logDir).filter((f) => f.endsWith('.log') && !/-ait-(run|stop|report|check|cleanup)\.log$/.test(f)).sort();
    const excess = Math.max(0, files.length - KEEP_LOGS);
    for (const f of files.filter((f) => f !== keepFile).slice(0, excess)) fs.unlinkSync(path.join(logDir, f));
  }

  function startJob(cmd, spec, auto = false, secret) {
    fs.mkdirSync(logDir, { recursive: true });
    const time = now();
    const stamp = new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().replace(/\D/g, '').slice(0, 17);
    const id = crypto.randomBytes(6).toString('hex');
    const logFile = path.join(logDir, `${stamp}-${id}-${cmd.id}.log`);
    const partialLog = logFile + '.part';
    const log = fs.createWriteStream(partialLog, { flags: 'wx' });
    const logClosed = new Promise((resolve) => log.once('close', resolve));
    let logFailed = false, logOpened = false;
    log.once('open', () => { logOpened = true; });
    log.on('error', () => { logFailed = true; });
    const job = { id, cmdId: cmd.id, title: auto ? `⏰ ${cmd.title}` : cmd.title, auto, risk: cmd.risk, state: 'running', startedAt: Date.now(), lines: [], code: null, advice: [], logFile: null };
    jobs.set(id, job);
    sh('git', ['rev-parse', 'HEAD']).then((r) => { job.commit = r.out.trim(); });
    send({ type: 'start', job: summary(job) });

    const emit = (raw) => {
      const line = cleanLine(secret ? raw.replaceAll(secret, '[скрыто]') : raw);
      if (job.lines.length < MAX_JOB_LINES) job.lines.push(line);
      if (!logFailed && !log.destroyed) log.write(`${line}\n`);
      send({ type: 'line', id, line });
    };
    // Каждый поток завершает свои строки до маскирования и публикации.
    function collectStream() {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      let trailingCR = false;
      let ended = false;

      function feed(text) {
        if (!text) return;
        const skipLF = trailingCR && text.startsWith('\n');
        trailingCR = text.endsWith('\r');
        const parts = (pending + (skipLF ? text.slice(1) : text)).split(/\r\n|\n|\r/);
        pending = parts.pop();
        parts.forEach(emit);
      }

      return {
        write(chunk) {
          if (!ended) feed(decoder.write(chunk));
        },
        end() {
          if (ended) return;
          ended = true;
          feed(decoder.end());
          if (pending) emit(pending);
        },
      };
    }
    const stdout = collectStream();
    const stderr = collectStream();
    let child, completing = false;
    function launchError(error) {
      if (completing) return;
      emit(`Не удалось запустить: ${error.message}`);
      void finish(127);
    }
    try { child = spawn(spec.file, spec.args, { cwd: spec.cwd, env: { ...childEnv(machine), ...spec.env }, stdio: [secret ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (error) { launchError(error); }
    if (child) {
      job.pid = child.pid;
      for (const [stream, collector] of [[child.stdout, stdout], [child.stderr, stderr]]) {
        stream.on('data', collector.write);
        stream.once('end', collector.end);
        stream.once('close', collector.end);
      }
      child.on('error', launchError);
      child.once('exit', () => { job.pid = null; });
      child.on('close', (code) => { void finish(code ?? 1); });
      if (secret) {
        child.stdin.on('error', () => { if (!completing) emit('Не удалось передать ключ скрипту.'); });
        child.stdin.end(`${secret}\n`);
      }
    }

    async function finish(code) {
      if (completing) return;
      completing = true;
      job.pid = null;
      stdout.end();
      stderr.end();
      if (!log.destroyed) log.end();
      await logClosed;
      if (!logFailed && log.writableFinished) {
        try {
          fs.renameSync(partialLog, logFile);
          job.logFile = path.relative(root, logFile);
        } catch { logFailed = true; }
      }
      if (!job.logFile) {
        job.logError = 'Не удалось сохранить полный журнал.';
        try { if (logOpened) fs.rmSync(partialLog, { force: true }); } catch { /* неполный файл не публикуется */ }
      }
      job.code = code;
      job.state = job.stopped ? 'stopped' : code === 0 ? 'ok' : cmd.run.soft && code === 1 ? 'found' : 'fail';
      job.endedAt = Date.now();
      job.advice = adviceFor(job.lines.join('\n'), catalog.ADVICE);
      if (job.logError) job.advice.push(job.logError);
      try { saveRun(job); } catch { job.advice.push('Не удалось записать результат в историю запусков.'); }
      try { rotateLogs(path.basename(logFile)); } catch { job.advice.push('Не удалось выполнить ротацию журналов.'); }
      send({ type: 'end', job: summary(job) });
      checkIdle();
    }
    return job;
  }

  const summary = ({ lines, pid, ...j }) => j;

  async function stopJob(job) {
    job.stopped = true;
    const result = await terminateFn(job.pid);
    if (!result.ok && job.state === 'running') { job.stopped = false; throw new Error('Остановка не выполнена: ' + result.error); }
  }

  /** Одна кнопка: проверки → запуск. Ошибка — { status, error }. */
  function runCommand({ id, params, confirmed, word, secret, auto = false }) {
    if (restartAt) return { status: 409, error: 'Дождитесь обновления пульта.' };
    const cmd = catalog.COMMANDS.find((c) => c.id === id);
    if (!cmd) return { status: 404, error: 'Такой команды нет в каталоге' };
    const blocked = missingNeeds(cmd, machine);
    if (blocked.length) return { status: 409, error: blocked[0] };
    let values;
    try { values = validateParams(cmd, params, prodScripts()); } catch (e) { return { status: 400, error: e.message }; }
    if ((NEEDS_CONFIRM.has(cmd.risk) || cmd.confirm) && confirmed !== true) return { status: 403, error: 'Нужно подтверждение' };
    if (cmd.word && word !== cmd.word) return { status: 403, error: `Для запуска введите слово ${cmd.word}` };
    if (id === 'ait-run' && testerState(root, readRuns(), [...jobs.values()]).busy) return { status: 409, error: 'Проверка уже запускается или работает. Дождитесь её завершения; при обрыве откройте результаты.' };
    const spec = buildRun(cmd, values, machine, root);
    if (id === 'ai-key-local') {
      if (typeof secret !== 'string' || secret.length > 400 || !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(secret) || /\s/.test(secret)) {
        return { status: 400, error: 'Вставьте секретный ключ Anthropic вида sk-ant-….' };
      }
      spec.args.push('--stdin');
    }
    if (spec.open || spec.folder) { openExternal(spec.open || spec.folder); return { opened: true }; }
    const live = running();
    if (live.some((j) => j.cmdId === id)) return { status: 409, error: 'Эта команда уже идёт' };
    const testBusy = TEST_GROUP.has(id) ? live.find((j) => TEST_GROUP.has(j.cmdId)) : null;
    if (testBusy) return { status: 409, error: `Проверки делят одну тестовую базу. Сначала дождитесь: ${testBusy.title}` };
    const busy = live.find((j) => NEEDS_CONFIRM.has(j.risk));
    if (NEEDS_CONFIRM.has(cmd.risk) && busy) return { status: 409, error: `Сначала дождитесь: ${busy.title}` };
    if (NEEDS_CONFIRM.has(cmd.risk) && intake.busy()) return { status: 409, error: 'Сначала дождитесь завершения разбора документов' };
    const job = startJob(cmd, spec, auto, id === 'ai-key-local' ? secret : undefined); job.params = values;
    return { job: summary(job) };
  }

  // ---------- автозапуск (schedule.mjs) ----------
  function readRules() {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(scheduleFile, 'utf8')); } catch { /* нет правок — умолчания */ }
    return mergeRules(catalog.SCHEDULE || [], saved);
  }

  function scheduleView() {
    const runs = readRuns(), t = now();
    return {
      kinds: KINDS, weekdays: WEEKDAYS,
      items: readRules().map((r) => {
        const c = catalog.COMMANDS.find((x) => x.id === r.id);
        return { ...r, title: c?.title || r.id, hint: c?.hint || '', section: c?.section, text: ruleText(r), next: r.enabled ? nextSlot(r, t).getTime() : null, last: runs[r.id] || null, blocked: c ? missingNeeds(c, machine) : ['Команды нет в каталоге'] };
      }),
    };
  }

  function saveRule(id, patch) {
    const base = (catalog.SCHEDULE || []).find((r) => r.id === id);
    if (!base) throw new Error('Такой команды нет в автозапуске');
    const cur = readRules().find((r) => r.id === id);
    const rule = cleanRule(base, { ...cur, ...patch });
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(scheduleFile, 'utf8')); } catch { /* первый раз */ }
    saved[id] = rule;
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(scheduleFile, JSON.stringify(saved, null, 1));
    return rule;
  }

  /** Раз в минуту: одна просроченная команда за раз и только когда ничего не идёт — ручной запуск не толкается с автоматическим. */
  function tickAuto() {
    if (activeCount() || restartAt) return null;
    const runs = readRuns(), t = now();
    for (const r of readRules()) {
      const slot = lastSlot(r, t).getTime();
      if (!isDue(r, runs[r.id]?.at, t) || autoTried[r.id] === slot) continue;
      autoTried[r.id] = slot;
      const cmd = catalog.COMMANDS.find((c) => c.id === r.id);
      if (!cmd || !SAFE_RISKS.has(cmd.risk) || cmd.confirm) continue; // запись на сайт — только руками
      const out = runCommand({ id: r.id, params: r.params || {}, auto: true });
      if (out.job) return out.job;
    }
    return null;
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { s += c; if (s.length > 64 * 1024) reject(new Error('слишком большой запрос')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  });

  async function handle(req, res) {
    const allowed = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!allowed.includes(req.headers.host)) return json(res, 403, { error: 'Чужой адрес' });
    const origin = req.headers.origin;
    if (origin && !allowed.includes(origin.replace(/^http:\/\//, ''))) return json(res, 403, { error: 'Чужая страница' });
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname === '/api/ping') return json(res, 200, { app: 'datacore-pult', stamp: STAMP });
    // запущен новый пульт, а этот — со старым кодом: уступить порт, если ничего не идёт (отпечаток — доказательство, что просит тот же проект)
    if (req.method === 'POST' && url.pathname === '/api/upgrade') {
      const { stamp } = await readBody(req);
      if (!onRestart || stamp === STAMP || stamp !== stampFn()) return json(res, 409, { error: 'Не нужно' });
      if (activeCount() || restartAt) return json(res, 409, { error: 'Идёт команда или обновление пульта' });
      restartAt = Date.now();
      json(res, 200, { ok: true });
      restartTimer = setTimeout(() => onRestart(port, false), 200);
      return undefined;
    }
    if (url.pathname === '/') {
      const html = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8').replace('__TOKEN__', token);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'" });
      return res.end(html);
    }
    if (STATIC[url.pathname]) {
      res.writeHead(200, { 'Content-Type': STATIC[url.pathname], 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(UI_DIR, url.pathname.slice(1))));
    }
    if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Нет такого адреса' });
    const given = req.headers['x-pult-token'] || url.searchParams.get('t');
    if (given !== token) return json(res, 401, { error: 'Нет ключа сессии' });

    const intakeRoute = /^\/api\/document-intake\/([a-z]+)$/.exec(url.pathname);
    if (intakeRoute) {
      if (req.headers['x-pult-token'] !== token) return json(res, 401, { error: 'Нет ключа сессии' });
      if ((origin || req.method === 'POST') && origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'Чужая страница' });
      const [, action] = intakeRoute;
      if (req.method === 'POST' && ['run', 'resume', 'retry', 'analyze', 'prepare', 'send', 'imagesprepare', 'imagessend', 'imagescontracts', 'ordersprepare', 'orderssend'].includes(action) && (restartAt || running().some((j) => NEEDS_CONFIRM.has(j.risk)))) {
        return json(res, 409, { error: 'Дождитесь завершения текущей команды или обновления пульта.' });
      }
      try {
        const result = await intake.route(req.method, action, readBody.bind(null, req));
        return json(res, result.status, result.body);
      } catch {
        const error = ['folder', 'inbox', 'question'].includes(action) ? 'Не удалось открыть папку. Проверьте, что она доступна.'
          : action === 'report' ? 'Не удалось прочитать отчёт из выбранной папки.' : 'Действие не удалось. Проверьте настройки разбора.';
        return json(res, 500, { error });
      }
    }

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': ok\n\n');
      clients.add(res);
      clearTimeout(idleTimer);
      req.on('close', () => { clients.delete(res); checkIdle(); });
      return undefined;
    }
    if (req.method === 'GET' && url.pathname === '/api/catalog') return json(res, 200, publicCatalog());
    if (req.method === 'GET' && url.pathname === '/api/project-plan') {
      const versions = releaseMentions(root);
      return json(res, 200, { mentions: versions ? Object.fromEntries(versions) : null, items: plan.readPlan(root).map(row => ({ ...row, links: projectPlanLinks(row.detail) })) });
    }
    if (req.method === 'GET' && url.pathname === '/api/project-plan/document') {
      if (req.headers['x-pult-token'] !== token) return json(res, 401, { error: 'Нет ключа сессии' });
      const document = readPlanDocument(root, url.searchParams.get('task'), url.searchParams.get('href'));
      return document ? json(res, 200, document)
        : json(res, 404, { error: 'Документ недоступен в этом плане. Возможно, он перенесён в архив или отсутствует локально.' });
    }
    if (req.method === 'GET' && url.pathname === '/api/area-status') return json(res, 200, { items: await areaStatus(root) });
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const runs = readRuns();
      const status = await statusFn(machine, runs);
      const brief = Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, { at: v.at, code: v.code }]));
      // код пульта изменился (правка Claude): ничего не идёт — перезапуск сам, окно перезагрузится; идёт — после команды
      // окно ведёт цепочку «Выполнить все по очереди» (заголовок X-Pult-Chain) — не перезапускаться между шагами
      const disk = stampFn();
      const catalogLag = auditProblems(auditCatalog(catalog));
      const hold = req.headers['x-pult-chain'] || req.headers['x-pult-hold'];
      const restarting = onRestart && disk !== STAMP && activeCount() === 0 && !restartAt && !hold;
      if (restarting) { restartAt = Date.now(); restartTimer = setTimeout(() => onRestart(port, true), 300); }
      // Версия пульта: отпечаток файлов pult/ при старте (stamp) vs сейчас на диске (disk); каталог кнопок — отдельно.
      const pult = {
        stamp: STAMP,
        disk,
        current: disk === STAMP && catalogLag.length === 0,
        catalogOk: catalogLag.length === 0,
        deferred: !!hold,
        reason: disk !== STAMP
          ? 'Файлы пульта изменились'
          : (catalogLag.length ? 'Список действий расходится с текущими файлами проекта.' : ''),
      };
      // «Забрать обновления» сам: GitHub впереди, в папке нет правок и своих коммитов, ничего не идёт — git pull --ff-only.
      // Правки Claude в папке (dirty) или неотправленные коммиты — не трогаем; новый код пульта → он перезапустится сам.
      if (autoPull && !hold && !restartAt && canAutoPull(status, activeCount(), Date.now() - pulledAt)) {
        pulledAt = Date.now();
        execFile('git', ['pull', '--ff-only', '--quiet'], { cwd: root, windowsHide: true }, () => {});
      }
      return json(res, 200, { ...status, laptop: laptop(), activeJobs: running().length, documentIntakeBusy: intake.busy(), tester: testerState(root, runs, [...jobs.values()]), runs: brief, advice: advise(status, runs, catalog.COMMANDS.map((c) => ({ ...c, blocked: missingNeeds(c, machine) })), Date.now(), readTodo()), restarting: !!restartAt, pult });
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') return json(res, 200, { items: [...jobs.values()].map((j) => ({ ...summary(j), lines: j.lines })) });
    if (req.method === 'GET' && url.pathname === '/api/schedule') return json(res, 200, scheduleView());
    if (req.method === 'POST' && url.pathname === '/api/schedule') {
      const { id, ...patch } = await readBody(req);
      try { saveRule(id, patch); } catch (e) { return json(res, 400, { error: e.message }); }
      return json(res, 200, scheduleView());
    }
    // «Локальный ИИ сейчас» (15.11): модели, тестировщик, Старожил, тестовые браузеры — вживую; и «Остановить всё»
    if (req.method === 'GET' && url.pathname === '/api/ai') return json(res, 200, await aiLive(root));
    if (req.method === 'POST' && url.pathname === '/api/ai-stop') return json(res, 200, { done: await aiStopAll(root) });
    if (req.method === 'POST' && url.pathname === '/api/run') {
      const { auto, ...body } = await readBody(req); // auto — только у таймера, не со страницы
      const out = runCommand(body);
      return json(res, out.status || 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/todo') {
      const { id, action } = await readBody(req);
      const t = readTodo().find((x) => x.id === id);
      if (!t) return json(res, 404, { error: 'Такого поручения нет' });
      if (action === 'open' && t.link) {
        const target = todoTarget(t.link, req.headers.host);
        if (!target) return json(res, 400, { error: 'Неизвестный раздел пульта' });
        openExternal(target); return json(res, 200, { ok: true });
      }
      if (action === 'done') {
        markDone(t.id, 'button');
        return json(res, 200, { ok: true, done: todoDone(t, readRuns()) });
      }
      return json(res, 400, { error: 'Неизвестное действие' });
    }
    if (req.method === 'POST' && url.pathname === '/api/close') {
      const { ids } = await readBody(req);
      const closed = [...jobs.values()].filter((j) => j.state !== 'running' && (!ids || ids.includes(j.id))).map((j) => j.id);
      closed.forEach((id) => jobs.delete(id));
      send({ type: 'closed', ids: closed });
      return json(res, 200, { closed, running: running().length });
    }
    if (req.method === 'POST' && url.pathname === '/api/stop') {
      const job = jobs.get((await readBody(req)).id);
      if (!job || job.state !== 'running') return json(res, 404, { error: 'Команда уже завершена' });
      if (!job.pid) return json(res, 409, { error: 'Результат команды ещё сохраняется' });
      await stopJob(job);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Нет такого адреса' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => json(res, 500, { error: e.message }));
  });

  return {
    server,
    token,
    jobs,
    tickAuto,
    /** Таймер автозапуска: раз в минуту; первая проверка — через минуту после открытия, окно успеет загрузиться. */
    startAuto: () => { const t = setInterval(tickAuto, 60_000); t.unref(); return t; },
    listen: (p) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(p, '127.0.0.1', () => { port = server.address().port; resolve(port); });
    }),
    close: async () => {
      closing = true;
      clearTimeout(idleTimer);
      clearTimeout(restartTimer);
      const closed = new Promise((resolve) => {
        for (const c of clients) c.end();
        server.close(resolve);
        server.closeAllConnections();
      });
      await Promise.all([closed, intake.stop()]);
    },
  };
}

// ---------- запуск окна ----------

function findEdge() {
  const list = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean).map((b) => path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  return list.find((f) => fs.existsSync(f)) || null;
}

function openWindow(url) {
  const edge = process.env.EDGE && fs.existsSync(process.env.EDGE) ? process.env.EDGE : findEdge();
  if (!edge) return openExternal(url);
  const data = path.join(process.env.LOCALAPPDATA || ROOT, 'DataCorePult', 'edge');
  const child = spawn(edge, [`--app=${url}`, `--user-data-dir=${data}`, '--window-size=1360,900', '--no-first-run'], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function main() {
  const noOpen = process.argv.includes('--no-open');
  const port = Number(process.env.PULT_PORT) || 47811;
  const url = `http://127.0.0.1:${port}/`;
  // --respawned: перезапуск после обновления — окно уже открыто, и закрытие окна, как обычно, гасит пульт
  const pult = createPult({
    onIdle: noOpen && !process.argv.includes('--respawned') ? null : () => process.exit(0),
    onRestart: (port, relaunch) => { if (relaunch) respawn(port); process.exit(0); },
  });
  try {
    await pult.listen(port);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    const r = await fetchJson(`${url}api/ping`);
    if (r.json?.app === 'datacore-pult') {
      // работает старый пульт: попросить уступить порт и занять его новым кодом (если там идёт команда — открыть старый)
      if (r.json.stamp && r.json.stamp !== STAMP) {
        const up = await fetch(`${url}api/upgrade`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stamp: STAMP }) }).catch(() => null);
        if (up?.ok) {
          for (let i = 0; i < 20; i++) { await new Promise((ok) => setTimeout(ok, 250)); try { await pult.listen(port); pult.startAuto(); console.log(`Пульт обновлён: ${url}`); if (!noOpen) openWindow(url); return; } catch { /* порт ещё занят */ } }
        }
      }
      if (!noOpen) openWindow(url); return;
    }
    throw new Error(`Порт ${port} занят другой программой. Задайте PULT_PORT.`);
  }
  console.log(`Пульт: ${url}`);
  pult.startAuto();
  if (!noOpen) openWindow(url);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(2); });
}
