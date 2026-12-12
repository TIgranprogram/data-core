import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const roleSource = '.claude/agents';
const roleMirror = '.codex/agents';
const skillSource = '.claude/skills';
const skillMirror = '.agents/skills';
const syncState = 'tools/logs/instruction-mirrors-state.json';
const lf = text => text.replaceAll('\r\n', '\n');
const markdown = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u;
const instruction = /(^developer_instructions\s*=\s*""")([\s\S]*?)(""")[ \t]*(?=\n|$)/mu;
const obsolete = /\b(?:architect|designer)\s+--done\b/u;

function localPath(root, file) {
  let at = root;
  for (const part of file.split('/')) {
    if (!part || part === '..' || part === '.' || /[:\\]/u.test(part)) throw new Error('недопустимый путь ' + file);
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) throw new Error('символьная ссылка ' + file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return at;
}

function files(root, directory, recursive = false) {
  const dir = localPath(root, directory);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error('символьная ссылка ' + directory + '/' + entry.name);
    if (entry.isFile()) return [entry.name];
    if (entry.isDirectory() && recursive) return files(root, directory + '/' + entry.name, true).map(name => entry.name + '/' + name);
    return [];
  }).sort();
}

function read(root, file) {
  try {
    const bytes = readFileSync(localPath(root, file));
    const text = bytes.toString('utf8');
    if (text.includes('\0') || !Buffer.from(text).equals(bytes)) throw new Error('не текст UTF-8 ' + file);
    return lf(text);
  }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function gitText(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  return result.status === 0 ? lf(result.stdout) : null;
}

function writeText(root, file, before, after) {
  const path = localPath(root, file);
  mkdirSync(dirname(path), { recursive: true });
  if (read(root, file) !== before) throw new Error(file + ' — изменился во время синхронизации');
  const existing = existsSync(path) ? readFileSync(localPath(root, file), 'utf8') : '';
  const pending = file + '.' + randomUUID() + '.tmp';
  writeFileSync(localPath(root, pending), existing.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after, { flag: 'wx' });
  try { renameSync(localPath(root, pending), localPath(root, file)); }
  finally { rmSync(localPath(root, pending), { force: true }); }
}

const fingerprint = text => createHash('sha256').update(text).digest('hex');

function checkLinks(root, file, text, issues) {
  if (!text) return;
  if (obsolete.test(text)) issues.push(file + ' — устаревшая команда записи ревью');
  const knownRootLinks = /(?:\.claude\/agents\/datacore-[a-z-]+\.md|docs\/roles\/maps\/[a-z-]+\.md|docs\/roles\/tz\/DESIGN-KIT\.md)/gu;
  const sourceLinks = [...text.matchAll(/\[[^\]\n]+\]\((\.\.?\/[^)\s#]+)/gu)].map(match => {
    const target = resolve(root, dirname(file), match[1]);
    return relative(root, target);
  });
  for (const link of new Set([...text.matchAll(knownRootLinks)].map(match => match[0]).concat(sourceLinks))) {
    if (link === '..' || link.replaceAll('\\', '/').startsWith('../') || !existsSync(join(root, link))) {
      issues.push(file + ' — недоступная ссылка ' + link);
    }
  }
}

function roleFiles(root, directory, extension) {
  return new Map(files(root, directory).filter(name => name !== 'README.md' && name.endsWith(extension))
    .map(name => [name.slice(0, -extension.length), directory + '/' + name]));
}

function roleBody(text) {
  return text?.match(markdown)?.[2].trim() ?? null;
}

function decodeTomlBody(raw) {
  const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  const decoded = raw.replace(/\\([ \t]*\n\s*|u[0-9a-f]{4}|U[0-9a-f]{8}|[^\n]|$)/giu, (_, escape) => {
    if (Object.hasOwn(escapes, escape)) return escapes[escape];
    if (escape.includes('\n')) return '';
    if (/^[uU][0-9a-f]{4,8}$/iu.test(escape)) return String.fromCodePoint(Number.parseInt(escape.slice(1), 16));
    throw new Error('неподдерживаемая escape-последовательность TOML: ' + escape);
  });
  return lf(decoded).trim();
}

const encodeTomlBody = body => body.replace(/["\\\x00-\x08\x0b-\x1f\x7f]/gu, char =>
  char === '\x7f' ? '\\u007f' : JSON.stringify(char).slice(1, -1));

function collectRoles(root, issues, changes, counts) {
  const sources = roleFiles(root, roleSource, '.md');
  const mirrors = roleFiles(root, roleMirror, '.toml');
  const maps = files(root, 'docs/roles/maps').filter(file => /^[a-z0-9-]+\.md$/u.test(file)).map(file => 'datacore-' + file.slice(0, -3));
  const identities = new Set([...sources.keys(), ...mirrors.keys(), ...maps]);
  counts.roles = identities.size;
  for (const name of identities) {
    const sourceFile = sources.get(name);
    const mirrorFile = mirrors.get(name);
    if (!sourceFile || !mirrorFile) {
      issues.push(name + ' — отсутствует ' + (sourceFile ? 'профиль Codex' : 'источник Claude'));
      continue;
    }
    const source = read(root, sourceFile);
    const mirror = read(root, mirrorFile);
    checkLinks(root, sourceFile, source, issues);
    checkLinks(root, mirrorFile, mirror, issues);
    if (source.match(/^name: (\S+)$/mu)?.[1] !== name || mirror.match(/^name\s*=\s*"([^"]+)"$/mu)?.[1] !== name) {
      issues.push(name + ' — имя в метаданных профиля отличается от имени файла');
    }
    const shared = roleBody(source);
    const toml = mirror.match(instruction);
    if (!shared || !toml) {
      issues.push(name + ' — не найдено общее тело инструкций или developer_instructions');
      continue;
    }
    const body = decodeTomlBody(toml[2]);
    const delegated = /^# datacore-instructions: delegated$/mu.test(mirror.slice(0, toml.index));
    if (delegated) {
      const links = body.match(/\.claude\/agents\/[a-z0-9-]+\.md/gu);
      if (!links?.length || links.some(file => file !== sourceFile)) issues.push(mirrorFile + ' — нужна ссылка на свою инструкцию Claude');
      continue;
    }
    if (shared === body) continue;
    changes.push({ sourceFile, mirrorFile, before: mirror,
      after: mirror.replace(instruction, (_whole, left, _body, right) => left + '\n' + encodeTomlBody(shared) + '\n' + right),
      previousBody: roleBody, currentBody: body });
  }
}

function collectSkills(root, issues, changes, counts) {
  const sourceFiles = new Set(files(root, skillSource, true));
  const mirrorFiles = new Set(files(root, skillMirror, true));
  const identities = new Set([...sourceFiles, ...mirrorFiles].map(file => file.split('/')[0]));
  counts.skills = identities.size;
  for (const name of identities) {
    if (!sourceFiles.has(name + '/SKILL.md')) issues.push(name + ' — отсутствует исходный SKILL.md');
  }
  for (const [, name] of (read(root, 'AGENTS.md') || '').matchAll(/^- `(datacore-[a-z0-9-]+)`\s+—/gmu)) {
    if (!sourceFiles.has(name + '/SKILL.md')) issues.push('AGENTS.md — отсутствует описанный навык ' + name);
  }
  for (const name of mirrorFiles) {
    // Метаданные выбора Codex принадлежат только этой среде.
    if (sourceFiles.has(name) || /\/agents\/openai\.yaml$/u.test(name) && sourceFiles.has(name.split('/')[0] + '/SKILL.md')) continue;
    issues.push(skillMirror + '/' + name + ' — нет парного исходника');
  }
  for (const name of sourceFiles) {
    const sourceFile = skillSource + '/' + name;
    const mirrorFile = skillMirror + '/' + name;
    const source = read(root, sourceFile);
    const mirror = mirrorFiles.has(name) ? read(root, mirrorFile) : null;
    if (name.endsWith('/SKILL.md')) {
      const meta = source.match(markdown)?.[1] ?? '';
      if (meta.match(/^name: (\S+)$/mu)?.[1] !== name.split('/')[0] || !/^description:\s+\S/mu.test(meta)) {
        issues.push(sourceFile + ' — имя или описание навыка отсутствует или изменено');
      }
    }
    if (name.endsWith('.md')) checkLinks(root, sourceFile, source, issues);
    if (source !== mirror) changes.push({ sourceFile, mirrorFile, before: mirror, after: source });
  }
}

export function instructionMirrors(root, { sync = false } = {}) {
  const issues = [], changes = [], updated = [], counts = { roles: 0, skills: 0 };
  collectRoles(root, issues, changes, counts);
  collectSkills(root, issues, changes, counts);
  for (const file of ['CLAUDE.md', '.cursor/rules/00-project.mdc']) {
    checkLinks(root, file, read(root, file), issues);
  }
  if (!sync) {
    for (const { mirrorFile, sourceFile } of changes) issues.push(mirrorFile + ' — отличается от ' + sourceFile);
    return { issues, updated, counts };
  }

  if (issues.length || !changes.length) return { issues, updated, counts };
  const head = gitText(root, 'rev-parse', 'HEAD')?.trim();
  if (!head) throw new Error('нельзя подтвердить базовый коммит зеркал');
  const saved = read(root, syncState);
  const ledger = saved ? JSON.parse(saved) : null;
  const generated = new Map(ledger?.head === head ? Object.entries(ledger.generated ?? {}) : []);
  for (const item of changes) {
    const baseSource = gitText(root, 'show', 'HEAD:' + item.sourceFile);
    const baseMirror = gitText(root, 'show', 'HEAD:' + item.mirrorFile);
    const staged = gitText(root, 'show', ':' + item.mirrorFile);
    const changedIndex = staged !== baseMirror && staged !== item.after;
    const stagedSource = gitText(root, 'show', ':' + item.sourceFile);
    const mixedSource = stagedSource !== baseSource && stagedSource !== read(root, item.sourceFile);
    const parallel = item.previousBody ? item.currentBody !== item.previousBody(baseSource) :
      item.before !== baseSource || (item.before === null && baseMirror !== null);
    const generatedEarlier = item.before !== null && generated.get(item.mirrorFile) === fingerprint(item.before);
    if ((parallel && !generatedEarlier) || changedIndex || mixedSource) {
      issues.push(item.mirrorFile + ' — отдельное изменение рабочей копии или индекса, зеркало сохранено');
    }
  }
  if (issues.length) return { issues, updated, counts };
  for (const { mirrorFile, before, after } of changes) {
    writeText(root, mirrorFile, before, after);
    generated.set(mirrorFile, fingerprint(after));
    updated.push(mirrorFile);
  }
  writeText(root, syncState, saved, JSON.stringify({ head, generated: Object.fromEntries(generated) }, null, 2) + '\n');
  return { issues, updated, counts };
}
