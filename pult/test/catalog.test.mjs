// Каталог совпадает с проектом, опасные кнопки защищены, справка не отстала.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as catalog from '../catalog.mjs';
import { auditCatalog, auditProblems } from '../audit.mjs';
import { adviceFor, buildRun, childEnv, listProdScripts, maskSecrets, missingNeeds, validateParams } from '../dispatch.mjs';
import { DOC_FILE, renderDoc } from '../gen-docs.mjs';

const { COMMANDS, SECTIONS, RISKS, ADVICE } = catalog;
const work = { bash: 'C:\\Git\\bin\\bash.exe', gitRoot: 'C:\\Git', docker: 'docker', route: 'work', home: 'C:\\Users\\U' };

test('каталог совпадает со скриптами проекта', () => {
  assert.deepEqual(auditProblems(auditCatalog(catalog)), []);
});

test('справка собрана из текущего каталога', () => {
  const now = fs.readFileSync(DOC_FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(now, renderDoc(), 'запустите: node pult/gen-docs.mjs');
});

test('стенды: у каждой карточки есть команды запуска и остановки', () => {
  for (const w of catalog.SWITCHES) for (const id of [w.start, w.stop]) assert.ok(COMMANDS.some((c) => c.id === id && c.hidden), id);
});

test('остановка Старожила представлена один раз, остановку тестировщика показывает его карточка', () => {
  const stop = COMMANDS.filter(c => c.run?.node?.join(' ') === 'tools/starozhil/run.mjs --stop');
  assert.deepEqual(stop.map(c => c.id), ['sz-off']);
  const tester = COMMANDS.find(c => c.id === 'ait-stop');
  assert.equal(tester?.hidden, true);
  assert.deepEqual(tester?.run.node, ['tools/ai-tester/run.mjs', '--stop']);
});

test('записи каталога заполнены', () => {
  const ids = COMMANDS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'повтор id');
  for (const c of COMMANDS) {
    assert.ok(c.title && c.hint && c.time, `${c.id}: нет title, hint или time`);
    assert.ok(RISKS[c.risk], `${c.id}: неизвестный risk`);
    assert.ok(SECTIONS.some((s) => s.id === c.section), `${c.id}: неизвестный раздел`);
  }
});

test('запись на сайт всегда с подтверждением, опасное — со словом', () => {
  for (const c of COMMANDS) {
    if (c.risk === 'prod-write' || c.risk === 'danger') assert.ok(c.confirm, `${c.id}: нет confirm`);
    if (c.risk === 'danger') assert.ok(c.word, `${c.id}: нет word`);
  }
});

test('выкладка и команды на сервере не помечены как чтение, кроме явного списка', () => {
  for (const c of COMMANDS) {
    if (c.run.deploy) assert.notEqual(c.risk, 'read', c.id);
    if (c.run.vm && c.risk === 'read') assert.fail(`${c.id}: vm+read больше нет в пульте администратора`);
    if (JSON.stringify(c.run).includes('--apply')) assert.ok(['danger', 'prod-write'].includes(c.risk) && c.confirm, c.id);
  }
});

test('на кнопках нет --wipe, удаления таблиц и архива без пароля', () => {
  const all = JSON.stringify(COMMANDS.map((c) => c.run));
  for (const bad of ['--wipe', '--drop-archive', 'dropDatabase', 'make-kit', 'rm -rf']) assert.ok(!all.includes(bad), bad);
});

test('в списке скриптов только с режимом плана и без drop-', () => {
  const list = listProdScripts();
  assert.ok(list.length > 10);
  assert.ok(!list.some((n) => n.startsWith('drop-')));
  assert.ok(list.includes('products-fill-defaults'));
  assert.ok(!list.includes('mongo-create-appuser'), 'скрипт без --apply записал бы сразу');
});

test('параметр — только значение из списка', () => {
  const cmd = COMMANDS.find((c) => c.id === 'day-errors');
  assert.deepEqual(validateParams(cmd, {}), { hours: '24' });
  assert.deepEqual(validateParams(cmd, { hours: '2' }, []), { hours: '2' });
  assert.throws(() => validateParams(cmd, { hours: '1; reboot' }));
  assert.throws(() => validateParams(cmd, { hours: '24', extra: 1 }));
});

test('выкладка идёт по пути этого ПК', () => {
  const cmd = COMMANDS.find((c) => c.id === 'deploy-release');
  assert.deepEqual(buildRun(cmd, {}, work).args, ['remote-access/deploy.sh']);
  assert.deepEqual(buildRun(cmd, {}, { ...work, route: 'home' }).args, ['deploy/synology/release.sh']);
});

