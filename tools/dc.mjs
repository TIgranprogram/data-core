#!/usr/bin/env node
// dc — одна команда вместо россыпи шагов. Без зависимостей, на обоих ПК.
//   node tools/dc.mjs start | errors [часы] | check | data | status | look <hash> | logs [имя] | atlas [блок|слово] [--json] | gate [участок|next]
//                     full (полная проверка одной кнопкой) · audit [last] (большая проверка сайта) · order (порядок интерфейса одной строкой) · stand [up|down|status] (ночной стенд на копии прода) | night [--quick] (ночной прогон в worktree)
// Полный вывод — tools/logs/<дата-время>-<команда>.log, в консоль — короткий итог (до 15 строк).
// Коды выхода: 0 норма · 1 есть находки · 2 сбой инструмента.
// Прод — только чтение через deploy/synology/api.sh. Записи на прод и выкладки здесь нет.
// Отличия ПК — окружением: DC_BASH (путь к bash.exe), DC_PROD_URL.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cmdStand, cmdNight } from './night.mjs';
import { atlasCodeHashes, atlasCodeWarnings, readAtlasCodeReviews, recordAtlasCodeReview } from './atlas-code.mjs';
import { areaCheckSnapshot, areaGatePack, formatAreaGate, hasLocalReport, readAreaGate, recordAreaCheck, summarizeAreaGate, unverifiedReleaseAreas } from './area-gate.mjs';
import { ETALON_GATES } from './etalon-gate.mjs';
import { assertBackendDeps } from './check-backend-deps.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHECK_PULT_TESTS = [
  'pult/test/catalog.test.mjs', 'pult/test/server.test.mjs', 'pult/test/advisor.test.mjs',
  'pult/test/area-status.test.mjs', 'pult/test/project-plan.test.mjs', 'tools/dc.test.mjs',
];
const PASSPORT_DRAWING_TEST = 'backend/pwa/sections/passports/modules.test.mjs';
const LOGS = path.join(ROOT, 'tools', 'logs');
const PROD_URL = process.env.DC_PROD_URL || 'https://kppdf-crm.ru/db';

// ---------- чистые функции (проверяются без сети) ----------

/** Время ISO → «30.10 14:44» (по местному часовому поясу). */
export function fmtTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Ответ /api/client-errors/top → массив записей (или null, если форма не та). */
export function parseErrors(text) {
  try {
    const j = JSON.parse(text);
    return Array.isArray(j.items) ? j.items : null;
  } catch { return null; }
}

/** Строки «топ ошибок»: текст, экран, повторы, время; ИИ (kind=integration) помечаем; SlowScreen — sampleStack. */
export function formatErrors(items, max = 10) {
  const out = [];
  for (const e of items.slice(0, max)) {
    const ai = e.kind === 'integration' || e.section === '#ai-agent' || e.name === 'AiAgent' ? 'ИИ · ' : '';
    out.push(`${e.count}× ${ai}${cut(String(e.message || e.name || '?'), 70)} · ${e.section || '—'} · ${fmtTime(e.lastAt)}`);
    if (e.name === 'SlowScreen' && e.sampleStack) out.push('    ↳ ' + cut(String(e.sampleStack).split('\n')[0], 90));
  }
  return out;
}

/** Ответ /api/fill-audit → топ групп «Требуют заполнения». */
export function parseFill(text, top = 5) {
  try {
    const j = JSON.parse(text);
    if (!Array.isArray(j.groups)) return null;
    const groups = j.groups.map((g) => ({ area: g.area, title: g.title, count: g.count, money: !!g.money }))
      .sort((a, b) => b.count - a.count).slice(0, top);
    return { total: j.total ?? j.groups.reduce((s, g) => s + g.count, 0), groups };
  } catch { return null; }
}

/** `git status --porcelain` → число изменённых и неотслеживаемых. */
export function parseGitStatus(text) {
  let changed = 0, untracked = 0;
  for (const l of text.split(/\r?\n/)) {
    if (!l.trim()) continue;
    if (l.startsWith('??')) untracked++; else changed++;
  }
  return { changed, untracked };
}

/** `git rev-list --left-right --count HEAD...@{u}` → {ahead, behind}. */
export function parseAheadBehind(text) {
  const m = String(text).trim().split(/\s+/).map(Number);
  return m.length === 2 && m.every((n) => !isNaN(n)) ? { ahead: m[0], behind: m[1] } : null;
}

/** Последняя строка таблицы docs/TEST-LOG.md → «дата: суть». */
export function lastTestLog(md) {
  const rows = md.split(/\r?\n/).filter((l) => /^\|\s*\d{4}-\d{2}-\d{2}/.test(l));
  if (!rows.length) return null;
  const c = rows[rows.length - 1].split('|').map((s) => s.trim());
  return `${c[1]}: ${cut(c[3] || c[2] || '', 110)}`;
}

/** Итог jest: строки «Tests:» и «Test Suites:». */
export function parseJest(text) {
  const t = (text.match(/^Tests:\s*(.+)$/m) || [])[1];
  const s = (text.match(/^Test Suites:\s*(.+)$/m) || [])[1];
  return { tests: t || null, suites: s || null };
}

// ---------- запуск внешних команд ----------

