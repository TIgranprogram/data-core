// T23: ручной стенд и полный прогон не используют legacy dcnight и не удаляют volumes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertRun, assertOwned, captureCreated, DEVELOPMENT_METADATA_TARGET, DEVELOPMENT_PORTS, dockerInventory, newStandRun, portFree, stopOwned, retireOwned } from './night-owner.mjs';

const bad = (text) => { throw Object.assign(new Error('Защита стенда: ' + text), { code: 2 }); };
const secretKeys = [['NIGHT_ROOT_PW', 12], ['NIGHT_APP_PW', 12], ['NIGHT_JWT', 24], ['NIGHT_JWT_REFRESH', 24], ['NIGHT_ADMIN_PW', 12], ['NIGHT_KEYFILE', 48], ['NIGHT_QA_PW', 12]];
// Только ручная разработка на loopback 3102; рабочие пользователи не меняются.
export const DEVELOPMENT_LOGIN = Object.freeze({ username: 'qa', password: 'DataCore-local-2026!' });
const isBackup = (name) => typeof name === 'string' && /^datacore-[\d_-]+\.tgz$/.test(name);
const isCommit = (head) => typeof head === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head);

export function snapshotAt(backup) {
  const match = /^datacore-(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})\.tgz$/.exec(backup || '');
  if (!match) return null;
  const [, day, hour, minute, second] = match;
  const value = `${day}T${hour}:${minute}:${second}`;
  const probe = new Date(`${value}Z`);
  return Number.isNaN(+probe) || probe.toISOString().slice(0, 19) !== value ? null : value;
}

function restoreTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  if (Number.isNaN(Date.parse(value))) return null;
  const timestamp = new Date(value).toISOString();
  return timestamp.slice(0, 19) === value.slice(0, 19) ? timestamp : null;
}

export function developmentMetadata(run, code = {}) {
  const backup = isBackup(run.backup) ? run.backup : null;
  return {
    mode: 'development',
    origin: `http://localhost:${run.apiPort}`,
    data: { backup, snapshotAt: snapshotAt(backup), restoredAt: restoreTimestamp(run.restoredAt) },
    code: {
      branch: typeof code.branch === 'string' && /^[^\p{C}]{1,255}$/u.test(code.branch) ? code.branch : null,
      head: isCommit(code.head) ? code.head : null,
      dirty: typeof code.dirty === 'boolean' ? code.dirty : null,
      builtAt: restoreTimestamp(code.builtAt),
    },
  };
}

