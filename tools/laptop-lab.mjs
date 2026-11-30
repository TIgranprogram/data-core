// Изолированный стенд ноутбука: SSH по ключу, сохранённый main и штатный night.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = path.join(root, 'pult', 'logs');
const action = process.argv[2] || 'status';
const fail = message => { throw new Error(message); };
function run(file, args, { capture = false, timeout = 120000 } = {}) {
  const r = spawnSync(file, args, { cwd: root, encoding: 'utf8', timeout, windowsHide: true,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'] });
  if (r.error || r.status !== 0) fail(`${path.basename(file)}: ${r.error?.message || r.stderr?.trim() || 'код ' + r.status}`);
  return r.stdout?.trim() || '';
}
try {
  if (!['status', 'run', 'report'].includes(action)) fail('Доступны status, run и report.');
  const file = process.env.DC_LAB_CONFIG || path.join(stateDir, 'laptop-lab.json');
  if (!fs.existsSync(file)) fail('Этот ПК ещё не подключён к ноутбуку: нет локального файла pult/logs/laptop-lab.json.');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!path.isAbsolute(config.sshConfig || '') || !fs.existsSync(config.sshConfig)) fail('Не найден локальный SSH-конфиг стенда.');
  const target = config.target || 'asus-lab-test';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,63}$/.test(target)) fail('Недопустимое имя SSH-подключения.');
  const common = ['-F', config.sshConfig, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'];
  const ssh = (command, capture = false) => run('ssh', [...common, target, command], { capture });
  if (action === 'run') {
    const active = ssh('systemctl show datacore-qa.service --property=ActiveState --value', true);
    if (['active', 'activating', 'deactivating'].includes(active)) fail('Прогон уже выполняется. Посмотрите состояние или последний отчёт.');
    if (run('git', ['branch', '--show-current'], { capture: true }) !== 'main') fail('Запуск со снимком main: переключитесь на main или сохраните работу отдельно.');
    const commit = run('git', ['rev-parse', '--verify', 'main'], { capture: true });
    if (!/^[a-f0-9]{40,64}$/.test(commit)) fail('Не удалось определить версию main.');
    if (run('git', ['status', '--porcelain'], { capture: true })) console.log('Есть незакоммиченные файлы. На ноутбук отправляется только сохранённый main.');
    const bundle = path.join(os.tmpdir(), `datacore-lab-${process.pid}-${Date.now()}.bundle`);
    const pending = '/home/lab/bootstrap/data-core.' + crypto.randomBytes(8).toString('hex') + '.bundle.pending';
    try {
      run('git', ['bundle', 'create', bundle, 'main']);
      if (run('git', ['rev-parse', 'main'], { capture: true }) !== commit) fail('main изменился во время подготовки. Повторите запуск.');
      run('scp', [...common, bundle, `${target}:${pending}`], { timeout: 10 * 60000 });
      // Тот же flock держит вся служба QA: таймер и передача не меняют снимок одновременно.
      ssh(`if flock -n /home/lab/.cache/datacore-qa.lock mv ${pending} /home/lab/bootstrap/data-core.bundle; then sudo -n systemctl start --no-block datacore-qa.service; else rm -f -- ${pending}; echo 'Прогон уже выполняется; снимок не изменён.' >&2; exit 1; fi`);
      console.log(`На ноутбук отправлен сохранённый main ${commit.slice(0, 8)}. Запуск принят; выполнение продолжается независимо от Пульта.`);
    } finally { if (fs.existsSync(bundle)) fs.unlinkSync(bundle); }
  }
  const status = JSON.parse(ssh('node /home/lab/runner/qa-status.mjs', true));
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'laptop-lab-last.json'), JSON.stringify(status, null, 2));
  const running = ['active', 'activating'].includes(status.active);
  console.log('Ноутбук: ' + (running ? 'прогон выполняется' : status.active === 'failed' ? 'последний запуск завершился с ошибкой' : 'ожидает запуска'));
  console.log('Код на стенде: ' + (status.commit?.slice(0, 8) || 'неизвестен'));
  console.log('Режим: отдельная виртуальная машина; рабочий сайт не изменяется.');
  if (!status.latest) console.log('Завершённого отчёта пока нет.');
  else {
    console.log(`Последний отчёт: ${status.latest.commit?.slice(0, 8)}, зелёных ${status.latest.green}, красных ${status.latest.red}.`);
    if (action === 'report') for (const s of status.latest.steps || []) console.log(`${s.ok ? 'PASS' : 'FAIL'} ${s.step}: код ${s.code}${s.tail ? '\n' + s.tail : ''}`);
  }
  console.log('Состояние сохранено в pult/logs/laptop-lab-last.json');
} catch (e) {
  console.error('Ноутбук: ' + e.message);
  process.exitCode = 1;
}
