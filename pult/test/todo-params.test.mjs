import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { advise, runKey, todoDone } from '../advisor.mjs';
import { COMMANDS } from '../catalog.mjs';

const TODO = JSON.parse(readFileSync(new URL('../todo.json', import.meta.url), 'utf8'));

test('пункт дел с params: в совете есть params, закрывается только своим ключом', () => {
  const t = { id: 'a', added: '2026-10-31', cmd: 'day-errors', params: { hours: '24' } };
  const other = { [runKey('day-errors', { hours: '2' })]: { at: Date.now(), code: 0 }, 'day-errors': { at: Date.now(), code: 0 } };
  assert.equal(todoDone(t, other), false);
  assert.equal(todoDone(t, { [runKey('day-errors', { hours: '24' })]: { at: Date.now(), code: 0 } }), true);
});

test('todo.json: команда пункта есть в каталоге; select-параметры заполнены', () => {
  for (const t of TODO) {
    if (!t.cmd) continue;
    const c = COMMANDS.find((x) => x.id === t.cmd);
    assert.ok(c, `${t.id}: нет команды ${t.cmd} в каталоге пульта администратора`);
    for (const p of c.params || []) {
      if (p.type !== 'select') continue;
      assert.ok(t.params?.[p.name] != null && t.params[p.name] !== '', `${t.id}: нет params.${p.name}`);
    }
  }
});

test('совет передаёт params пункта в интерфейс', () => {
  const s = { site: true, route: 'vps' };
  const { items } = advise(s, {}, COMMANDS, Date.now(), [{ id: 'x', added: '2026-10-31', cmd: 'day-errors', params: { hours: '72' }, title: 't', why: 'w' }]);
  assert.deepEqual(items.find((i) => i.todo === 'x')?.params, { hours: '72' });
});

test('параметр часов — только из списка', async () => {
  const { validateParams } = await import('../dispatch.mjs');
  const cmd = COMMANDS.find((c) => c.id === 'day-errors');
  assert.throws(() => validateParams(cmd, { hours: '999' }), /Недопустимое/);
  assert.deepEqual(validateParams(cmd, { hours: '24' }), { hours: '24' });
});

test('todo.json: время постановки не в будущем — иначе пункт никогда не закроется запуском', () => {
  for (const t of TODO) assert.ok(Date.parse(t.added) <= Date.now(), `${t.id}: added ${t.added} в будущем`);
});

test('C241: сверка канона остаётся ручным шагом перед загрузкой вида 1069', () => {
  const updateId = 'c241-net10-update-rule';
  const pictureId = 'c236-ready-model-1069';
  const matches = TODO.filter(t => t.id === updateId);
  assert.equal(matches.length, 1);
  const [update] = matches;
  const picture = TODO[TODO.indexOf(update) + 1];
  assert.equal(update.link, 'https://kppdf-crm.ru/db/app/ilogic/passport-images.iLogicVb');
  assert.equal(update.manual, true);
  assert.equal(update.cmd, undefined);
  assert.equal(picture?.id, pictureId);
  assert.equal(picture.after, updateId);
  assert.equal(TODO.filter(t => t.id === pictureId).length, 1);
  assert.match(update.why, /краткого или полного паспорта/);
  assert.match(update.why, /сравните с правилом, выбранным в Inventor/);
  assert.match(update.why, /контрольной сумме согласованной версии/);
  assert.match(update.why, /свою версию правила отдельной копией/);
  assert.match(update.why, /как отдельное тестовое правило/);
  assert.match(update.why, /два отдельных вопроса о записи габаритов и массы/);
  assert.doesNotMatch(update.why, /достаточно AddReference/i);

  const state = { site: true, route: 'vps' };
  const chain = runs => advise(state, runs, [], Date.now(), TODO).items
    .filter(i => i.todo === updateId || i.todo === pictureId);
  assert.deepEqual(chain({}).map(i => i.todo), [updateId]);
  assert.equal(chain({})[0].cmd, undefined);
  assert.equal(chain({})[0].link, true);
  assert.deepEqual(chain({ ['todo:' + updateId]: { at: Date.now() } }).map(i => i.todo), [pictureId]);
});
