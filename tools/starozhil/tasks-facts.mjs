#!/usr/bin/env node
// Старожил: факты по открытым пунктам starozhil/PLAN.md — программой, без ИИ (наряд потом только судит).
//   node tools/starozhil/tasks-facts.mjs [--from N --to M]   → tools/logs/starozhil/tasks-facts.md
// Для пункта: что в `обратных кавычках` и коды задач (C049-1, АБЗ-3) → файл есть? сколько мест в коде? упоминается ли в git log?
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import plan from './project-plan.cjs';
import { itemTokens } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = path.join(ROOT, 'tools', 'logs', 'starozhil', 'tasks-facts.md');
const args = process.argv.slice(2);
const num = (f, d) => { const i = args.indexOf(f); return i >= 0 ? Number(args[i + 1]) || d : d; };

const items = plan.readPlan(ROOT).filter(row => row.mark !== 'x' && row.line >= num('--from', 1) && row.line <= num('--to', 1e9));
const gitLog = execFileSync('git', ['log', '--since=2026-10-01', '--format=%h %s'], { windowsHide: true, cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const grepCount = (t) => {
  try { return execFileSync('git', ['grep', '-c', '-F', '-e', t, '--', 'backend/src', 'backend/pwa', 'backend/admin', 'tools', 'deploy'], { windowsHide: true, cwd: ROOT, encoding: 'utf8' }).trim().split('\n').reduce((s, l) => s + Number(l.split(':').pop() || 0), 0); } catch { return 0; }
};
const rows = items.map((it) => {
  const text = it.id + ' · ' + it.detail;
  const facts = itemTokens(text).map((t) => {
    if (t.kind === 'path') return `${t.v}: ${fs.existsSync(path.join(ROOT, t.v)) ? 'файл есть' : 'файла нет'}`;
    if (t.kind === 'code') { const hits = gitLog.split('\n').filter((l) => l.includes(t.v)); return `${t.v}: коммитов ${hits.length}${hits[0] ? ` (последний ${hits[0].slice(0, 70)})` : ''}`; }
    return `«${t.v}»: в коде ${grepCount(t.v)}`;
  });
  return `| ${it.line} | ${it.state} | ${text.replace(/\|/g, '/').slice(0, 110)} | ${facts.join('; ').replace(/\|/g, '/') || '—'} |`;
});
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `# Факты по ${plan.planFile} (${new Date().toISOString().slice(0, 16)})\n\n| Строка | Отметка | Пункт | Факты |\n|--|--|--|--|\n${rows.join('\n')}\n`);
console.log(`Пунктов: ${rows.length}. Таблица: ${path.relative(ROOT, out).replace(/\\/g, '/')}`);
