#!/usr/bin/env node
/**
 * «Ведение проекта»: импорт git, TASKS, закрытых документов и набора процесса в data-core.
 *   node scripts/devlog-import.js <local|prod>            - план: что отправил бы, ничего не шлёт
 *   node scripts/devlog-import.js <local|prod> --apply    - отправка (POST /api/devlog/import), затем сверка sha256 документов
 * Идемпотентно: повтор не плодит записи, ручные пометки на сервере не затирает. Запускать на машине разработчика (на VM нет git).
 * Не копирует: stack ошибок, тела коммитов (только заголовок и последняя строка-эстафета), секреты (сервер дополнительно маскирует kppd_… и password=…).
 * Файлы не удаляет: в плане и после сверки только пишет, какие закрытые документы можно удалить (git rm - отдельным коммитом, вручную).
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const plan = require('../../tools/starozhil/project-plan.cjs');
const archiveTaskIds = require('./devlog-task-keys.json');

const ROOT = path.join(__dirname, '../..');
const MAX_BODY = 700_000;

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Коммиты по порядку времени; версия v1.N - как в release.sh (число коммитов, менявших backend/pwa). */
function readCommits() {
  const raw = git('-c', 'core.quotepath=off', 'log', '--reverse', '--name-only', '--format=%x1e%H%x1f%aI%x1f%s%x1f%b%x1f');
  const out = [];
  let n = 0, pending = [];
  for (const rec of raw.split('\x1e').slice(1)) {
    const [hash, date, subject, body, files] = rec.split('\x1f');
    const paths = (files || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const footer = (body || '').split('\n').map((s) => s.trim()).filter(Boolean).pop();
    const c = { hash: hash.slice(0, 12), date, subject: subject.slice(0, 500), paths: paths.slice(0, 50) };
    if (footer && /[🏠🏢]/u.test(footer)) c.footer = footer.slice(0, 300);
    pending.push(c);
    if (paths.some((p) => p.startsWith('backend/pwa'))) {
      n++;
      for (const p of pending) p.releaseVersion = `v${((n) => n < 1000 ? `1.${n}` : `${2 + Math.floor((n - 1000) / 999)}.${((n - 1000) % 999) + 1}`)(n)}`;
      pending = [];
    }
    out.push(c);
  }
  return out;
}

// Исторические ключи уже используются сервером для upsert и ручных пометок.
// Журнал публикует только согласованную выборку; весь план читается локально в Пульте.
function readTasks(root = ROOT, legacyKeys = archiveTaskIds) {
  const tasks = new Map(plan.readPlan(root).map(row => [row.id, row]));
  const byKey = new Map(Object.entries(legacyKeys));
  const byId = new Map([...byKey].filter(([, id]) => id).map(([key, id]) => [id, key]));
  for (const row of tasks.values()) {
    const fields = row.detail.split(' · ').filter(field => /^архив:/iu.test(field.trim()));
    for (const field of fields) {
      const key = field.slice(field.indexOf(':') + 1).trim();
      if (!/^[\w.-]{1,80}$/u.test(key)) throw Error(`Недопустимый ключ архива у ${row.id}`);
      if (byKey.has(key) && byKey.get(key) !== row.id) throw Error(`Ключ архива ${key} уже занят`);
      if (byId.has(row.id) && byId.get(row.id) !== key) throw Error(`У задачи ${row.id} уже есть другой ключ архива`);
      byKey.set(key, row.id);
      byId.set(row.id, key);
    }
  }
  const items = [];
  for (const [key, id] of byKey) {
    if (id === null) continue; // Исторический ключ снят с синхронизации и остаётся занятым.
    const row = tasks.get(id);
    if (!row) throw Error(`В главном плане отсутствует ${id} для ключа архива ${key}`);
    items.push({
      key: 'task:' + key, type: 'task', title: row.detail.replace(/[*`]/gu, '').slice(0, 300),
      status: row.mark === 'x' ? 'done' : 'open', file: plan.planFile,
    });
  }
  return items;
}

const WORKING = /^docs\/(AGENTS|CLAUDE|CANON|PRODUCT|DESIGN|MAP|ARCHITECTURE|data-model|TASKS|QUESTIONS)\.md$|^docs\/roles\/(README|TZ-TEMPLATE|lessons-coordinator|analyst|architect|backend|data-steward|designer|frontend|qa)\.md$|^docs\/roles\/maps\//;

function docKind(rel) {
  if (/audit/i.test(rel)) return 'audit';
  if (/\/tz\//.test(rel)) return 'tz';
  return 'checklist';
}

/** Закрытый = все пункты [x]/[-] (хотя бы один) или в шапке (первые 15 строк) слово «Архив». */
function isClosed(text) {
  // шапка: строка начинается с «Архив» или «Статус: архив»
  if (/^[>*\s]*(статус\s*:\s*)?\**архив/im.test(text.split(/\r?\n/).slice(0, 15).join('\n'))) return true;
  const boxes = [...text.matchAll(/^\s*[-*]\s+\[([ x~-])\]/gm)].map((m) => m[1]);
  return boxes.length > 0 && boxes.every((b) => b === 'x' || b === '-');
}

/** docs/archive/<путь> — закрыт всегда; на сервере хранится под исходным путём docs/<путь>: по нему ищет `dc doc`. */
const ARCHIVE = /^docs\/archive\//;
function readDocs() {
  const files = git('-c', 'core.quotepath=off', 'ls-files', 'docs').split('\n')
    .filter((p) => /\.md$/.test(p) && !WORKING.test(p) && (ARCHIVE.test(p) || /(CHECKLIST|audit|AUDIT|\/tz\/)/.test(p)));
  const docs = [], open = [];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (text.length > 600_000) { console.warn(`  пропуск (больше 600 КБ): ${rel}`); continue; }
    if (!ARCHIVE.test(rel) && !isClosed(text)) { open.push(rel); continue; }
    const orig = rel.replace(ARCHIVE, 'docs/');
    const title = (text.match(/^#\s+(.+)$/m) || [, path.basename(rel)])[1].slice(0, 300);
    docs.push({ path: orig, local: rel, title, kind: /HISTORY/.test(orig) ? 'history' : docKind(orig), text, sha: sha(text) });
  }
  return { docs, open };
}

const KIT = [/^\.claude\/agents\/[\w.-]+\.md$/, /^\.claude\/skills\/[\w.-]+\/SKILL\.md$/, /^docs\/roles\/(README|TZ-TEMPLATE)\.md$/, /^(CLAUDE|AGENTS)\.md$/, /^docs\/(CANON|DESIGN)\.md$/];
function readKit() {
  return git('ls-files').split('\n').filter((p) => KIT.some((re) => re.test(p)))
    .map((p) => ({ path: p, text: fs.readFileSync(path.join(ROOT, p), 'utf8') }))
    .filter((k) => k.text.length <= 200_000);
}

/** Пачки с ограничением по числу и размеру тела. */
function batches(list, maxCount, size) {
  const out = []; let cur = [], bytes = 0;
  for (const x of list) {
    const s = size(x);
    if (cur.length && (cur.length >= maxCount || bytes + s > MAX_BODY)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(x); bytes += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Основной checkout владеет доступом; worktree не читает и не копирует его секреты. */
function mainCheckout(root, run = execFileSync) {
  try {
    const common = run('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
    if (!common) throw new Error();
    const main = path.dirname(path.resolve(root, common));
    if (!fs.statSync(path.join(main, 'deploy/synology/api.sh')).isFile()) throw new Error();
    return main;
  } catch { throw new Error('Не найден штатный api.sh основного checkout (git common-dir)'); }
}

/** Только argv subprocess и закрытый файл тела: JSON не попадает в shell, argv или журнал ошибок. */
function createApiTransport(root, target, { run = execFileSync, tempRoot = os.tmpdir(), wait = () => new Promise(r => setTimeout(r, 700)) } = {}) {
  if (!['local', 'prod'].includes(target)) throw new Error('Транспорт devlog: нужен local или prod');
  const main = mainCheckout(root, run);
  const script = path.join(main, 'deploy/synology/api.sh').replace(/\\/g, '/');
  return async (method, endpoint, body) => {
    if (!['GET', 'POST'].includes(method) || !/^\/api\/devlog\/(?:import$|docs(?:\?|$))/.test(endpoint)) throw new Error('Транспорт devlog: недопустимый запрос');
    await wait();
    let dir, file;
    try {
      const args = [script, target, method, endpoint];
      if (body !== undefined) {
        dir = fs.mkdtempSync(path.join(tempRoot, 'datacore-devlog-'));
        fs.chmodSync(dir, 0o700);
        file = path.join(dir, 'body.json');
        const fd = fs.openSync(file, 'wx', 0o600);
        try { fs.writeFileSync(fd, JSON.stringify(body), 'utf8'); } finally { fs.closeSync(fd); }
        args.push(file.replace(/\\/g, '/'));
      }
      const raw = run('bash', args, { cwd: main, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      const result = JSON.parse(raw);
      if (!result || typeof result !== 'object' || Array.isArray(result) || Number(result.statusCode) >= 400) throw new Error();
      return result;
    } catch { throw new Error('Запрос devlog через штатный api.sh не выполнен; проверьте доступ и ответ API'); }
    finally {
      let failed = false;
      for (const [name, remove] of [[file, fs.unlinkSync], [dir, fs.rmdirSync]]) if (name) {
        try { remove(name); } catch (e) { if (e.code !== 'ENOENT') failed = true; }
      }
      if (failed) throw new Error('Не удалось удалить временное тело запроса devlog');
    }
  };
}

async function main(argv = process.argv.slice(2)) {
  const [env, ...flags] = argv;
  if (!['local', 'prod'].includes(env)) throw new Error('usage: <local|prod> [--apply]');
  const APPLY = flags.includes('--apply');
  const BASE = env === 'prod' ? 'https://kppdf-crm.ru/db' : 'http://localhost:3001';

  const commits = readCommits();
  const items = readTasks();
  const { docs, open } = readDocs();
  const kit = readKit();
  const kitVersion = git('rev-parse', '--short=12', 'HEAD').trim();
  const versions = new Set(commits.map((c) => c.releaseVersion).filter(Boolean));
  console.log(`${APPLY ? 'ОТПРАВКА' : 'ПЛАН, ничего не отправляется'} -> ${BASE}`);
  console.log(`  коммитов: ${commits.length} (версий приложения: ${versions.size}); задач: ${items.length}; ошибки: копия групп clienterrors на сервере`);
  console.log(`  набор процесса: ${kit.length} файлов (снимок ${kitVersion})`);
  console.log(`  документы: закрытых ${docs.length}, рабочих/открытых ${open.length}`);
  for (const d of docs) console.log(`    закрыт: ${d.path} [${d.kind}] ${d.sha.slice(0, 12)}`);
  if (!APPLY) {
    console.log('  Удалять документы нельзя до сверки: после --apply скрипт сверит sha256 с сервером и назовёт файлы, которые можно удалить (git rm - отдельным коммитом).');
    return;
  }
  const api = createApiTransport(ROOT, env);
  const total = {};
  const add = (r) => { for (const [k, v] of Object.entries(r)) total[k] = (total[k] || 0) + (typeof v === 'number' ? v : 0); };
  for (const b of batches(commits, 300, (c) => JSON.stringify(c).length)) add(await api('POST', '/api/devlog/import', { commits: b }));
  for (const b of batches(items, 500, (i) => JSON.stringify(i).length)) add(await api('POST', '/api/devlog/import', { items: b }));
  for (const b of batches(kit, 80, (k) => k.text.length)) add(await api('POST', '/api/devlog/import', { kit: b.map(({ path: p, text }) => ({ path: p, text })), kitVersion }));
  for (const b of batches(docs, 20, (d) => d.text.length)) add(await api('POST', '/api/devlog/import', { docs: b.map(({ sha: _s, local: _l, ...d }) => d) }));
  add(await api('POST', '/api/devlog/import', { syncErrors: true }));
  console.log('  новых записей на сервере:', JSON.stringify(total));
  const ok = [], bad = [];
  for (const d of docs) {
    const r = await api('GET', `/api/devlog/docs?path=${encodeURIComponent(d.path)}`);
    ((r.items || [])[0] && r.items[0].sha256 === d.sha ? ok : bad).push(d.local);
  }
  console.log(`  сверка sha256: совпало ${ok.length}, не совпало ${bad.length}`);
  if (bad.length) console.log('  НЕ удалять:\n    ' + bad.join('\n    '));
  if (ok.length) console.log('  можно удалить (git rm, отдельным коммитом «docs: архив → devlog»):\n    ' + ok.join('\n    '));
}

module.exports = { mainCheckout, createApiTransport, readTasks };
if (require.main === module) main().catch((e) => { console.error('devlog-import:', e.message); process.exitCode = ['local', 'prod'].includes(process.argv[2]) ? 1 : 2; });