test('скрипт со своим входом на сервер получает способ этого ПК', () => {
  const cmd = COMMANDS.find((c) => c.id === 'setup-backup');
  const env = buildRun(cmd, {}, work).env;
  assert.equal(env.VM, 'datacore-vm');
  assert.ok(env.KEY.endsWith('datacore_work'));
  assert.equal(buildRun(cmd, {}, { ...work, route: 'home' }).env, undefined);
});

test('скрипты с адресом сервера внутри помечены vmEnv', () => {
  for (const c of COMMANDS) {
    const script = c.run.bash?.[0];
    if (!script || !fs.existsSync(script)) continue;
    const text = fs.readFileSync(script, 'utf8');
    if (/VM:-tiit@/.test(text)) assert.ok(c.run.vmEnv, `${c.id}: нет vmEnv`);
  }
});

test('вход на сервер по способу этого ПК', () => {
  const cmd = COMMANDS.find((c) => c.id === 'prod-drill');
  const atWork = buildRun(cmd, {}, work);
  assert.ok(atWork.file.endsWith('ssh.exe'));
  assert.equal(atWork.args.at(-2), 'datacore-vm');
  assert.match(atWork.args.at(-1), /restore-drill/);
  assert.equal(buildRun(cmd, {}, { ...work, route: 'home' }).args.at(-2), 'tiit@192.168.1.52');
});

test('нет нужного на ПК — кнопка объясняет почему', () => {
  for (const id of ['deploy-release', 'setup-backup', 'setup-pull-task', 'sportin-version', 'sportin-copy', 'setup-refresh-task']) {
    const cmd = COMMANDS.find((c) => c.id === id);
    assert.match(missingNeeds(cmd, work)[0], /Sportin/);
    assert.match(missingNeeds(cmd, { ...work, route: 'home' })[0], /Sportin/);
    assert.match(missingNeeds(cmd, { ...work, route: null })[0], /Sportin/);
  }
});

test('Git Bash раньше System32 в PATH', () => {
  const env = childEnv(work, { Path: 'C:\\Windows\\System32' });
  // путь склеивает path.join текущей системы: на Windows «C:\\Git\\bin;», на Linux «C:\\Git/bin:»
  assert.ok(env.Path.startsWith(path.join(work.gitRoot, 'bin') + path.delimiter));
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
});

test('секреты закрываются маской', () => {
  const cases = [
    ['ключ kppd_abc123DEF конец', 'ключ kppd_*** конец'],
    ['ADMIN_PASSWORD=qwerty', 'ADMIN_PASSWORD=***'],
    ['"cookie":"__Host-device=abc; b=c","x":1', '"cookie":***,"x":1'],
    ['set-cookie: sid=abc', 'set-cookie: ***'],
    ['Authorization: Bearer abc.def', 'Authorization: Bearer ***'],
    ['mongodb://root:s3cr3t@mongo:27017/x', 'mongodb://root:***@mongo:27017/x'],
    ['eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abcdefgh', '***jwt***'],
  ];
  for (const [src, want] of cases) assert.equal(maskSecrets(src), want);
  assert.equal(maskSecrets('обычная строка: версия 1.2'), 'обычная строка: версия 1.2');
});

test('подсказка к реальному отказу ворот', () => {
  const said = adviceFor('ВОРОТА: СТОП — есть незакоммиченные изменения в backend/deploy — сначала коммит', ADVICE);
  assert.equal(said.length, 1);
  assert.match(said[0], /ИИ закоммитить|коммит/);
});

test('прежние изменяющие команды Sportin закрыты, вне автозапуска и с честным риском', async () => {
  const { SCHEDULE } = await import('../catalog.mjs');
  const ids = ['sportin-version', 'sportin-copy', 'sportin-backup', 'sportin-drill', 'sportin-smb', 'setup-refresh-task'];
  for (const id of ids) {
    const command = COMMANDS.find((c) => c.id === id);
    assert.equal(command.risk, 'prod-write', id);
    assert.match(missingNeeds(command, work)[0], /Sportin/, id);
    assert.ok(!SCHEDULE.some((rule) => rule.id === id), id);
  }
  const doctor = COMMANDS.find((c) => c.id === 'prod-doctor');
  assert.match(doctor.hint, /API публичного сайта.*Кэш Docker и журнал.*Дома.*Sportin/);
});
