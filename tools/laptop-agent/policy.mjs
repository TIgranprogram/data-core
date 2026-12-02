import crypto from 'node:crypto';

export const hash = text => crypto.createHash('sha256').update(text).digest('hex');
export function failedTestFiles(output, root, allowed) {
  const found = new Set();
  for (const m of output.matchAll(/(?:test at |location:\s*['"]?)(?:file:\/\/)?([^\s'"]+\.test\.mjs):\d+/g)) {
    const raw=m[1].replaceAll('\\','/'), prefix=root.replaceAll('\\','/')+'/';
    const relative=raw.startsWith(prefix)?raw.slice(prefix.length):raw;
    if(allowed.includes(relative)) found.add(relative);
  }
  return [...found];
}
export function redact(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"']+/gi, 'mongodb://[скрыто]')
    .replace(/\b(?:kppd_|ghp_|github_pat_)[\w-]+/g, '[ключ скрыт]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[JWT скрыт]')
    .replace(/((?:password|secret|token|authorization|api[_-]?key)\s*["']?\s*[:=]\s*)[^\s,}\n]+/gi, '$1[скрыто]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}
export function due(previous, input, now, interval = 86400000) {
  return !previous || previous.input !== input || now - previous.at >= interval;
}
export function observe(state, { job, signature = job, commit, evidence, title, kind = 'test-failure', now = Date.now() }) {
  state.findings ??= {};
  const id = hash(job + ':' + signature).slice(0, 16);
  const old = state.findings[id];
  // Один и тот же отчёт не увеличивает число повторов при каждом опросе.
  if (old?.status === 'open' && old.lastEvidence === evidence && old.commit === commit) { old.lastSeen = now; return old; }
  return state.findings[id] = { id, job, title: redact(title).slice(0, 300), kind,
    status: 'open', firstSeen: old?.firstSeen ?? now, lastSeen: now,
    occurrences: (old?.occurrences ?? 0) + 1, commit, lastEvidence: evidence,
    evidence: [...(old?.evidence ?? []), { commit, path: evidence, at: now }].slice(-20) };
}
export function resolveJob(state, job, now = Date.now()) {
  for (const finding of Object.values(state.findings ?? {})) if (finding.job === job && finding.status === 'open') {
    finding.status = 'resolved'; finding.resolvedAt = now;
  }
}
export function fullNeeded({ head, latest, requested, now }) {
  if (latest?.commit === head) return false; // Красный повтор того же SHA ждёт штатного расписания.
  return !(requested?.commit === head && now - requested.at < 3 * 3600000);
}
