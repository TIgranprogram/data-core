import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('Возврат в окно объединяет проверки версий и изолирует сеансы', async () => {
  const src = await readFile(new URL('./live-sync.js', import.meta.url), 'utf8');
  const document = new EventTarget(), window = new EventTarget();
  const requests = [], changes = [];
  let afterWrite;
  const { startLiveSync, stopLiveSync } = runInNewContext(
    src.replace(/^import .*$/m, '').replaceAll('export function', 'function') + '\n({startLiveSync, stopLiveSync})',
    { document, window, api: () => new Promise(resolve => requests.push(resolve)),
      setInterval() {}, clearInterval() {}, setTimeout(fn) { afterWrite = fn; }, clearTimeout() {} });
  const start = () => startLiveSync({ busy: () => false, onChange: keys => changes.push(...keys) });
  const finish = async (index, version) => {
    requests[index]({ live: true, epoch: 1, v: { parts: version } });
    await new Promise(resolve => setImmediate(resolve));
  };
  start();
  stopLiveSync();
  start();
  await finish(1, 2);
  await finish(0, 1);
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  assert.equal(requests.length, 3);
  await finish(2, 2);
  assert.deepEqual(changes, []);
  window.dispatchEvent(new Event('focus'));
  document.dispatchEvent(new Event('dc:changed'));
  afterWrite();
  assert.equal(requests.length, 4);
  await finish(3, 3);
  assert.equal(requests.length, 5);
  await finish(4, 4);
  assert.deepEqual(changes, ['parts']);
  window.dispatchEvent(new Event('focus'));
  afterWrite();
  window.dispatchEvent(new Event('focus'));
  afterWrite();
  await finish(5, 4);
  await finish(6, 5);
  assert.deepEqual(changes, ['parts', 'parts']);
  document.dispatchEvent(new Event('dc:changed'));
  afterWrite();
  window.dispatchEvent(new Event('focus'));
  await finish(7, 6);
  await finish(8, 6);
  assert.deepEqual(changes, ['parts', 'parts', 'parts']);
  stopLiveSync();
});
