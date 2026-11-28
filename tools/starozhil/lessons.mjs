import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lessonLine = /^\s*Урок:\s*(\S.*)$/iu;

function normalize(text) {
  return text.replace(/[`*]/gu, '').replace(/\s+/gu, ' ').trim().replace(/[.!?]+$/u, '').toLowerCase();
}

export function collectLessons(log, traps) {
  const documented = normalize(traps);
  const entries = new Map();
  const records = log.split('\0');

  for (let index = 1; index + 1 < records.length; index += 2) {
    const commit = records[index];
    if (!/^[a-f0-9]{7,40}$/u.test(commit)) continue;
    for (const line of records[index + 1].split(/\r?\n/u)) {
      const text = line.match(lessonLine)?.[1].trim();
      if (!text) continue;
      const key = normalize(text);
      if (!key) continue;
      const entry = entries.get(key) ?? { text, commits: new Set(), inTraps: documented.includes(key) };
      entry.commits.add(commit);
      entries.set(key, entry);
    }
  }

  return Array.from(entries.values(), ({ text, commits, inTraps }) => ({ text, commits: [...commits], inTraps }));
}

function main() {
  const log = execFileSync('git', [
    '--no-optional-locks', 'log', '--no-notes', '--no-show-signature', '--encoding=UTF-8',
    '--regexp-ignore-case', '--grep=^[[:space:]]*Урок:', '--format=%x00%h%x00%B', 'HEAD',
  ], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
  const traps = fs.readFileSync(path.join(root, 'docs', 'traps.md'), 'utf8');
  const lessons = collectLessons(log, traps);
  const repeated = lessons.filter(lesson => lesson.commits.length > 1)
    .sort((left, right) => right.commits.length - left.commits.length || left.text.localeCompare(right.text, 'ru'));

  console.log(`Уроков из Git ${lessons.length}, точных повторов в разных коммитах ${repeated.length}.`);
  for (const lesson of repeated.slice(0, 12)) {
    const note = lesson.inTraps ? 'есть в памятке' : 'сверить с памяткой и планом';
    console.log(`${lesson.commits.length}× ${lesson.text} · ${lesson.commits.join(', ')} · ${note}`);
  }
  if (repeated.length > 12) console.log(`Ещё повторов ${repeated.length - 12}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('Сводка уроков недоступна — ' + error.message);
    process.exitCode = 2;
  }
}
