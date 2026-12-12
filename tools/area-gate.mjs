import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import plan from './starozhil/project-plan.cjs';
import path from 'node:path';
import { areaOf, buildIndex, isAreaFile, scan } from './areas.mjs';
import { atlasCodeHashes, readAtlasCodeReviews } from './atlas-code.mjs';

const mapStatusText = {
  current: 'сверка карты совпадает с кодом',
  changed: 'код отличается от отметки сверки карты',
  missing: 'сверка карты ещё не отмечена',
  outside: 'отметки карты для участка нет',
};
const registryPrefix = 'tools/registry/';
const sha = /^[a-f0-9]{40}$/u;

function registryFile(root, id) {
  if (!/^[a-z0-9_-]+$/u.test(id)) throw new Error('недопустимое имя участка');
  return path.join(root, registryPrefix, id + '.json');
}

export function readAreaRegistry(root, id) {
  try {
    const value = JSON.parse(fs.readFileSync(registryFile(root, id), 'utf8'));
    if (!value || typeof value !== 'object') throw new Error('неверный формат реестра участка ' + id);
    const { checks, open } = value;
    if (!checks || typeof checks !== 'object' || Array.isArray(checks) || !Array.isArray(open)
      || open.some(task => typeof task !== 'string')
      || Object.values(checks).some(check => !check || !sha.test(check.commit)
        || (check.changed != null && !sha.test(check.changed)) || !Number.isFinite(Date.parse(check.date))
        || !['passed', 'findings'].includes(check.result) || typeof check.report !== 'string')) {
      throw new Error('неверный формат реестра участка ' + id);
    }
    return value;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { checks: {}, open: [] };
  }
}

function gitLocal(root, args) {
  const result = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr.trim() || 'сбой чтения Git');
  return result.stdout;
}

const checkoutPaths = ['backend', 'tools', 'pult', ':(exclude)tools/registry/**'];

export function areaCheckSnapshot(root) {
  const commit = gitLocal(root, ['rev-parse', 'HEAD']).trim();
  const changed = gitLocal(root, ['diff', '--name-only', '-z', 'HEAD', '--', ...checkoutPaths]);
  const untracked = gitLocal(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...checkoutPaths]);
  return { commit, paths: [...new Set((changed + untracked).split('\0').filter(Boolean))] };
}

