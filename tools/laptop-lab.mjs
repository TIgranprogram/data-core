// Изолированный стенд ноутбука: запуск свежего GitHub main, состояние и очередь находок.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = path.join(root, 'pult', 'logs');
const action = process.argv[2] || 'status';
const fail = message => { throw new Error(message); };
function run(file, args, { capture = false, timeout = 120000 } = {}) {
  const r = spawnSync(file, args, { cwd: root, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'] });
  if (r.error || r.status !== 0) fail(`${path.basename(file)}: ${r.error?.message || r.stderr?.trim() || 'код ' + r.status}`);
  return r.stdout?.trim() || '';
}
try {
  if (!['status', 'run', 'report', 'findings', 'probe'].includes(action)) fail('Доступны status, run, report и findings.');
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
    ssh('sudo -n systemctl start --no-block datacore-qa.service');
    console.log('Запуск принят. Ноутбук сам получит свежий main из GitHub и закрепит SHA. Компьютер можно отключить.');
  }
  if (action === 'probe') {
    const lines = ssh('systemctl show -p ActiveState --value datacore-qa.timer && systemctl show -p ActiveState --value datacore-lab-agent.timer && systemctl show -p ActiveState --value datacore-lab-agent.service && node /home/lab/runner/qa-status.mjs', true).split(/\r?\n/);
    const [timer, observerTimer, observer, ...body] = lines;
    const {active, latest, commit} = JSON.parse(body.join(''));
    const summary = latest && {date:latest.date, commit:latest.commit, quick:latest.quick, red:latest.red};
    console.log(JSON.stringify({timer, observerTimer, observer, active, commit, latest:summary}));
    process.exit(0);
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
  const agent = JSON.parse(ssh('node /opt/datacore-lab-agent/agent.mjs status', true));
  fs.writeFileSync(path.join(stateDir, 'laptop-agent-last.json'), JSON.stringify(agent, null, 2));
  const modeLabel = { watching:'дежурит', auditing:'дополнительные проверки', 'github-unavailable':'GitHub недоступен', 'full-running':'идёт полный прогон', 'full-requested':'прогон поставлен в очередь', 'blocked-disk':'проверки приостановлены: мало места' }[agent.mode] || 'запускается';
  console.log(`Наблюдатель: ${modeLabel}; открытых находок ${agent.findings.length}; GitHub main ${agent.remoteHead?.slice(0, 8) || 'ещё не проверен'}.`);
  if (!running && agent.heartbeatAt && Date.now() - agent.heartbeatAt > 30 * 60000) console.log('Внимание: отметка наблюдателя старше 30 минут; проверьте службу.');
  if (action === 'findings') {
    for (const f of agent.findings) console.log(`${f.id} · ${f.kind} · ${f.title}\nSHA ${f.commit}; повторов ${f.occurrences}; доказательство: ${f.lastEvidence}`);
    for (const [id, j] of Object.entries(agent.jobs || {})) console.log(`Проверка ${id}: код ${j.code}, SHA ${j.commit?.slice(0, 8)}; ${j.evidence}`);
    if (agent.analysis) console.log('Черновик модели (не проверенное заключение): ' + agent.analysis.evidence);
    console.log(ssh('cat /home/lab/reports/laptop-agent/REPORT.md', true));
    const inbox = path.join(stateDir, 'laptop-agent');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'state.json'), JSON.stringify(agent, null, 2));
    fs.writeFileSync(path.join(inbox, 'REPORT.md'), ssh('cat /home/lab/reports/laptop-agent/REPORT.md', true));
    const evidence = new Set([...Object.values(agent.jobs || {}).flatMap(j=>[j.evidence,j.verification?.evidence]), agent.analysis?.evidence]);
    for (const file of evidence) if (typeof file === 'string' && /^\/home\/lab\/reports\/laptop-agent\/\d+-(?:project-guard|frontend(?:-repeat)?|design-fixtures(?:-repeat)?|dependencies|MODEL-DRAFT)\.(?:log|md)$/.test(file)) {
      run('scp', [...common, `${target}:${file}`, path.join(inbox, path.posix.basename(file))], { timeout: 60000 });
    }
    console.log('Пакет для разбора сохранён: ' + inbox);
  }
} catch (e) {
  console.error('Ноутбук: ' + e.message);
  process.exitCode = 1;
}
