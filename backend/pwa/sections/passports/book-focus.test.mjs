// C141: «Сначала» находит страницу по меткам data-focus, а не по тексту.
// node --test backend/pwa/sections/passports/book-focus.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { focusMatches, currentPageIndex } from './book-focus-keys.js';

test('метка находится по ключу из списка через пробел', () => {
  const el = { dataset: { focus: 'install installation installationTypeId foundationDepth' } };
  for (const key of ['install', 'installation', 'installationTypeId', 'foundationDepth']) assert.equal(focusMatches(el, key), true, key);
});

test('похожий ключ не считается совпадением', () => {
  const el = { dataset: { focus: 'install' } };
  assert.equal(focusMatches(el, 'installation'), false);
  assert.equal(focusMatches(el, 'inst'), false);
});

test('элемент без метки не совпадает ни с чем', () => {
  assert.equal(focusMatches({ dataset: {} }, 'name'), false);
  assert.equal(focusMatches({}, 'name'), false);
});

test('текущая страница — та, что стоит на линии чтения, а не предыдущая', () => {
  // листаем на третью страницу: её верх уже на линии, верх второй — выше
  assert.equal(currentPageIndex([-720, -360, 24, 420]), 2);
  // начало книги
  assert.equal(currentPageIndex([24, 420, 800]), 0);
  // между страницами: пока следующая не дошла до линии, текущей остаётся предыдущая
  assert.equal(currentPageIndex([-360, 60, 500]), 0);
  // пустой список не ломает
  assert.equal(currentPageIndex([]), 0);
});