export function recordAreaCheck(root, area, check, source = 'dc-check') {
  const file = registryFile(root, area.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.lock';
  const fd = fs.openSync(temp, 'wx');
  try {
    try {
      const registry = readAreaRegistry(root, area.id);
      registry.checks[source] = { ...check, changed: area.change?.commit ?? null };
      fs.writeFileSync(fd, JSON.stringify(registry, null, 2) + '\n');
    }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function hasLocalReport(root, report) {
  if (!report?.trim()) return false;
  const inside = (base, target) => {
    const relative = path.relative(base, target);
    return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  };
  const filename = path.resolve(root, report);
  if (!inside(root, filename)) return false;
  try {
    const resolved = fs.realpathSync(filename);
    if (!inside(fs.realpathSync(root), resolved) || !fs.statSync(resolved).isFile()) return false;
    fs.accessSync(resolved, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function lastChanges(root, index) {
  const log = gitLocal(root, ['log', '--format=%x00%H%x00%cI', '--name-only', '--no-renames', '-z',
    '--first-parent', '--diff-merges=first-parent', '--no-ext-diff', '--no-textconv', 'HEAD', '--', ...checkoutPaths]);

  const latest = new Map();
  // Git отделяет пути нулём. Дополнительный ноль из --format отделяет записи коммитов.
  for (const record of log.split('\0\0')) {
    const [commit, date, ...files] = record.replace(/^\0/, '').split('\0');
    if (files.length) files[0] = files[0].replace(/^\n/, '');
    for (const file of files) {
      if (!isAreaFile(file)) continue;
      const id = areaOf(file, index);
      if (!id) continue;
      if (!latest.has(id)) latest.set(id, { commit, date, files: [] });
      const change = latest.get(id);
      if (change.commit === commit) change.files.push(file);
    }
  }
  return latest;
}

function documentedOpenTasks(root, index, nodes, areas) {
  const sources = gitLocal(root, ['ls-files', '-z', '--', ...checkoutPaths]).split('\0').filter(isAreaFile);
  const filesByName = new Map();
  for (const source of sources) {
    const name = path.basename(source);
    const match = filesByName.has(name) ? null : areaOf(source, index);
    filesByName.set(name, match);
  }
  const crewAreas = new Map();
  for (const node of nodes) {
    for (const reference of node.docs ?? []) {
      const crew = reference.match(/^docs\/crew\/([\w-]+)/u)?.[1];
      if (!crew) continue;
      if (!crewAreas.has(crew)) crewAreas.set(crew, []);
      crewAreas.get(crew).push(node.id);
    }
  }
  const open = new Map();
  const missing = [];
  const knownAreas = new Set(areas.map(area => area.id));
  const rows = plan.readPlan(root).filter(row => row.mark !== 'x');
  for (const row of rows) {
    const ids = new Set();
    for (const [, list] of row.detail.matchAll(/участ(?:ок|ки):\s*([a-z][a-z0-9_-]*(?:,\s*[a-z][a-z0-9_-]*)*)/gu)) {
      for (const id of list.split(/,\s*/u)) if (knownAreas.has(id)) ids.add(id);
    }
    for (const [reference] of row.detail.matchAll(/\b(?:backend|tools|pult)\/[\w./-]+|\b[\w.-]+\.(?:[cm]?[jt]sx?)\b/gu)) {
      const id = reference.includes('/') ? areaOf(reference, index) : filesByName.get(reference);
      if (id) ids.add(id);
    }
    for (const [, crew] of row.detail.matchAll(/\b(?:docs\/)?crew\/([\w-]+)/gu)) {
      for (const id of crewAreas.get(crew) ?? []) ids.add(id);
    }
    const visible = [...ids].filter(id => knownAreas.has(id));
    for (const id of visible) {
      if (!open.has(id)) open.set(id, []);
      open.get(id).push(`${plan.planFile}:${row.line} ${row.id} · ${row.state} · ${row.detail.replace(/[`*]/gu, '').slice(0, 100)}`);
    }
    if (!visible.length) missing.push({ id: row.id, line: row.line });
  }
  return { open, total: rows.length, missing };
}

export function readAreaCoverage(root, nodes) {
  const { total, missing } = documentedOpenTasks(root, buildIndex(nodes), nodes, scan(nodes, { root }).areas);
  return { total, covered: total - missing.length, missing };
}

export function readAreaGate(root, nodes) {
  const index = buildIndex(nodes);
  const areas = scan(nodes, { root }).areas;
  const changes = lastChanges(root, index);
  const hashes = atlasCodeHashes(root, nodes.filter(node => !node.plan && node.code?.length));
  const reviews = readAtlasCodeReviews(root);
  const dirty = new Set(areaCheckSnapshot(root).paths.map(file => areaOf(file, index)));
  const { open } = documentedOpenTasks(root, index, nodes, areas);
  return areas.map(area => {
    let mapStatus = 'outside';
    if (Object.hasOwn(hashes, area.id)) {
      if (!Object.hasOwn(reviews, area.id)) mapStatus = 'missing';
      else mapStatus = hashes[area.id] === reviews[area.id] ? 'current' : 'changed';
    }
    const change = changes.get(area.id) ?? null;
    const entry = readAreaRegistry(root, area.id);
    const checks = Object.fromEntries(Object.entries(entry.checks).map(([source, check]) => {
      const codeCurrent = !dirty.has(area.id) && check.changed === (change?.commit ?? null);
      const reportAvailable = hasLocalReport(root, check.report);
      return [source, { ...check, codeCurrent, reportAvailable, current: codeCurrent && reportAvailable }];
    }));
    return { ...area, mapStatus, change, checks, open: open.get(area.id) ?? [] };
  });
}

export function areaGatePack(area, nodes, links, etalon) {
  const node = nodes.find(item => item.id === area.id);
  const related = [...new Set(links.flatMap(([from, to]) => from === area.id ? [to] : to === area.id ? [from] : []))];
  const pack = {
    id: area.id, mapStatus: area.mapStatus, commit: area.change?.commit ?? null,
    files: [...new Set([...(etalon?.entries ?? []), ...(node?.code ?? []), ...(area.change?.files ?? [])])],
    checks: Object.entries(area.checks), related, open: [...area.open],
  };
  if (etalon) pack.etalon = etalon.etalon;
  for (const field of ['files', 'checks', 'related', 'open']) {
    while (pack[field].length && Buffer.byteLength(JSON.stringify(pack)) > 4096) {
      pack[field].pop();
      pack.truncated = true;
    }
  }
  return pack;
}

export function summarizeAreaGate(areas) {
  const current = areas.filter(area => area.mapStatus === 'current').length;
  const waiting = areas.filter(area => area.mapStatus === 'changed' || area.mapStatus === 'missing').length;
  const checked = areas.filter(verifiedArea).length;
  return `Карта участков: сверено ${current}, ждут сверки ${waiting}. Участков с актуальными тестами ${checked}. Подробности — dc gate.`;
}

function verifiedArea(area) {
  const recent = Object.values(area.checks).filter(check => check.codeCurrent);
  return recent.length > 0 && recent.every(check => check.current && check.result === 'passed');
}

export function unverifiedReleaseAreas(root, nodes, base) {
  const ref = gitLocal(root, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}']).trim();
  const files = gitLocal(root, ['diff', '--name-only', '--no-renames', '-z', ref, 'HEAD', '--', ...checkoutPaths]).split('\0');
  const index = buildIndex(nodes);
  const changed = new Set(files.filter(isAreaFile).map(file => areaOf(file, index)).filter(Boolean));
  for (const area of readAreaGate(root, nodes)) {
    if (verifiedArea(area)) changed.delete(area.id);
  }
  return [...changed].sort();
}

function areaSummary(area) {
  const change = area.change
    ? `${area.change.commit.slice(0, 12)} · ${area.change.date}`
    : 'без изменений в истории HEAD';
  return `${area.id} · файлов ${area.n} · ${change} · ${mapStatusText[area.mapStatus]}`;
}

export function formatAreaGate(areas, id, { json = false } = {}) {
  const lines = [
    'Журнал сверки карты по локальным файлам и истории HEAD.',
    'Сохранённые проверки приведены у участков. Подробности — в журналах и отчётах.',
  ];
  if (id && id !== 'next' && !areas.some(area => area.id === id)) {
    return { code: 1, lines: [`Участок «${id}» не найден. Список участков — dc gate.`] };
  }
  let shown = areas;
  if (id === 'next') {
    shown = [...areas.filter(area => area.mapStatus === 'changed'), ...areas.filter(area => area.mapStatus === 'missing')];
    const needsReview = areas.filter(area => Object.values(area.checks).some(check => !check.current || check.result === 'findings'));
    shown = [...new Set([...shown, ...needsReview])];
    if (json) return { code: 0, lines: [JSON.stringify(shown.map(areaSummary))] };
    if (!shown.length) lines.push('В существующих отметках нет задач на повторную проверку.');
  } else if (id) shown = areas.filter(area => area.id === id);

  for (const area of shown) {
    lines.push(areaSummary(area));
    if (id === area.id) {
      for (const file of area.change?.files ?? []) lines.push('  ' + file);
      for (const [source, check] of Object.entries(area.checks)) {
        const state = !check.codeCurrent ? 'устарела' : !check.reportAvailable ? 'не подтверждена' : check.result === 'passed' ? 'прошла' : 'есть находки';
        const missing = check.reportAvailable ? '' : ' · отчёт недоступен';
        lines.push(`  ${source} · ${state}${missing} · ${check.date} · ${check.report}`);
      }
      if (!Object.keys(area.checks).length) lines.push('  Проверки в реестре ещё не записаны.');
      if (area.open.length) lines.push('  Открыто — ' + area.open.join(', '));
      if (area.mapStatus !== 'outside') lines.push(`Описание и входы — dc atlas ${area.id}.`);
    }
  }
  return { code: 0, lines };
}