/** Git Bash: DC_BASH → рядом с git → типовые места. Не берём bash из System32 (это WSL). */
export function findBash() {
  if (process.env.DC_BASH && fs.existsSync(process.env.DC_BASH)) return process.env.DC_BASH;
  if (process.platform !== 'win32') return 'bash';
  const cands = [];
  const w = spawnSync('where', ['git'], { windowsHide: true, encoding: 'utf8' });
  for (const g of (w.stdout || '').split(/\r?\n/).filter(Boolean)) {
    const base = path.dirname(path.dirname(g)); // ...\Git\cmd\git.exe → ...\Git
    cands.push(path.join(base, 'bin', 'bash.exe'), path.join(base, 'usr', 'bin', 'bash.exe'));
  }
  for (const pf of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), 'C:\\Program Files', 'D:\\Program Files']) {
    if (pf) cands.push(path.join(pf, 'Git', 'bin', 'bash.exe'));
  }
  return cands.find((c) => fs.existsSync(c)) || null;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { windowsHide: true, cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? (r.error ? -1 : 1), out: (r.stdout || '') + (r.stderr ? '\n' + r.stderr : ''), stdout: r.stdout || '', err: r.error };
}

/** GET на прод только чтением, через api.sh (токен кэшируется там на 10 минут; вход — 20 в час). */
function prodGet(p) {
  const bash = findBash();
  if (!bash) return { ok: false, text: 'не найден Git Bash (задайте DC_BASH)' };
  const r = run(bash, ['deploy/synology/api.sh', 'prod', 'GET', p], { timeout: 90000 });
  return { ok: r.code === 0, text: r.stdout || r.out };
}

// ---------- журнал и итог ----------

const full = [];
const log = (s = '') => full.push(String(s));
const lines = [];
const say = (s = '') => lines.push(String(s));

function finish(cmd, code) {
  fs.mkdirSync(LOGS, { recursive: true });
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const file = path.join(LOGS, `${stamp}-${cmd}.log`);
  fs.writeFileSync(file, full.join('\n') + '\n');
  console.log(lines.slice(0, 14).join('\n'));
  console.log('Полный лог: ' + path.relative(ROOT, file).replace(/\\/g, '/'));
  process.exit(code);
}

// ---------- команды ----------

function cmdErrors(hours = 24) {
  const r = prodGet(`/api/client-errors/top?hours=${hours}`);
  log(r.text);
  const items = r.ok ? parseErrors(r.text) : null;
  if (!items) { say('Сбой: не получил ошибки с сайта — ' + cut(r.text.trim(), 160)); return { code: 2, count: 0 }; }
  const total = items.reduce((s, e) => s + e.count, 0);
  say(`Ошибки сайта за ${hours} ч: ${items.length} видов, ${total} раз`);
  for (const l of formatErrors(items)) say(l);
  return { code: items.length ? 1 : 0, count: items.length };
}

function cmdData() {
  const r = prodGet('/api/fill-audit');
  log(r.text);
  const f = r.ok ? parseFill(r.text) : null;
  if (!f) { say('Сбой: не получил fill-audit — ' + cut(r.text.trim(), 160)); return 2; }
  say(`Требуют заполнения: ${f.total} записей`);
  for (const g of f.groups) say(`${String(g.count).padStart(4)}  ${g.area} · ${g.title}${g.money ? ' (деньги)' : ''}`);
  return f.total ? 1 : 0;
}

function step(label, cmd, args, opts) {
  const t = Date.now();
  const r = run(cmd, args, { timeout: 15 * 60 * 1000, ...opts });
  log(`\n=== ${label}: ${cmd} ${args.join(' ')} → код ${r.code}, ${((Date.now() - t) / 1000).toFixed(1)} с ===\n${r.out}`);
  return r;
}

// ---------- «Карта сайта» (C097): сводка блока для ИИ и проверка карты ----------
const atlasMod = () => import(pathToFileURL(path.join(ROOT, 'backend/pwa/sections/atlas-brief.js')).href);

const atlasNodes = () => import(pathToFileURL(path.join(ROOT, 'backend/pwa/sections/atlas-data.js')).href);
const activeAtlasNodes = nodes => nodes.filter(node => !node.plan && node.code?.length);

