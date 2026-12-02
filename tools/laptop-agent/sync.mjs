// Контрольный код устанавливается вне проверяемого checkout. Секреты GitHub не нужны.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REPOSITORY = 'https://github.com/TIgranprogram/data-core.git';
export function syncSnapshot({ root, bundle, url = REPOSITORY, receipt }) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 120000,
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  if (git(['status', '--porcelain', '--untracked-files=no'])) throw Error('Checkout изменён; автоматический сброс запрещён');
  // Ошибка получения прерывает запуск до checkout и тестов. Cached fallback отсутствует.
  git(['-c', 'credential.helper=', 'fetch', '--quiet', '--no-tags', url, '+refs/heads/main:refs/remotes/github/main']);
  const commit = git(['rev-parse', '--verify', 'refs/remotes/github/main^{commit}']);
  git(['checkout', '--quiet', '--detach', commit]);
  git(['update-ref', 'refs/heads/main', commit]);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  const pending = bundle + '.pending-' + process.pid;
  try {
    git(['bundle', 'create', pending, 'main']);
    fs.renameSync(pending, bundle);
  } finally { if (fs.existsSync(pending)) fs.unlinkSync(pending); }
  git(['remote', 'set-url', 'origin', bundle]);
  git(['fetch', '--quiet', 'origin', 'main']);
  if (git(['rev-parse', 'origin/main']) !== commit) throw Error('Закреплённый снимок изменился');
  const result = { commit, source: url, fetchedAt: new Date().toISOString(), frozen: true };
  if (receipt) {
    fs.mkdirSync(path.dirname(receipt), { recursive: true, mode: 0o700 });
    fs.writeFileSync(receipt + '.tmp', JSON.stringify(result, null, 2), { mode: 0o600 });
    fs.renameSync(receipt + '.tmp', receipt);
  }
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(syncSnapshot({ root: '/home/lab/data-core', bundle: '/home/lab/bootstrap/data-core.bundle', receipt: '/home/lab/reports/laptop-agent/sync.json' }))); }
  catch { console.error('GitHub main не получен или снимок не закреплён; тесты не запускались. Подробности — проверка сети и чистоты checkout.'); process.exitCode = 1; }
}
