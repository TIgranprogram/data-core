import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./pdf-preview.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace('export function', 'function');

function preview() {
  const requests = [], created = [], revoked = [], errors = [];
  const close = Promise.withResolvers();
  let refresh;
  const open = runInNewContext(source + '\nopenPdfPreview', {
    Blob, document: { querySelector: () => null },
    h: () => ({}), mark: node => node, modal: () => close.promise,
    button: ({ label, onClick }) => { if (label === 'Обновить') refresh = onClick; },
    toastError: error => errors.push(error),
    URL: { createObjectURL: blob => 'pdf-' + created.push(blob), revokeObjectURL: url => revoked.push(url) },
  });
  const done = open({ load() {
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  } });
  return { requests, created, revoked, errors, refresh, close: () => { close.resolve(); return done; } };
}

test('PDF — повторный клик во время загрузки и закрытие до ответа', async () => {
  const p = preview();
  p.refresh();
  assert.equal(p.requests.length, 1);
  await p.close();
  p.requests[0].resolve({ blob: 'late' });
  await new Promise(setImmediate);
  assert.equal(p.created.length, 0);
});

test('PDF — повтор после ошибки, замена документа и поздняя ошибка', async () => {
  const p = preview();
  p.requests[0].reject(new Error('ошибка'));
  await new Promise(setImmediate);
  assert.equal(p.errors.length, 1);
  for (const i of [1, 2]) {
    const updating = p.refresh();
    p.requests[i].resolve({ blob: String(i) });
    await updating;
  }
  assert.deepEqual(p.revoked, ['pdf-1']);
  const pending = p.refresh();
  await p.close();
  p.requests[3].reject(new Error('поздняя ошибка'));
  await pending;
  assert.equal(p.errors.length, 1);
  assert.deepEqual(p.revoked, ['pdf-1', 'pdf-2']);
});