/** Проверка карты: структура (atlas-brief) + файлы кода, документы, адреса разделов и сверка кода каждого блока. */
export async function atlasCheck() {
  const m = await atlasMod();
  const { NODES } = await atlasNodes();
  const errors = m.atlasProblems(), warns = [];
  const mainJs = fs.readFileSync(path.join(ROOT, 'backend/pwa/main.js'), 'utf8');
  // Шаблоны экранов (C118, docs/DESIGN.md §3.1): tpl обязателен, legacy не растёт.
  const TPLS = ['list', 'board', 'card', 'queue', 'funnel', 'summary', 'dict'], STATUSES = ['ok', 'legacy', 'plan'];
  let legacy = 0;
  for (const n of NODES) {
    if (!TPLS.includes(n.tpl)) errors.push(`${n.id}: нет шаблона экрана tpl (${TPLS.join('|')}), DESIGN §3.1`);
    if (!STATUSES.includes(n.tplStatus)) errors.push(`${n.id}: нет tplStatus (${STATUSES.join('|')})`);
    if (n.tplStatus === 'legacy') legacy++;
  }
  try {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/tpl-baseline.json'), 'utf8')).legacy;
    if (legacy > base) errors.push(`шаблоны: legacy ${legacy} > базовой линии ${base} (tools/tpl-baseline.json) — новый экран делай по DESIGN §3.1`);
    else if (legacy < base) warns.push(`шаблоны: legacy ${legacy} < базовой линии ${base} — снизить число в tools/tpl-baseline.json`);
  } catch { errors.push('нет tools/tpl-baseline.json'); }
  for (const n of NODES) {
    for (const c of n.code || []) if (!fs.existsSync(path.join(ROOT, c))) errors.push(`${n.id}: нет файла кода ${c}`);
    for (const d of n.docs || []) { const p = m.docRef(d).path; if (!fs.existsSync(path.join(ROOT, p))) warns.push(`${n.id}: документа ${p} нет в репо (архив — dc doc)`); }
    const key = (m.atlasJson(n.id).route || '').replace(/^#/, '').split('?')[0];
    if (key && !mainJs.includes(`['${key}',`) && !new RegExp(String.raw`(^|\n)\s*'?` + key + String.raw`'?\s*:\s*\[`).test(mainJs)) errors.push(`${n.id}: адрес #${key} не найден в main.js`);
  }
  try {
    warns.push(...atlasCodeWarnings(atlasCodeHashes(ROOT, activeAtlasNodes(NODES)), readAtlasCodeReviews(ROOT)));
  } catch (error) {
    errors.push(`проверка сверки карты: ${error.message}`);
  }
  return { errors, warns };
}

async function cmdAtlas(argv) {
  const m = await atlasMod();
  const json = argv.includes('--json');
  const q = argv.filter((a) => !a.startsWith('--')).join(' ');
  const NL = '\n';
  if (argv.includes('--check')) {
    const r = await atlasCheck();
    console.log(r.errors.length ? 'Карта: ошибки' + NL + r.errors.map((e) => '- ' + e).join(NL) : 'Карта: структура в порядке');
    if (r.warns.length) console.log('Сверить:' + NL + r.warns.map((e) => '- ' + e).join(NL));
    process.exit(r.errors.length ? 1 : 0);
  }
  if (argv.includes('--review')) {
    const { NODES } = await atlasNodes();
    const node = activeAtlasNodes(NODES).find(n => n.id === q);
    if (!node) { console.error('Укажите точный id действующего блока: dc atlas <id> --review'); process.exit(1); }
    const missing = node.code.find(file => !fs.existsSync(path.join(ROOT, file)));
    if (missing) { console.error(`${node.id}: нет файла кода ${missing}`); process.exit(1); }
    recordAtlasCodeReview(ROOT, node);
    console.log(`${node.id}: сверка кода блока отмечена`);
    process.exit(0);
  }
  if (!q) { console.log(m.atlasList() + NL + 'Сводка блока: dc atlas <блок|слово> [--json]'); process.exit(0); }
  const found = m.findNodes(q);
  if (!found.length) { console.log(`На карте нет блока «${q}». Блоки:` + NL + m.atlasList()); process.exit(1); }
  if (found.length > 1 && !found.some((n) => n.id === q)) { console.log(`Подходят: ${found.map((n) => n.id).join(', ')} — уточните.`); if (!json) console.log(NL + m.atlasBrief(found[0].id)); process.exit(0); }
  console.log(json ? JSON.stringify(m.atlasJson(found[0].id), null, 2) : m.atlasBrief(found[0].id));
  process.exit(0);
}

function checkAndRecordArea(area) {
  const before = areaCheckSnapshot(ROOT);
  if (before.paths.length) {
    console.error('Для записи результата нужна сохранённая версия кода, инструментов и Пульта.');
    return 1;
  }
  const result = run(process.execPath, ['tools/dc.mjs', 'check'], {
    timeout: 900000, env: { ...process.env, DC_INSTRUCTIONS_READONLY: '1' },
  });
  console.log(result.out.trim());
  if (![0, 1].includes(result.code)) return 2;
  const after = areaCheckSnapshot(ROOT);
  if (after.commit !== before.commit || after.paths.length) {
    console.error('Версия дерева изменилась во время проверки. Запись результата отменена.');
    return 1;
  }
  const report = result.stdout.match(/^Полный лог: (tools\/logs\/[0-9-]+-check\.log)$/mu)?.[1];
  if (!report || !fs.existsSync(path.join(ROOT, report))) {
    console.error('Журнал прогона не найден.');
    return 2;
  }
  recordAreaCheck(ROOT, area, {
    commit: before.commit, date: new Date().toISOString(), result: result.code === 0 ? 'passed' : 'findings', report,
  });
  console.log(`Результат dc check записан для участка ${area.id}.`);
  return result.code;
}

/** Источники записанных результатов, кроме собственного dc check. */
export const GATE_SOURCES = ['screen-walk', 'ai-tester', 'design-checks', 'starozhil', 'audit'];

/** Разбор аргументов dc gate: участок, --json, --record [источник] --report <файл> --result passed|findings, --since <база>. */
export function parseGateArgs(args) {
  const out = { release: null, id: '', json: false, record: null, report: null, result: null };
  if (args[0] === '--since') {
    if (args.length !== 2 || !args[1] || args[1].startsWith('-')) return { error: 'для --since нужна одна база' };
    return { ...out, release: args[1] };
  }
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') out.json = true;
    else if (a === '--record') {
      const next = args[i + 1];
      if (next && !next.startsWith('--')) { out.record = next; i += 1; } else out.record = 'dc-check';
    } else if (a.startsWith('--record=')) out.record = a.slice('--record='.length);
    else if (a === '--report' || a === '--result') {
      const next = args[i + 1];
      if (!next || next.startsWith('--')) return { error: `для ${a} нужно значение` };
      out[a.slice(2)] = next; i += 1;
    } else if (!a.startsWith('-') && !out.id) out.id = a;
    else return { error: 'лишний аргумент ' + a };
  }
  return out;
}

