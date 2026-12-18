import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { File } from 'node:buffer';
import { uploadProject } from './offers/project-upload.js';

const mib = 1024 * 1024;
const zip = new File([Buffer.alloc(7 * mib, 1)], 'Проект.zip');
const document = new File([Buffer.alloc(5 * mib, 2)], 'Ведомость.docx');
const extra = new File([Buffer.from('x')], 'Схема.pdf');
const files = [zip, document, extra];

test('Ровно 12 МиБ — один запрос с ZIP и приложением по прежнему контракту', async () => {
  const calls = [];
  await uploadProject([zip, document], (path, body) => {
    calls.push(path);
    assert.deepEqual([...body].map(([key, file]) => [key, file.name, file.size]),
      [['file', zip.name, zip.size], ['documents', document.name, document.size]]);
  }, assert.fail);
  assert.deepEqual(calls, ['']);
});

test('12 МиБ и байт — 8 МиБ и остаток, без разделителя, точная опись и прогресс', async () => {
  const parts = [], progress = [];
  let uploadId;
  const outcome = await uploadProject(files, async (path, body) => {
    if (path === '/assemble') {
      assert.equal(body.uploadId, uploadId);
      assert.deepEqual(body.files, await Promise.all(files.map(async file => ({
        name: file.name, size: file.size, sha256: createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'),
      }))));
      return { id: 'проект' };
    }
    const index = parts.length;
    const match = /^\/parts\/([a-f0-9]{32})\/(\d+)$/.exec(path);
    assert.ok(match);
    uploadId ??= match[1];
    assert.equal(uploadId, match[1]);
    assert.equal(String(index), match[2]);
    assert.deepEqual([...body.keys()], ['file']);
    const part = body.get('file');
    parts.push(Buffer.from(await part.arrayBuffer()));
    return { index, size: part.size };
  }, message => progress.push(message));
  assert.deepEqual(outcome, { id: 'проект' });
  assert.deepEqual(parts.map(p => p.length), [8 * mib, 4 * mib + 1]);
  assert.ok(Buffer.concat(parts).equals(Buffer.from(await new Blob(files).arrayBuffer())));
  assert.ok(progress.includes('Загружаю часть 2 из 2'));
  assert.match(progress.at(-1), /Собираю черновик КП/);
});

test('Нет подтверждения — нет сборки. Повтор начинает новую последовательность', async () => {
  const requests = [];
  for (const receipt of [{ index: 1, size: 8 * mib }, { index: 0, size: 1 }, null]) {
    await assert.rejects(uploadProject(files, path => {
      requests.push(path);
      return receipt;
    }, () => {}), /не подтвердил часть 1/);
  }
  assert.ok(requests.every(path => path.endsWith('/0')));
  assert.equal(new Set(requests).size, 3);
});
