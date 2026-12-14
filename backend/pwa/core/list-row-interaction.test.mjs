import test from 'node:test';
import assert from 'node:assert/strict';
import { productionRowInteraction, usesProductionRowKeys } from './list-row-interaction.js';

function setup(enabled = true) {
  let opened = 0;
  let prevented = 0;
  const attrs = productionRowInteraction(enabled, () => { opened++; });
  const row = { closest: () => null, click: () => attrs.onclick({ target: row }) };
  const key = (name, options = {}) => attrs.onkeydown({
    currentTarget: row, target: row, key: name, preventDefault: () => { prevented++; }, ...options,
  });
  return { attrs, row, key, read: () => ({ opened, prevented }) };
}

test('C121: клавиатура включена только для трёх производственных списков', () => {
  for (const viewKey of ['salesorders', 'design', 'work']) assert.equal(usesProductionRowKeys({ viewKey }), true);
  for (const viewKey of ['partners', 'stock', undefined]) assert.equal(usesProductionRowKeys({ viewKey }), false);
  const x = setup(false);
  assert.deepEqual(Object.keys(x.attrs), ['onclick']);
  x.row.click();
  assert.deepEqual(x.read(), { opened: 1, prevented: 0 });
});

test('C121: Enter и пробел открывают строку один раз, удержание не прокручивает её', () => {
  const x = setup();
  assert.equal(x.attrs.tabindex, '0');
  x.key('Enter');
  x.key(' ');
  x.key(' ', { repeat: true });
  assert.deepEqual(x.read(), { opened: 2, prevented: 3 });
});

test('C121: вложенные действия, стрелки и модификаторы не открывают строку', () => {
  const x = setup();
  const control = { closest: () => ({}) };
  x.attrs.onclick({ target: control });
  for (const key of ['Enter', ' ']) x.key(key, { target: control });
  for (const key of ['Tab', 'ArrowDown', 'Escape']) x.key(key);
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'defaultPrevented']) x.key('Enter', { [key]: true });
  assert.deepEqual(x.read(), { opened: 0, prevented: 0 });
});