function recordExternalArea(area, { record: source, report, result }) {
  if (!GATE_SOURCES.includes(source)) {
    console.error(`Неизвестный источник «${source}». Допустимо: ${GATE_SOURCES.join(', ')}.`);
    return 2;
  }
  if (!report || !result) {
    console.error('Для чужого источника нужны --report <файл> и --result passed|findings.');
    return 2;
  }
  if (!['passed', 'findings'].includes(result)) { console.error('--result: passed или findings.'); return 2; }
  if (!hasLocalReport(ROOT, report)) { console.error('Нужен доступный файл отчёта в папке проекта: ' + report); return 2; }
  const snap = areaCheckSnapshot(ROOT);
  if (snap.paths.length) { console.error('Для записи результата нужна сохранённая версия кода, инструментов и Пульта.'); return 1; }
  const relativeReport = path.relative(ROOT, path.resolve(ROOT, report)).replaceAll('\\', '/');
  recordAreaCheck(ROOT, area, { commit: snap.commit, date: new Date().toISOString(), result, report: relativeReport }, source);
  console.log(`Результат «${source}» записан для участка ${area.id}.`);
  return 0;
}

async function cmdGate(args) {
  const parsed = parseGateArgs(args);
  if (parsed.error) {
    console.error('Использование — dc gate [участок|next], dc gate <участок> --json, dc gate <участок> --record [источник] --report <файл> --result passed|findings');
    return 2;
  }
  try {
    const { NODES, LINKS } = await atlasNodes();
    if (parsed.release) {
      const areas = unverifiedReleaseAreas(ROOT, NODES, parsed.release);
      if (areas.length) console.log('В реестре нет актуальной проверки участков: ' + areas.join(', '));
      return 0;
    }
    const areas = readAreaGate(ROOT, NODES);
    const area = areas.find(item => item.id === parsed.id);
    if (area && parsed.json) { console.log(JSON.stringify(areaGatePack(area, NODES, LINKS, ETALON_GATES[area.id]))); return 0; }
    if (area && parsed.record === 'dc-check') return checkAndRecordArea(area);
    if (area && parsed.record) return recordExternalArea(area, parsed);
    const result = formatAreaGate(areas, parsed.id, { json: parsed.json });
    console.log(result.lines.join('\n'));
    return result.code;
  } catch (error) {
    console.error('Сбой журнала сверки — ' + error.message);
    return 2;
  }
}

export function listLocalAppTests(root = ROOT) {
  const drawing = path.resolve(root, PASSPORT_DRAWING_TEST);
  const tests = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (file !== drawing && entry.name.endsWith('.test.mjs')) tests.push(path.relative(root, file));
    }
  };
  walk(path.resolve(root, 'backend/pwa'));
  walk(path.resolve(root, 'backend/admin'));
  return tests.sort();
}

export function prepareCheckMirrors(root = ROOT, env = process.env) {
  const mode = env.CI || env.GITHUB_ACTIONS || env.DC_INSTRUCTIONS_READONLY ? '--check-instructions' : '--sync-instructions';
  const mirrors = step('профили и навыки', process.execPath, ['tools/project-guard.mjs', mode], { cwd: root, env });
  say(mirrors.out.trim() || 'профили и навыки: ОШИБКА запуска — tools/logs');
  return mirrors.code === 0;
}

