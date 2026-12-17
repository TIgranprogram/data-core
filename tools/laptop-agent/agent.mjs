// Дежурный контроллер: фиксированные команды, машинные доказательства, без исправлений и публикации.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncSnapshot, REPOSITORY } from './sync.mjs';
import { hash, redact, due, observe, resolveJob, fullNeeded, failedTestFiles } from './policy.mjs';

const root = '/home/lab/data-core';
const base = '/home/lab/reports/laptop-agent';
const stateFile = path.join(base, 'state.json');
const read = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
fs.mkdirSync(base, { recursive: true, mode: 0o700 });
const state = read(stateFile, { startedAt: Date.now(), jobs: {}, findings: {}, ingested: [] });
const config = read('/etc/datacore-lab-agent.json', {});
const mode = process.argv[2] || 'tick';
const env = { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin', EDGE: '/usr/bin/google-chrome', DESIGN_BROWSER: '/usr/bin/google-chrome', GIT_TERMINAL_PROMPT: '0' };
function run(command, args, timeout = 120000, cwd = root) {
  const r = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  return { code: r.status ?? 2, out: redact((r.stdout || '') + (r.stderr || '')), timedOut: r.error?.code === 'ETIMEDOUT' };
}
const git = args => { const r = run('git', args); if (r.code) throw Error('Git: ' + args[0]); return r.out.trim(); };
function save() {
  state.heartbeatAt = Date.now();
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(stateFile + '.tmp', stateFile);
  const open = Object.values(state.findings).filter(f => f.status === 'open');
  const resolved = Object.values(state.findings).filter(f => f.status === 'resolved');
  const lines = ['# Дежурный агент ноутбука', '', `Проверено: ${new Date(state.heartbeatAt).toISOString()}`, `GitHub main: ${state.remoteHead || 'не проверен'}`,
    `Последний полный прогон: ${state.latest?.commit?.slice(0, 12) || 'нет'}; зелёных ${state.latest?.green ?? '?'} / красных ${state.latest?.red ?? '?'}`,
    `Открытых находок: ${open.length}`, '', '## Находки для координатора',
    ...open.map(f => `- ${f.id} · ${f.kind} · ${f.job} · ${f.title}\n  SHA ${f.commit}; повторов ${f.occurrences}; доказательство: ${f.lastEvidence}`),
    '', '## История снятых сигналов', ...resolved.slice(-40).map(f => `- ${f.id} · ${f.job} · ${f.title}; последнее доказательство: ${f.lastEvidence}. Текущая проверка проходит; причина прошлого сбоя требует отдельного разбора.`),
    '', '## Последние дополнительные проверки', ...Object.entries(state.jobs).map(([id,j]) => `- ${id}: код ${j.code}, ${j.commit?.slice(0,12)}, ${new Date(j.at).toISOString()}; ${j.evidence}`),
    '', 'Машинный FAIL означает отказ проверки, а не автоматически доказанный дефект продукта. Вывод модели — гипотеза. GO, изменения и деплой выполняет координатор.'];
  fs.writeFileSync(path.join(base, 'REPORT.md'), lines.join('\n') + '\n', { mode: 0o600 });
}
function ingest() {
  const dir = path.join(root, 'tools/.night/runs');
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name, 'summary.json');
    const r = read(file); if (!r) continue;
    state.latest = { run: name, commit: r.commit, green: r.green, red: r.red, at: Date.parse(r.date), minutes: Math.round(r.durationMs / 60000), evidence: file };
    if (state.ingested.includes(name) || Date.parse(r.date) < state.startedAt) continue;
    // Полностью успешный E2E-прогон подтверждает восстановление подготовки/cleanup, даже без шага tool.
    if (r.red === 0 && (r.steps || []).some(s => s.step === 'e2e' && s.ok)) {
      resolveJob(state, 'night:tool'); resolveJob(state, 'night:cleanup');
    }
    for (const step of r.steps || []) {
      const job = 'night:' + step.step;
      if (step.ok) resolveJob(state, job);
      else observe(state, { job, signature: /all predefined address pools have been fully subnetted/.test(step.tail || '') ? 'docker-address-pools-exhausted' : step.signature || step.step,
        kind: step.step === 'tool' || step.step === 'cleanup' ? 'infrastructure' : 'test-failure', commit: r.commit, evidence: file,
        title: `${step.step}: код ${step.code}; ${redact(step.tail || '').split('\n').find(l => /FAIL|Error|ошиб|сбой/i.test(l)) || 'см. отчёт'}` });
    }
    state.ingested = [...state.ingested, name].slice(-500);
  }
}
function job(id, command, args, input, commit, timeout) {
  // При первом полном прогоне новой версии нужны доказательства именно для её SHA.
  const freshCommit = mode === 'after-run' && state.jobs[id]?.commit !== commit;
  if (!freshCommit && !due(state.jobs[id], input, Date.now())) return;
  state.currentJob = id; save();
  const r = run(command, args, timeout);
  const evidence = path.join(base, `${Date.now()}-${id}.log`);
  fs.writeFileSync(evidence, r.out, { mode: 0o600 });
  const skipped = Number(r.out.match(/(?:ℹ skipped|# skipped)\s+(\d+)/)?.[1] || 0);
  const failedTests = r.out.split(/\r?\n/).filter(line=>/^(?:not ok \d+|✖|FAIL\s)/.test(line)).slice(0,10).map(line=>line.slice(0,300));
  const result = { at: Date.now(), input, code: r.code, commit, node:process.version, evidence, timedOut: r.timedOut, skipped, failedTests };
  if(r.code && ['frontend','design-fixtures'].includes(id)) {
    const allFiles=failedTestFiles(r.out,root,args.filter(a=>a.endsWith('.test.mjs')));
    const files=allFiles.slice(0,5);
    if(files.length) {
      const repeat=run(process.execPath,['--experimental-vm-modules','--test','--test-concurrency=1',...files],300000);
      const file=path.join(base,`${Date.now()}-${id}-repeat.log`);
      fs.writeFileSync(file,repeat.out,{mode:0o600});
      result.verification={files,complete:allFiles.length<=5,code:repeat.code,evidence:file};
    }
  }
  state.jobs[id] = result;
  if (id === 'dependencies') {
    let audit; try { audit = JSON.parse(r.out); } catch {}
    // Ошибка связи не равна найденной уязвимости. Advisory остаётся кандидатом на разбор.
    const counts = audit?.metadata?.vulnerabilities;
    if (counts) {
      const total = Object.values(counts).reduce((sum, n) => sum + (typeof n === 'number' ? n : 0), 0);
      result.vulnerabilities = counts;
      resolveJob(state, id);
      const advisories = Object.values(audit.advisories || {}).map(a => ({ key: `${a.module_name}:${a.id || a.url}`, title: `${a.severity} · ${a.module_name} · ${a.title} · ${a.url || ''}` }));
      if (!advisories.length && audit.vulnerabilities) for (const [name,v] of Object.entries(audit.vulnerabilities)) {
        advisories.push({ key:name, title:`${v.severity} · ${name} · ${JSON.stringify(v.via).slice(0,500)}` });
      }
      for (const a of advisories.slice(0, 200)) observe(state, { job:id, signature:a.key, commit, evidence, kind:'dependency-advisory', title:a.title });
      if (total && !advisories.length) observe(state, { job: id, commit, evidence, kind: 'dependency-advisory', title: `Обнаружены advisory: ${JSON.stringify(counts)}. Нужна проверка применимости; автоматического audit --fix нет.` });
    } else observe(state, { job: id, commit, evidence, kind: 'infrastructure', title: 'Не получен корректный ответ аудита зависимостей; уязвимости не оценены' });
  } else if (r.code) observe(state, { job: id, commit, evidence, kind:result.verification?.complete&&result.verification.code===0?'flaky-check':'test-failure', title: `${id}: код ${r.code}${r.timedOut ? ', превышено время' : ''}${result.verification?.code===0?'; адресный повтор зелёный — возможна нестабильность':''}; ${failedTests[0] || 'см. полный журнал'}` });
  else resolveJob(state, id);
  if (skipped) observe(state, { job:id+':coverage',commit,evidence,kind:'coverage-gap',title:`${id}: пропущено ${skipped} тестов; требуется оценка применимости пропусков` });
  else resolveJob(state,id+':coverage');
  delete state.currentJob; save();
}
async function analyse() {
  const findings = Object.values(state.findings).filter(f => f.status === 'open').map(({id,job,title,kind,commit,lastEvidence}) => ({ id,job,title:title.slice(0,200),kind,commit,evidence:lastEvidence, failedTests:(state.jobs[job]?.failedTests || []).slice(0,3).map(t=>t.slice(0,120)), repeatCode:state.jobs[job]?.verification?.code })).slice(0, 12);
  while(Buffer.byteLength(JSON.stringify({findings}))>14000) findings.pop();
  if (!findings.length || !config.analysisUrl || !config.analysisToken) return;
  const key = hash(JSON.stringify(findings));
  if (state.analysisKey === key && (!state.analysisError || Date.now() - (state.analysisAttemptAt || 0) < 6 * 3600000)) return;
  state.analysisAttemptAt = Date.now();
  // Тело не содержит журналов, исходников, паролей или инструментов исполнения.
  try {
    const response = await fetch(config.analysisUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.analysisToken }, body: JSON.stringify({ findings }), signal: AbortSignal.timeout(150000) });
    if (!response.ok) throw Error('HTTP ' + response.status);
    const result = await response.json();
    if (typeof result.analysis !== 'string') throw Error('Неверный формат');
    const file = path.join(base, `${Date.now()}-MODEL-DRAFT.md`);
    fs.writeFileSync(file, '# Гипотеза локальной модели — требует проверки\n\n' + redact(result.analysis).slice(0, 12000).replaceAll('<','&lt;').replaceAll('>','&gt;') + '\n', { mode: 0o600 });
    state.analysis = { at: Date.now(), evidence: file, findingIds: findings.map(f => f.id), verified: false };
    delete state.analysisError;
  } catch (e) { state.analysisError = 'Разбор моделью недоступен: ' + e.message; }
  state.analysisKey = key; // Не долбить модель одним и тем же пакетом каждые 10 минут.
  save();
}
async function extras(dryRun = false) {
  const commit = git(['rev-parse', 'HEAD']);
  const browser = run('/usr/bin/google-chrome', ['--version']).out.trim();
  const fingerprint = paths => hash(git(['ls-tree', '-r', commit, '--', ...paths]) + process.version + browser + 'C288-1');
  const guardInput=hash(git(['rev-parse','HEAD^{tree}'])+process.version+'C288-1');
  const pwa = git(['ls-files', '--', 'backend/pwa']).split('\n').filter(f => f.endsWith('.test.mjs'));
  const design = git(['ls-files', '--', 'tools/design-checks']).split('\n').filter(f => f.endsWith('.test.mjs'));
  if (!pwa.length || !design.length) throw Error('Не найден явный набор frontend/design тестов; общий обход репозитория запрещён');
  if (dryRun) return due(state.jobs['project-guard'], guardInput,Date.now())
    || due(state.jobs.frontend,fingerprint(['backend/pwa','backend/admin','tools/design-checks']),Date.now())
    || due(state.jobs['design-fixtures'],fingerprint(['backend/pwa','tools/design-checks']),Date.now())
    || due(state.jobs.dependencies,fingerprint(['backend/package.json','backend/pnpm-lock.yaml']),Date.now());
  job('project-guard', process.execPath, ['tools/project-guard.mjs'], guardInput, commit, 180000);
  job('frontend', process.execPath, ['--experimental-vm-modules','--test','--test-concurrency=2',...pwa], fingerprint(['backend/pwa','backend/admin','tools/design-checks']), commit, 900000);
  job('design-fixtures', process.execPath, ['--test','--test-concurrency=2',...design], fingerprint(['backend/pwa','tools/design-checks']), commit, 900000);
  job('dependencies', 'pnpm', ['--dir','backend','audit','--prod','--json'], fingerprint(['backend/package.json','backend/pnpm-lock.yaml']), commit, 120000);
  await analyse();
  return Object.values(state.jobs).some(j => j.commit === commit && j.code !== 0) ? 1 : 0;
}
try {
  ingest();
  if (mode === 'status') {
    console.log(JSON.stringify({ ...state, findings: Object.values(state.findings).filter(f=>f.status==='open'), resolvedFindings:Object.values(state.findings).filter(f=>f.status==='resolved').slice(-40) }));
  } else if (mode === 'infrastructure') {
    observe(state, { job: 'runner:' + (process.argv[3] || 'unknown'), kind:'infrastructure', commit: read(path.join(base,'sync.json'))?.commit || 'unknown', evidence: 'journalctl -u datacore-qa.service --since ' + new Date().toISOString(), title: `Подготовка ${process.argv[3]} не выполнена, код ${process.argv[4]}; свежие тесты не подтверждены` });
    save();
  } else if (mode === 'after-run') {
    for (const f of Object.values(state.findings)) if(f.job.startsWith('runner:')) f.status='resolved';
    const blocked = Object.values(state.findings).find(f => f.job === 'controller' && f.status === 'open');
    if (blocked?.title === 'Checkout изменён; автоматический сброс запрещён' &&
        !git(['status', '--porcelain', '--untracked-files=no'])) resolveJob(state, 'controller');
    state.mode='auditing'; process.exitCode = await extras(); state.mode='watching'; save();
  } else if (mode === 'tick') {
    const free = Number(fs.statfsSync(root).bavail) * Number(fs.statfsSync(root).bsize);
    state.freeGiB = Math.round(free / 1073741824);
    if (free < 40 * 1073741824) observe(state, { job:'disk', kind:'infrastructure', commit:git(['rev-parse','HEAD']), evidence:'statfs '+root, title:`Свободно ${state.freeGiB} GiB; старые доказательства и тома автоматически не удаляются`, signature:'low-disk' });
    else resolveJob(state,'disk');
    const remote = run('git', ['-c','credential.helper=','ls-remote',REPOSITORY,'refs/heads/main'], 30000);
    if (remote.code || !/^[a-f0-9]{40}\s+refs\/heads\/main\s*$/.test(remote.out.trim())) {
      observe(state,{job:'github',kind:'infrastructure',commit:'unknown',evidence:'git ls-remote '+REPOSITORY,title:'Не удалось проверить свежесть main; старый результат не считается свежим'}); state.mode='github-unavailable'; save(); await analyse();
    } else {
      resolveJob(state,'github'); state.remoteHead=remote.out.trim().split(/\s/)[0];
      const active=run('systemctl',['is-active','datacore-qa.service']).out.trim();
      if (['active','activating','deactivating'].includes(active)) { state.mode='full-running'; save(); }
      else if (free < 20 * 1073741824) { state.mode='blocked-disk'; save(); }
      else if (fullNeeded({head:state.remoteHead,latest:state.latest,requested:state.fullRequested,now:Date.now()})) {
        const r=run('sudo',['-n','systemctl','start','--no-block','datacore-qa.service']);
        if(r.code) throw Error('Не удалось поставить полный прогон');
        state.fullRequested={commit:state.remoteHead,at:Date.now()}; state.mode='full-requested'; save();
      } else if (git(['rev-parse','HEAD']) !== state.remoteHead || await extras(true)) {
        syncSnapshot({root,bundle:'/home/lab/bootstrap/data-core.bundle',receipt:path.join(base,'sync.json')});
        const runtime=run('sudo',['-n','/bin/bash','/opt/datacore-lab-agent/ensure-node.sh'],300000);
        if(runtime.code) throw Error('Среда CI не подготовлена');
        await extras(); state.mode='watching'; save();
      } else { state.mode='watching'; save(); await analyse(); }
    }
  } else throw Error('Неизвестное действие контроллера');
} catch (e) {
  observe(state,{job:'controller',kind:'infrastructure',commit:state.remoteHead||'unknown',evidence:'journalctl -u datacore-lab-agent.service',title:redact(e.message)});
  save(); console.error('Контроллер: ' + redact(e.message)); process.exitCode=2;
}
