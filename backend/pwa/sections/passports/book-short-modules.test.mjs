import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./book-modules.js', import.meta.url), 'utf8')
  .replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');
const { visibleShortModules, shortModuleBlocks } = vm.runInNewContext(source + '\n({ visibleShortModules, shortModuleBlocks });', {
  h: (tag, props, ...children) => ({ tag, props, children }),
  photoUrl: value => value ? '/db' + value : null,
});
const a = { name: 'Одинаковое имя', dims: '37 м', qty: 1, photoId: 'aa' };
const b = { name: 'Одинаковое имя', qty: 4, photoId: 'bb' };
const current = { presentationVersion: 1, variant: 'short' };

test('книжка: пустой, старый и полный паспорта не получают новый блок', () => {
  for (const row of [
    { ...current, modules: [a] },
    { ...current, shortModules: true, modules: [] },
    { variant: 'short', modules: [a] },
    { ...current, variant: 'full', shortModules: true, modules: [a] },
  ]) assert.equal(visibleShortModules(row).length, 0);
  assert.equal(visibleShortModules({ ...current, shortModules: true, modules: [a, b] }).length, 2);
});

test('книжка: порядок рисунков по photoId, необязательные подписи и итог', () => {
  const urls = { aa: '/uploads/first.png', bb: '/uploads/second.png' };
  const [first, second, third] = shortModuleBlocks([b, a, { name: 'Текстовый', qty: 2 }], urls);
  assert.equal(first.children[0].props.src, '/db/uploads/second.png');
  assert.equal(second.children[0].props.src, '/db/uploads/first.png');
  assert.equal(third.children[0], null);
  assert.equal(first.children[2].children[0], 'Количество: 4 шт.');
  assert.equal(second.children[2].children[0], 'Габариты: 37 м · Количество: 1 шт.');
  assert.equal(third.children[3].children[0], 'Итого модулей: 7 шт.');
  assert.equal(shortModuleBlocks([a], {}).at(0).children[0], null);
});