async function cmdCheck() {
  assertBackendDeps(ROOT);
  if (!prepareCheckMirrors()) return 1;
  const be = path.join(ROOT, 'backend');
  let bad = 0;
  const tsc = step('tsc', process.execPath, [path.join(be, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], { cwd: be });
  const errs = (tsc.out.match(/error TS\d+/g) || []).length;
  say(tsc.code === 0 ? 'tsc: 0 ошибок' : `tsc: ошибок ${errs || '?'} (первая: ${cut((tsc.out.split('\n').find((l) => /error TS/.test(l)) || '').trim(), 100)})`);
  if (tsc.code) bad++;
  const jest = step('jest', process.execPath, [path.join(be, 'node_modules', 'jest', 'bin', 'jest.js'), '--silent'], { cwd: be });
  const j = parseJest(jest.out);
  say(jest.code === 0 ? `юнит: ${j.tests || 'зелёный'}` : `юнит УПАЛ: ${j.tests || '?'}`);
  if (jest.code) { bad++; for (const l of jest.out.split('\n').filter((x) => /●|FAIL/.test(x)).slice(0, 4)) say('  ' + cut(l.trim(), 110)); }
  const imp = step('импорты приложения', process.execPath, ['backend/scripts/pwa-import-check.mjs']);
  say(imp.code === 0 ? 'импорты pwa/admin: ок — ' + cut(imp.out.trim().split('\n').pop(), 80) : 'импорты pwa/admin: ОШИБКА — ' + cut(imp.out.trim().split('\n')[0], 110));
  if (imp.code) bad++;
  // У теста рисунка отдельный результат PASS/SKIP ниже.
  const appTests = listLocalAppTests();
  const pt = step('тесты приложения', process.execPath, ['--experimental-vm-modules', '--test', '--test-concurrency=2', ...appTests]);
  const ptFail = (pt.out.match(/ℹ fail (\d+)/) || [])[1];
  say(pt.code === 0 ? `тесты приложения и админки: ок (${appTests.length} файлов)` : `тесты приложения и админки: УПАЛИ ${ptFail || '?'} — tools/logs`);
  if (pt.code) bad++;
  const modules = step('загрузка рисунка модуля', process.execPath, ['--test', PASSPORT_DRAWING_TEST]);
  say(modules.code ? 'рисунок модуля: FAIL (tools/logs)' : /(?:# skip|skipped)\s+0\b/.test(modules.out) ? 'рисунок модуля: PASS' : 'рисунок модуля: SKIP (tools/logs)');
  if (modules.code) bad++;
  const dsg = step('дизайн', process.execPath, ['backend/scripts/design-lint.mjs']);
  say(dsg.code === 0 ? 'дизайн (design-lint): ок' : 'дизайн (design-lint): ОШИБКИ — ' + cut(dsg.out.trim().split('\n').slice(-3)[0] || '', 110) + ' (tools/logs)');
  if (dsg.code) bad++;
  // C049/C256: пары и циклы длины ≥3. Код скрипта ≠ 0, если появилась новая находка.
  const cyc = step('циклы модулей', process.execPath, ['backend/scripts/audit-cycles.js']);
  const pairs = Number((cyc.out.match(/Взаимных пар модулей:\s*(\d+)/) || [])[1] ?? NaN);
  const fresh = Number((cyc.out.match(/Новых длинных циклов:\s*(\d+)/) || [])[1] ?? NaN);
  const stale = Number((cyc.out.match(/лишних строк:\s*(\d+)/) || [])[1] ?? NaN);
  const known = Number((cyc.out.match(/Длинных циклов:\s*(\d+)/) || [])[1] ?? NaN);
  const ok = cyc.code === 0 && pairs === 0 && fresh === 0;
  const detail = [pairs, fresh].some((n) => Number.isNaN(n))
    ? 'сбой проверки'
    : `пар ${pairs}, новых длинных ${fresh}` + (stale > 0 ? `, список шире на ${stale}` : '');
  say(ok ? (known === 0 ? 'циклы модулей: нет' : `циклы модулей: новых нет, длинных в дереве ${known}`) : 'циклы модулей: ' + detail);
  if (!ok) bad++;
  // C255: публичный вход трёх доменов и платформа. Полное «только index» скрипт не включает.
  const bounds = step('границы доменов', process.execPath, ['backend/scripts/audit-domain-boundaries.js']);
  const boundsLine = bounds.out.trim().split('\n').pop() || '';
  say(bounds.code === 0 ? cut(boundsLine, 140) : 'границы доменов: ОШИБКА — ' + cut(boundsLine, 110));
  if (bounds.code) bad++;
  const atl = await atlasCheck();
  log('\n=== карта сайта ===\n' + ([...atl.errors, ...atl.warns].join('\n') || 'ок'));
  say(atl.errors.length ? `карта сайта: ОШИБКИ ${atl.errors.length} — ${cut(atl.errors[0], 90)} (dc atlas --check)` : `карта сайта: ок${atl.warns.length ? `, сверить ${atl.warns.length} (dc atlas --check)` : ''}`);
  if (atl.errors.length) bad++;
  // C128 волна 1: каждый файл backend/|tools/ → участок (atlas.code или правило папки)
  const areas = step('участки', process.execPath, ['tools/areas.mjs', '--check']);
  say(areas.code === 0 ? cut(areas.out.trim().split('\n')[0] || 'участки: ок', 110) : 'участки: БЕЗ УЧАСТКА — ' + cut(areas.out.trim().split('\n')[0] || '', 90) + ' (node tools/areas.mjs --check)');
  if (areas.code) bad++;
  const etalons = step('входы эталонов', process.execPath, ['--test', 'tools/etalon-gate.test.mjs']);
  say(etalons.code === 0 ? 'входы эталонов: паспорта, заказ, склад — ок' : 'входы эталонов: ОШИБКА — tools/logs');
  if (etalons.code) bad++;
  // Старожил: карточка без источника — ошибка; источник изменился — сверить (наряд пересоберёт)
  const sz = step('карточки', process.execPath, ['tools/starozhil/cards.mjs', '--check']);
  say('карточки Старожила: ' + cut(sz.out.trim().split('\n')[0].replace(/^карточки:\s*/, ''), 110) + (sz.code ? ' — ОШИБКИ (node tools/starozhil/cards.mjs --check)' : ''));
  if (sz.code) bad++;
  const pult = step('пульт и план', process.execPath, ['--test', ...CHECK_PULT_TESTS]);
  say(pult.code === 0 ? 'пульт: каталог, справка и план сверены' : 'пульт: ОТСТАЛ — ' + cut((pult.out.split('\n').find((l) => /Скрипт без кнопки|Команда dc без кнопки|gen-docs|✖ /.test(l)) || '').trim(), 110));
  if (pult.code) bad++;
  if (tsc.err || jest.err) { say('Сбой запуска локальных зависимостей: ' + (tsc.err || jest.err).message); return 2; }
  say(bad ? `Итог: проверки не прошли (${bad})` : 'Итог: tsc, юнит, импорты и пульт зелёные (как шаги 4–5 ворот preflight)');
  return bad ? 1 : 0;
}

export function cmdStatus({ prodGetFn = prodGet, runFn = run, sayFn = say, logFn = log, testLogFn = () => lastTestLog(fs.readFileSync(path.join(ROOT, 'docs', 'TEST-LOG.md'), 'utf8')), nightFn = nightLine } = {}) {
  let bad = 0;
  const h = prodGetFn('/api/health');
  logFn(h.text);
  let hj = null;
  try { hj = JSON.parse(h.text); } catch { /* не json */ }
  if (hj?.status === 'ok') sayFn(`Прод: health ok · копия ${hj.info?.backup?.ageHours ?? '?'} ч назад`);
  else { sayFn('Прод: health НЕ ок — ' + cut(h.text.trim(), 120)); bad++; }
  const v = runFn('curl', ['-s', '-m', '20', PROD_URL + '/app/version.json']);
  logFn(v.stdout);
  let vj = null;
  try { vj = JSON.parse(v.stdout); } catch { /* не json */ }
  sayFn(vj ? `Версия сервера: ${vj.v} (сборка ${vj.n}, ${fmtTime(vj.date)})` : 'Версия сервера: не получена');
  if (!vj) bad++;
  const head = runFn('git', ['rev-parse', '--short', 'HEAD']).stdout.trim();
  if (vj && head && vj.v !== head) sayFn(`HEAD локально ${head} — на сайте другой коммит`);
  try { sayFn('Последний полный прогон: ' + (testLogFn() || 'нет записей')); } catch { sayFn('TEST-LOG не прочитан'); }
  sayFn('Ночной прогон: ' + nightFn());
  return bad ? 1 : 0;
}

/** Состояние ночного прогона: идёт (есть lock.json) или итог последнего summary.json. */
function nightLine() {
  const dir = path.join(ROOT, 'tools', '.night');
  if (fs.existsSync(path.join(dir, 'lock.json'))) return 'идёт сейчас';
  try {
    const runs = fs.readdirSync(path.join(dir, 'runs')).sort();
    for (const r of runs.reverse()) {
      const f = path.join(dir, 'runs', r, 'summary.json');
      if (!fs.existsSync(f)) continue;
      const steps = JSON.parse(fs.readFileSync(f, 'utf8')).steps || [];
      const red = steps.filter((s) => s.code !== 0).length;
      return `последний ${r}: зелёных ${steps.length - red}, красных ${red}`;
    }
  } catch { /* прогонов ещё нет */ }
  return 'ещё не запускался';
}

/** Возраст копий: дом и Sportin — из открытого /api/health (backup), ПК — свежий файл в D:\datacore-backups. Старше 30 ч — находка. */
export const BACKUP_SOURCES = [['дом', 'https://kppdf-crm.ru/db/api/health'], ['Sportin', 'http://192.144.29.184:8080/api/health']];
export function backupWord(body) {
  try {
    const j = JSON.parse(body); const b = (j.details || j.info || {}).backup || (j.error || {}).backup;
    if (!b) return { bad: true, text: 'нет данных' };
    if (b.ageHours != null) return { bad: b.status !== 'up', text: `${b.ageHours} ч` + (b.status !== 'up' ? ' — СТАРАЯ' : '') };
    return { bad: b.status !== 'up', text: b.message || b.note || b.status };
  } catch { return { bad: true, text: 'не отвечает' }; }
}
/** Отчёты ИИ-тестировщика без отметки «разобрано» (REVIEWED) — координатор разбирает их первыми. Идущий сегодня запуск не считается. */
export function testerReports(dir = path.join(LOGS, 'ai-tester')) {
  if (!fs.existsSync(dir)) return [];
  let running = null; try { const r = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')); if (Date.now() - r.beat < 4 * 60000) running = r.day; } catch { /* не идёт */ }
  return fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d !== running)
    .filter((d) => fs.existsSync(path.join(dir, d, 'REPORT.md')) && !fs.existsSync(path.join(dir, d, 'REVIEWED')))
    .sort().map((d) => {
      const t = fs.readFileSync(path.join(dir, d, 'REPORT.md'), 'utf8');
      const m = t.match(/Ошибок сайта: (\d+), замечаний ИИ: (\d+)/);
      return { day: d, errors: m ? +m[1] : null, notes: m ? +m[2] : null, file: `tools/logs/ai-tester/${d}/REPORT.md` };
    });
}
function testerLine() {
  const list = testerReports();
  if (!list.length) { say('ИИ-тестировщик: неразобранных отчётов нет'); return false; }
  say(`ИИ-тестировщик: не разобрано отчётов ${list.length} — разобрать (ошибки сайта → чинить), затем node tools/ai-tester/run.mjs --reviewed <дата>`);
  for (const r of list.slice(-5)) say(`  ${r.day}: ошибок сайта ${r.errors ?? '?'}, замечаний ИИ ${r.notes ?? '?'} → ${r.file}`);
  return true;
}

function backupsLine() {
  let bad = false; const parts = [];
  for (const [name, url] of BACKUP_SOURCES) {
    const r = run('curl', ['-s', '-m', '15', url], { timeout: 20000 });
    const w = backupWord(r.stdout); bad ||= w.bad; parts.push(`${name} ${w.text}`);
    log(`${name} ${url}: ${r.stdout.slice(0, 400)}`);
  }
  const dir = process.env.DC_BACKUPS || 'D:/datacore-backups';
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.tgz')).map((f) => fs.statSync(path.join(dir, f)).mtimeMs) : [];
  const pcH = files.length ? Math.round((Date.now() - Math.max(...files)) / 36e5) : null;
  parts.push(`ПК ${pcH == null ? 'нет' : pcH + ' ч'}`);
  say('Копии: ' + parts.join(' · ') + (bad ? '  ← проверить бэкап' : ''));
  return bad;
}

async function cmdStart() {
  let code = 0;
  const hp = run('git', ['config', 'core.hooksPath']).stdout.trim();
  if (hp !== '.githooks') { run('git', ['config', 'core.hooksPath', '.githooks']); say('Хук меток коммита: включён (core.hooksPath=.githooks)'); }
  else say('Хук меток коммита: на месте');
  const br = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const fe = run('git', ['fetch', '--quiet'], { timeout: 60000 });
  log('fetch код ' + fe.code + ' ' + fe.out);
  const ab = parseAheadBehind(run('git', ['rev-list', '--left-right', '--count', 'HEAD...@{u}']).stdout);
  const st = parseGitStatus(run('git', ['status', '--porcelain']).stdout);
  log(run('git', ['status', '--short']).stdout);
  say(`Ветка ${br}: ` + (ab ? `впереди ${ab.ahead}, позади ${ab.behind}` : 'сравнить с origin не удалось') + (fe.code ? ' (fetch не удался)' : ''));
  say(st.changed || st.untracked ? `Незакоммиченное: изменено ${st.changed}, новых ${st.untracked}` : 'Незакоммиченного нет');
  if (st.changed) code = 1;
  if (ab?.behind) { code = 1; say('Отстаёт от origin: нужен git pull (чужие правки — сначала спросить)'); }
  try {
    const { NODES } = await atlasNodes();
    say(summarizeAreaGate(readAreaGate(ROOT, NODES)));
  } catch (error) {
    log('Сводка карты участков — ' + error.message);
    say('Сводка карты участков недоступна. Подробности в журнале.');
  }
  if (backupsLine()) code = Math.max(code, 1);
  if (testerLine()) code = Math.max(code, 1);
  const e = cmdErrors(24);
  if (e.code === 2) code = 2; else if (e.count) code = Math.max(code, 1);
  return code;
}

// ---------- архив на сервере (devlog): законченные ТЗ, аудиты, старый журнал и задачи ----------

/** dc find <слово>: где встречается — рабочие доки (git grep) и архив на сервере (поиск по тексту). */
function cmdFind(words) {
  const q = words.join(' ').trim();
  if (!q) { say('Укажите слово: dc find <слово>'); return 2; }
  const loc = run('git', ['-c', 'core.quotepath=off', 'grep', '-n', '-i', '-F', q, '--', 'docs', 'AGENTS.md', 'CLAUDE.md', ':!docs/archive', ':!docs/openapi.json']);
  const hits = loc.stdout.split('\n').filter(Boolean);
  log(loc.stdout);
  say(`В рабочих доках: ${hits.length}`);
  for (const h of hits.slice(0, 5)) say('  ' + cut(h, 150));
  const r = prodGet(`/api/devlog/docs?limit=10&search=${encodeURIComponent(q)}`);
  log(r.text);
  let items = null;
  try { items = JSON.parse(r.text).items; } catch { /* ниже — сбой */ }
  if (!r.ok || !items) { say('Архив на сервере: сбой — ' + cut(r.text.trim(), 120)); return 2; }
  say(`В архиве на сервере: ${items.length}${items.length === 10 ? '+' : ''}`);
  for (const d of items.slice(0, 7)) say(`  ${d.path} — ${cut(d.title, 70)}`);
  if (items.length) say('Текст: dc doc <путь>');
  return hits.length || items.length ? 0 : 1;
}

/** dc doc <путь> [слово]: файл из репо, а нет — из архива на сервере. Со словом — только строки рядом с ним. */
function cmdDoc(p, word) {
  if (!p) { say('Укажите путь: dc doc docs/roles/tz/SK-5a.md [слово]'); return 2; }
  let text = '';
  if (fs.existsSync(path.join(ROOT, p))) text = fs.readFileSync(path.join(ROOT, p), 'utf8');
  else {
    const list = prodGet(`/api/devlog/docs?path=${encodeURIComponent(p)}`);
    let id;
    try { id = JSON.parse(list.text).items[0]?.id; } catch { /* нет */ }
    if (!id) { say(`Нет ни в репо, ни в архиве: ${p}. Поиск: dc find <слово>`); return 1; }
    const one = prodGet(`/api/devlog/docs/${id}`);
    try { text = JSON.parse(one.text).text || ''; } catch { say('Сбой чтения архива — ' + cut(one.text, 120)); return 2; }
  }
  const all = text.split(/\r?\n/);
  const pick = word ? all.flatMap((l, i) => (l.toLowerCase().includes(word.toLowerCase()) ? [i] : []))
    .flatMap((i) => all.slice(Math.max(0, i - 2), i + 3).concat('…')) : all;
  // итог dc обрезается до 14 строк: документ печатаем целиком сразу, в лог — тоже
  log(pick.join('\n'));
  console.log(pick.join('\n'));
  return 0;
}

/** Счёт «порядка»: экран = файл/папка в backend/pwa/sections; «на эталонах» = нет его файлов среди нарушений design-lint. */
export function orderStats(lint, screens) {
  const dirty = new Set();
  for (const f of Object.keys(lint.byFile || {})) {
    const m = f.match(/^backend\/pwa\/sections\/([^/]+)/);
    if (m) dirty.add(m[1].replace(/\.js$/, ''));
  }
  const names = screens.map((x) => x.replace(/\.js$/, ''));
  const clean = names.filter((n) => !dirty.has(n)).length;
  const pct = names.length ? Math.floor((clean / names.length) * 100) : 0;
  return { pct, clean, screens: names.length, violations: lint.total };
}

/** dc order — одна строка «Порядок NN %…» + tools/logs/ORDER-PROGRESS.json. */
function cmdOrder() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'backend', 'scripts', 'design-lint.mjs'), '--json'], { windowsHide: true, cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let lint; try { lint = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { say('Сбой: design-lint не дал итог'); return 2; }
  const dir = path.join(ROOT, 'backend', 'pwa', 'sections');
  const screens = fs.readdirSync(dir).filter((n) => !/\.test\.mjs$/.test(n) && (n.endsWith('.js') || fs.statSync(path.join(dir, n)).isDirectory()));
  const st = orderStats(lint, screens);
  const rec = { date: new Date().toISOString(), percent: st.pct, screensOnKit: st.clean, screens: st.screens, violations: st.violations, was: 4730 };
  fs.mkdirSync(LOGS, { recursive: true });
  fs.writeFileSync(path.join(LOGS, 'ORDER-PROGRESS.json'), JSON.stringify(rec, null, 1) + '\n');
  say(`Порядок ${st.pct} % (экранов на эталонах ${st.clean} из ${st.screens}) · нарушений ${st.violations} (было 4730)`);
  return 0;
}

/** dc audit — большая проверка сайта (10–30 мин); dc audit last — сводка последней. */
function cmdAudit(sub) {
  const dir = path.join(LOGS, 'audit');
  if (sub === 'last') {
    const days = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'summary.json'))).sort() : [];
    if (!days.length) { say('Проверок ещё не было: dc audit'); return 2; }
    const s = JSON.parse(fs.readFileSync(path.join(dir, days[days.length - 1], 'summary.json'), 'utf8'));
    const parts = Object.entries(s.byRule || {}).filter(([, n]) => n).map(([k, n]) => `${k}:${n}`).join(' ');
    say(`Проверка ${s.date}: экранов ${s.screens}, панелей ${s.panels}, находок ${s.total}`);
    say(parts ? 'По правилам: ' + parts : 'Находок нет');
    for (const c of (s.code || []).slice(0, 5)) say('  ' + c);
    say(`Отчёт: tools/logs/audit/${s.date}/REPORT.md`);
    return s.total ? 1 : 0;
  }
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'site-audit.mjs')], { windowsHide: true, cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  log(r.stdout || ''); log(r.stderr || '');
  for (const l of (r.stdout || '').trim().split(/\r?\n/).slice(-12)) say(l);
  return r.status ?? 2;
}

