import test from 'node:test';
import assert from 'node:assert/strict';
import { collectLessons } from './lessons.mjs';

test('повтор урока считается по разным коммитам и сверяется с памяткой', () => {
  const gitLog = [
    '', 'aaa0001', 'fix: пример\r\n\r\nУрок: Вид проверять в браузере.\r\nУрок: Вид проверять в браузере.',
    'bbb0002', 'test: пример\n\nурок: вид   проверять в браузере!\nВ тексте «Урок: пропустить».',
    'ccc0003', 'docs: пример\n\nУрок: Сравнить контрольную сумму.',
  ].join('\0');
  const traps = '### Браузер\n**Вид проверять** в браузере. Другой случай.';

  assert.deepEqual(collectLessons(gitLog, traps), [
    { text: 'Вид проверять в браузере.', commits: ['aaa0001', 'bbb0002'], inTraps: true },
    { text: 'Сравнить контрольную сумму.', commits: ['ccc0003'], inTraps: false },
  ]);
});