function assertDevelopmentPorts(run) {
  if (run.apiPort !== DEVELOPMENT_PORTS.apiPort || run.mongoPort !== DEVELOPMENT_PORTS.mongoPort) bad('паспорт не соответствует портам разработки 3102 и 27118');
}
/** Свидетельство сохранности: относительные имена, пустые каталоги и SHA-256; ссылки запрещены. */
export function uploadsManifest(root) {
  const result = {};
  function walk(dir, prefix = '') {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), key = prefix + name, stat = fs.lstatSync(file);
      if (stat.isDirectory()) { result[key + '/'] = 'directory'; walk(file, key + '/'); }
      else if (stat.isFile()) result[key] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      else bad('uploads содержит ссылку или специальный файл; пересоздание запрещено');
    }
  }
  walk(root); return result;
}
export function createNightStand({ docker, sh, root, composeFile, nightDir, backupDir, inventoryFn = (run) => dockerInventory(run, docker), portFreeFn = portFree, healthFn = async (run) => { try { return (await fetch(`http://127.0.0.1:${run.apiPort}/api/health/ready`, { redirect: 'error', signal: AbortSignal.timeout(5000) })).status === 200; } catch { return false; } }, sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)), bootFn, buildCode = () => ({}) } = {}) {
  const currentFile = path.join(nightDir, 'current-stand.json');
  const dir = (run) => path.join(nightDir, 'stands', assertRun(run).id);
  const save = (run) => { fs.mkdirSync(dir(run), { recursive: true }); fs.writeFileSync(path.join(dir(run), 'run.json'), JSON.stringify(run, null, 2) + '\n'); };
  const current = () => {
    if (!fs.existsSync(currentFile)) return null;
    try {
      const pointer = assertRun(JSON.parse(fs.readFileSync(currentFile, 'utf8')));
      const run = assertRun(JSON.parse(fs.readFileSync(path.join(dir(pointer), 'run.json'), 'utf8')));
      if (run.id !== pointer.id || run.apiPort !== pointer.apiPort || run.mongoPort !== pointer.mongoPort) bad('паспорта указывают на разные стенды');
      return run;
    }
    catch { bad('паспорт ручного стенда повреждён; legacy/неизвестный стенд не меняю'); }
  };
  const metadataFile = (run) => path.join(dir(run), 'development.json');
  const latestBackup = () => fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir, { withFileTypes: true }).filter((file) => file.isFile() && isBackup(file.name)).map((file) => file.name).sort().at(-1) || null
    : null;
  function writeMetadata(run, code) {
    const file = metadataFile(run);
    if (!fs.existsSync(file)) fs.writeFileSync(file, '{}\n', { flag: 'wx' });
    if (!fs.lstatSync(file).isFile()) bad('файл метаданных разработки не является обычным файлом');
    // Привязка Docker держит inode файла. Обновляем его на месте после успешной сборки.
    fs.writeFileSync(file, JSON.stringify(developmentMetadata(run, code)) + '\n');
  }
  function credentials(run, fresh = false) {
    const file = path.join(dir(run), 'stand.env');
    if (fresh) {
      const e = Object.fromEntries(secretKeys.map(([key, bytes]) => [key, crypto.randomBytes(bytes).toString('hex')]));
      fs.writeFileSync(file, Object.entries(e).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
      return e;
    }
    const e = Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((l) => l.split('=')));
    if (secretKeys.some(([key, bytes]) => !new RegExp(`^[a-f0-9]{${bytes * 2}}$`).test(e[key] || ''))) bad('секреты своего стенда неполны');
    return e;
  }
  const inventory = (run, options) => assertOwned(run, inventoryFn(run), options);
  function command(run, args, options) { inventory(run); return docker(args, options); }
  function compose(run, args, src, { capture = false } = {}) {
    inventory(run);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(MONGO|COMPOSE|NIGHT|DC_PROD|CONTROL_)/i.test(key)));
    Object.assign(env, credentials(run), { NIGHT_SRC: src.replace(/\\/g, '/'), NIGHT_DEVELOPMENT_METADATA: metadataFile(run).replace(/\\/g, '/'), NIGHT_PROJECT: run.project, NIGHT_RUN_ID: run.id, NIGHT_DB: run.db, NIGHT_API_PORT: String(run.apiPort), NIGHT_MONGO_PORT: String(run.mongoPort), NIGHT_ADMIN_USERNAME: run.adminUsername || 'admin' });
    const r = docker(['compose', '--env-file', path.join(dir(run), 'stand.env'), '--project-directory', dir(run), '-p', run.project, '-f', composeFile, ...args], { env });
    // Даже неуспешный up мог создать часть ресурсов. Фиксируем только проверенные labels после пустого preflight.
    if (capture) { captureCreated(run, inventoryFn(run)); save(run); }
    else inventory(run);
    return r;
  }
  const evalMongo = (run, script) => command(run, ['exec', '-i', `${run.project}-mongo`, 'sh', '-c', 'mongo --quiet -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin'], { input: script });
  async function wait(label, fn, ctx, tries = 60) {
    for (let i = 0; i < tries; i++) { if (await fn()) return; await sleepFn(2000); }
    bad('таймаут: ' + label);
  }
  function checked(result, label, ctx) { ctx.log(result.out || ''); if (result.code !== 0) bad(label + ': ' + String(result.out || result.error?.message || 'сбой инструмента').trim().slice(-160)); return result; }
  async function boot(run, src, ctx) {
    const bk = latestBackup(); if (!bk) bad('нет архива datacore-*.tgz в папке копий');
    checked(compose(run, ['up', '-d', '--wait', 'mongo'], src, { capture: true }), 'Mongo не поднялся', ctx);
    await wait('инициализация Mongo', () => /init process complete/.test(command(run, ['logs', `${run.project}-mongo`]).out), ctx);
    await wait('replica set rs0', () => {
      checked(evalMongo(run, "var s;try{s=rs.status()}catch(e){s=e}if(s.code===94){rs.initiate({_id:'rs0',members:[{_id:0,host:'mongo:27017'}]})}"), 'replica set', ctx);
      return /true/.test(evalMongo(run, 'print(db.isMaster().ismaster)').out);
    }, ctx, 40);
    // Восстановление допускается только в пустую новую БД. Неудачный импорт никогда не повторяется поверх данных.
    const empty = checked(evalMongo(run, `print(db.getSiblingDB('${run.db}').getCollectionNames().length===0)`), 'проверка пустой БД', ctx);
    if (empty.stdout?.trim() !== 'true') bad('БД не пуста или результат проверки неизвестен; импорт запрещён');
    const ex = path.join(dir(run), 'restore'); fs.mkdirSync(ex, { recursive: false });
    try {
      checked(sh('tar', ['-xz'], { cwd: ex, input: fs.readFileSync(path.join(backupDir, bk)) }), 'распаковка копии', ctx);
      const top = fs.readdirSync(ex).find((n) => fs.existsSync(path.join(ex, n, 'datacore'))); if (!top) bad('в копии нет datacore');
      checked(command(run, ['cp', path.join(ex, top, 'datacore'), `${run.project}-mongo:/tmp/source-dump`]), 'копирование dump', ctx);
      checked(command(run, ['exec', `${run.project}-mongo`, 'sh', '-c', `mongorestore --quiet --stopOnError -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db ${run.db} /tmp/source-dump`]), 'импорт копии', ctx);
    } finally { fs.rmSync(ex, { recursive: true, force: true }); }
    const bootstrap = checked(evalMongo(run, `var d=db.getSiblingDB('${run.db}');var u=d.users.findOne({isOwner:true},{username:1})||d.users.findOne({role:'admin'},{username:1});print(JSON.stringify({username:u?u.username:null,collections:d.getCollectionNames().length}))`), 'проверка восстановленной копии', ctx);
    let restored; try { restored = JSON.parse(bootstrap.stdout?.trim() || ''); } catch { bad('результат restore неизвестен'); }
    if (restored.collections < 1 || typeof restored.username !== 'string' || !/^[\p{L}\p{N}_.@+-]{1,128}$/u.test(restored.username)) bad('restore не подтвердил коллекции и bootstrap');
    run.adminUsername = restored.username; run.backup = bk; run.restoredAt = new Date().toISOString(); save(run); // из какой копии база — тестировщик сверяет со свежей
    const e = credentials(run);
    checked(evalMongo(run, `db.getSiblingDB('admin').createUser({user:'dcnight',pwd:'${e.NIGHT_APP_PW}',roles:[{role:'readWrite',db:'${run.db}'}]})`), 'пользователь стенда', ctx);
    writeMetadata(run);
    const code = buildCode(src);
    checked(compose(run, ['up', '-d', '--build', 'proxy'], src, { capture: true }), 'backend/шлюз не поднялись', ctx);
    await wait('backend health', () => healthFn(run), ctx);
    const h = checked(command(run, ['exec', '-e', `PW=${e.NIGHT_QA_PW}`, `${run.project}-backend`, 'node', '-e', "console.log(require('bcryptjs').hashSync(process.env.PW,10))"]), 'хеш qa', ctx);
    if (!/^\$2[aby]\$/.test(h.stdout?.trim() || '')) bad('не получил хеш qa');
    checked(evalMongo(run, `db.getSiblingDB('${run.db}').users.updateOne({username:'qa'},{$set:{displayName:'QA night',passwordHash:'${h.stdout.trim()}',role:'admin',permissions:[],isActive:true,isOwner:false,refreshTokenVersion:0,updatedAt:new Date()},$setOnInsert:{createdAt:new Date()}},{upsert:true})`), 'пользователь qa', ctx);
    fs.writeFileSync(path.join(dir(run), 'qa-login.txt'), e.NIGHT_QA_PW, { mode: 0o600 });
    writeMetadata(run, { ...code, builtAt: new Date().toISOString() });
  }
  function down(ctx, run = current()) {
    if (!run) bad('нет паспорта своего стенда; legacy dcnight не останавливаю');
    const r = stopOwned(run, inventory(run), docker); checked(r, 'остановка не удалась', ctx);
    ctx.say('Стенд остановлен. База, volumes и сеть сохранены: ' + run.project);
    return 0;
  }
  function retire(ctx, run) {
    assertRun(run);
    if (current()?.id === run.id || [run.apiPort, run.mongoPort].some((p) => Object.values(DEVELOPMENT_PORTS).includes(p))) bad('ручной стенд нельзя автоматически утилизировать');
    down(ctx, run);
    const snapshot = inventory(run);
    // Записываем доказательства до удаления контейнеров, секреты остаются в stand.env, данные — в volumes.
    const file = path.join(dir(run), 'network-retirement.json');
    fs.writeFileSync(file, JSON.stringify({ state: 'planned', at: new Date().toISOString(), snapshot }, null, 2), { mode: 0o600 });
    const retainedVolumes = retireOwned(run, snapshot, docker);
    const after = inventory(run);
    if (after.containers.length || after.networks.length || retainedVolumes.some((name) => !after.volumes.some((v) => v.name === name))) bad('retire: сохранность томов/освобождение сетей не подтверждены');
    fs.writeFileSync(file, JSON.stringify({ state: 'complete', at: new Date().toISOString(), snapshot, retainedVolumes }, null, 2), { mode: 0o600 });
    ctx.say('Временные контейнеры и сети освобождены; все тома, данные и доказательства сохранены: ' + run.project);
    return 0;
  }
  async function up(ctx, src = root, supplied = null, ports = {}) {
    let run = supplied || current();
    if (run && !supplied) {
      inventory(run);
      if (!run.initialized) bad('незавершённый стенд: повторный импорт/пересоздание запрещены');
      checked(compose(run, ['start'], src), 'запуск сохранённого стенда', ctx);
      await wait('backend health', () => healthFn(run), ctx);
      ctx.say(`Стенд запущен с сохранённой базой: http://localhost:${run.apiPort}/app/`);
      return 0;
    }
    run ||= newStandRun(ports); // свой порт — второй стенд рядом с занятым 3102 (ИИ-тестировщик в отдельном worktree)
    inventory(run, { fresh: true });
    for (const p of [run.apiPort, run.mongoPort]) if (!(await portFreeFn(p))) bad(`порт ${p} занят; существующий стенд не меняю`);
    if (fs.existsSync(dir(run))) bad('ID запуска уже использован');
    if (!bootFn && !latestBackup()) bad('нет архива datacore-*.tgz в папке копий');
    save(run); credentials(run, true); writeMetadata(run);
    if (!supplied) fs.writeFileSync(currentFile, JSON.stringify(run) + '\n', { flag: 'wx' });
    try {
      await (bootFn || boot)(run, src, ctx, { compose, command, evalMongo });
      inventory(run); run.initialized = true; save(run);
      ctx.say(`Новый стенд: ${run.project} · БД ${run.db} · http://localhost:${run.apiPort}/app/`);
      return 0;
    } catch (error) {
      try { down(ctx, run); } catch (cleanupError) { ctx.say('Cleanup отказан, ресурсы сохранены: ' + cleanupError.message); }
      throw error;
    }
  }
  async function refresh(ctx, src = root) {
    const run = current(); if (!run || !run.initialized) bad('нет готового собственного стенда');
    // оборванная пересборка (закрыли окно, перезагрузка) могла оставить новый контейнер этого же запуска вне паспорта:
    // метки dc.night.run/project/БД — только наши, проверяет captureCreated; принять его в паспорт, чужое по-прежнему — отказ
    captureCreated(run, inventoryFn(run)); save(run);
    const before = inventory(run);
    const backend = before.containers.find(c => c.service === 'backend');
    if (!backend) bad('backend отсутствует; сохранность uploads не подтверждена');
    const mounted = backend.mounts?.some(m => m.name === `${run.project}_uploads` && m.destination === '/app/uploads');
    let migration = run.uploadsMigration;
    if (migration && (!/^uploads-[a-f0-9]{24}$/.test(migration.folder || '') || !['saved', 'verified'].includes(migration.state))) bad('повреждён журнал миграции uploads');
    if (!mounted && migration?.state === 'verified') bad('ранее сохранённый том uploads отключён; автоматическое пересоздание запрещено');
    if (!mounted && !migration) {
      if (before.volumes.some(v => v.name === `${run.project}_uploads`)) bad('uploads volume уже существует без журнала миграции; не перезаписываю');
      // Даже остановленный контейнер допускает docker cp. Ошибка копирования — запрет recreate.
      if (backend.running) checked(command(run, ['container', 'stop', backend.id]), 'остановка backend для сохранения uploads', ctx);
      const folder = `uploads-${crypto.randomBytes(12).toString('hex')}`;
      const backup = path.join(dir(run), folder); fs.mkdirSync(backup);
      checked(command(run, ['cp', `${backend.id}:/app/uploads/.`, backup]), 'резервная копия uploads; backend не пересоздан', ctx);
      const manifest = uploadsManifest(backup);
      fs.writeFileSync(path.join(dir(run), folder + '.json'), JSON.stringify(manifest), { flag: 'wx' });
      migration = run.uploadsMigration = { folder, state: 'saved' }; save(run);
      ctx.say('Uploads сохранены перед пересозданием: ' + backup);
    }
    // Docker после перезапуска оставляет Mongo остановленным. Поднимаем его перед backend.
    checked(compose(run, ['up', '-d', '--wait', 'mongo'], src), 'Mongo стенда не поднялся', ctx);
    writeMetadata(run);
    const code = buildCode(src);
    if (migration?.state === 'saved') {
      const backup = path.join(dir(run), migration.folder);
      const manifest = JSON.parse(fs.readFileSync(backup + '.json', 'utf8'));
      if (JSON.stringify(uploadsManifest(backup)) !== JSON.stringify(manifest)) bad('резервная копия uploads изменена; пересоздание запрещено');
      // У compose create нет --no-deps. up --no-start создаёт только backend без запуска зависимостей.
      checked(compose(run, ['up', '--no-start', '--no-deps', '--build', 'backend'], src, { capture: true }), 'создание backend с uploads', ctx);
      const target = inventory(run).containers.find(c => c.service === 'backend');
      if (!target || target.running || !target.mounts?.some(m => m.name === `${run.project}_uploads` && m.destination === '/app/uploads')) bad('новый backend не подтверждён остановленным с uploads');
      checked(command(run, ['cp', backup + '/.', `${target.id}:/app/uploads`]), 'восстановление uploads', ctx);
      const verify = path.join(dir(run), `uploads-verify-${crypto.randomBytes(12).toString('hex')}`); fs.mkdirSync(verify);
      checked(command(run, ['cp', `${target.id}:/app/uploads/.`, verify]), 'контрольная копия uploads', ctx);
      const actual = uploadsManifest(verify);
      if (Object.entries(manifest).some(([name, hash]) => actual[name] !== hash)) bad('файлы uploads не совпали; backend не запускаю');
      migration.state = 'verified'; save(run);
      checked(compose(run, ['start', 'backend'], src), 'старт backend после сохранения uploads', ctx);
    } else checked(compose(run, ['up', '-d', '--no-deps', '--build', 'backend'], src, { capture: true }), 'пересборка backend', ctx);
    checked(compose(run, ['up', '-d', 'proxy'], src), 'шлюз стенда не поднялся', ctx);
    await wait('backend health', () => healthFn(run), ctx);
    writeMetadata(run, { ...code, builtAt: new Date().toISOString() });
    return 0;
  }
  /**
   * Новый стенд из самой свежей копии на ПК на том же адресе. Старый стенд только останавливается и откладывается
   * (паспорт → retired.json) — данные не удаляются; место освобождает кнопка «Docker: очистить этот ПК».
   */
  async function renew(ctx) {
    const old = current();
    if (old) {
      try { down(ctx, old); } catch (e) { ctx.say('Старый стенд не остановлен: ' + e.message); throw e; }
      fs.renameSync(currentFile, path.join(dir(old), 'retired.json'));
      ctx.say('Старый стенд отложен (данные не удалены): ' + old.project);
    }
    try {
      const code = await up(ctx, root, null, old ? { apiPort: old.apiPort, mongoPort: old.mongoPort } : {});
      // новый стенд работает — пустые сети отложенного убрать (данных в них нет); иначе сети копятся и у Docker кончаются адреса
      if (old) for (const n of [`${old.project}_default`, `${old.project}_access`]) docker(['network', 'rm', n]);
      return code;
    } catch (error) {
      // новый не собрался (2026-11-10: у Docker кончились адреса сетей) — отложить его и вернуть прежний стенд
      const fresh = current();
      if (fresh && fresh.id !== old?.id) fs.renameSync(currentFile, path.join(dir(fresh), 'retired.json'));
      if (old) {
        fs.renameSync(path.join(dir(old), 'retired.json'), currentFile);
        ctx.say('Новый стенд не собрался — вернул прежний: ' + old.project);
        try { await up(ctx); } catch (e) { ctx.say('Прежний стенд не запустился: ' + e.message); }
      }
      throw error;
    }
  }
  /** Из какой копии база стенда и какая копия на ПК самая свежая (для тестировщика). */
  function info() {
    const run = current();
    const latest = latestBackup();
    let dataAt = run?.restoredAt ? Date.parse(run.restoredAt) : null;
    if (run && !dataAt) { // стенд создан до этой записи — дата создания его Mongo
      const r = docker(['inspect', '-f', '{{.Created}}', `${run.project}-mongo`]);
      dataAt = r.code === 0 ? Date.parse(String(r.stdout || r.out).trim()) || null : null;
    }
    return { run, backup: run?.backup || null, dataAt, latest, latestAt: latest ? fs.statSync(path.join(backupDir, latest)).mtimeMs : null };
  }
  async function status(ctx) {
    const run = current();
    if (!run) { ctx.say('Собственный night стенд не создан. Legacy dcnight не управляется.'); return 1; }
    const s = inventory(run); // только чтение, не создаёт env и не обращается к production
    for (const c of s.containers) ctx.say(`${c.name}: ${c.running ? 'запущен' : 'остановлен'}`);
    ctx.say(`Project ${run.project} · БД ${run.db} · найдено контейнеров: ${s.containers.length}, томов: ${s.volumes.length}`);
    return s.containers.some((c) => c.running) ? 0 : 1;
  }
  /** Готовый собственный стенд с проверенными метками владельца (только чтение Docker); иначе — отказ. */
  function owned() {
    const run = current();
    if (!run || !run.initialized) bad('нет готового собственного стенда в этом checkout');
    const s = inventory(run);
    if (!s.containers.some((c) => c.service === 'backend' && c.running)) bad('backend собственного стенда не запущен');
    return run;
  }

  function developmentSnapshot(run, options) {
    assertDevelopmentPorts(run);
    if (run.initialized !== true) bad('нет готовой копии данных разработки');
    const snapshot = inventory(run, options);
    const { containers } = snapshot;
    if (!['mongo', 'backend', 'proxy'].every((service) => containers.some((c) => c.service === service))) bad('не подтверждены Mongo, backend и шлюз существующей копии');
    return snapshot;
  }

  async function prepareDevelopment(ctx) {
    const run = current();
    if (!run) return up(ctx);
    developmentSnapshot(run, { capture: true });
    return refresh(ctx);
  }

  function developmentOwned({ requireMetadata = false } = {}) {
    const run = current();
    if (!run) bad('копия разработки в этой папке не создана');
    const snapshot = developmentSnapshot(run);
    const backend = snapshot.containers.find((c) => c.service === 'backend');
    if (!['mongo', 'backend', 'proxy'].every((s) => snapshot.containers.some((c) => c.service === s && c.running))) bad('копия разработки остановлена');
    if (!requireMetadata) return developmentMetadata(run);
    if (!backend.mounts?.some((m) => m.destination === DEVELOPMENT_METADATA_TARGET && m.readOnly)) bad('файл метаданных разработки не подключён');
    let code;
    try { code = JSON.parse(fs.readFileSync(metadataFile(run), 'utf8')).code; }
    catch { bad('метаданные сборки не читаются'); }
    const metadata = developmentMetadata(run, code || {});
    if (!metadata.code.builtAt) bad('успешная сборка разработки не подтверждена');
    return metadata;
  }
  function prepareDevelopmentLogin(ctx) {
    developmentOwned({ requireMetadata: true });
    const run = current();
    const hash = checked(command(run, ['exec', '-e', `PW=${DEVELOPMENT_LOGIN.password}`, `${run.project}-backend`, 'node', '-e', "console.log(require('bcryptjs').hashSync(process.env.PW,10))"]), 'пароль локальной разработки', ctx).stdout?.trim();
    if (!/^\$2[aby]\$/.test(hash || '')) bad('не получен хеш локального пароля');
    const updated = checked(evalMongo(run, `var d=db.getSiblingDB('${run.db}');d.users.updateOne({username:'qa'},{$set:{displayName:'Локальная разработка',passwordHash:'${hash}',role:'admin',permissions:[],isActive:true,isOwner:false,refreshTokenVersion:0,updatedAt:new Date()},$setOnInsert:{createdAt:new Date()}},{upsert:true});print(d.users.findOne({username:'qa',passwordHash:'${hash}',isActive:true,role:'admin'})!==null)`), 'учётная запись локальной разработки', ctx);
    if (updated.stdout?.trim() !== 'true') bad('локальная учётная запись не подтверждена');
    fs.writeFileSync(path.join(dir(run), 'qa-login.txt'), DEVELOPMENT_LOGIN.password, { mode: 0o600 });
    return DEVELOPMENT_LOGIN;
  }
  return { up, down, retire, refresh, renew, info, status, owned, prepareDevelopment, prepareDevelopmentLogin, developmentOwned, latestBackup, credentials, current, runDir: dir, compose, inventory };
}