/** dc full — unit инструментов и полный изолированный night прогон; итог в tools/.night/runs/<run>/summary.json. */
async function cmdFull() {
  // Night сам проверяет safety unit до создания ресурсов; E2E не использует окружение пользователя.
  return cmdNight({ quick: false }, { log, say });
}

function cmdLogs(name) {
  const files = fs.existsSync(LOGS) ? fs.readdirSync(LOGS).filter((f) => f.endsWith('.log') && (!name || f.includes(name))).sort() : [];
  if (!files.length) { console.log('Логов нет' + (name ? ` по имени «${name}»` : '')); process.exit(1); }
  const f = path.join(LOGS, files[files.length - 1]);
  console.log('# ' + path.relative(ROOT, f).replace(/\\/g, '/'));
  console.log(fs.readFileSync(f, 'utf8'));
  process.exit(0);
}

async function main(argv) {
  const [cmd, arg] = argv;
  try {
    if (cmd === 'logs') return cmdLogs(arg);
    if (cmd === 'atlas') return await cmdAtlas(argv.slice(1));
    if (cmd === 'gate') {
      process.exitCode = await cmdGate(argv.slice(1));
      return;
    }
    const table = {
      look: async () => (await import('./look.mjs')).cmdLook(argv.slice(1), { say, log }),
      start: () => cmdStart(),
      errors: () => cmdErrors(Number(arg) > 0 ? Number(arg) : 24).code,
      check: () => cmdCheck(),
      data: () => cmdData(),
      status: () => cmdStatus(),
      stand: () => cmdStand(arg, { log, say }),
      audit: () => cmdAudit(arg),
      order: () => cmdOrder(),
      full: () => cmdFull(),
      night: () => cmdNight({ quick: argv.includes('--quick') }, { log, say }),
      find: () => cmdFind(argv.slice(1)),
      doc: () => cmdDoc(arg, argv[2]),
    };
    if (!table[cmd]) {
      console.log('dc start | errors [часы] | check | full | data | status | find <слово> | doc <путь> [слово] | look <hash> | logs [имя] | stand [up|down|status] | night [--quick] | gate [участок|next]\nКоды выхода: 0 норма · 1 находки · 2 сбой инструмента');
      process.exit(cmd ? 2 : 0);
    }
    finish(cmd, await table[cmd]());
  } catch (e) {
    say('Сбой инструмента dc: ' + e.message);
    log(e.stack || '');
    finish(cmd || 'dc', 2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
