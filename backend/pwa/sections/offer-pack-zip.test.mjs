import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const JSZip = createRequire(require.resolve('exceljs'))('jszip');
const src = await readFile(new URL('./offer-pack-zip.js', import.meta.url));
const { offerPdfArchive } = await import('data:text/javascript;base64,' + src.toString('base64'));
const rows = Array.from({ length: 15 }, (_, i) => ({ id: 'id' + i, number: 'КП-2026-0' + (13 + i) }));
const pdf = path => '%PDF-1.7\n' + path + '\n%%EOF\n';
const fetchPdf = async path => ({ blob: new Blob([pdf(path)]), name: '../чужое имя.pdf' });
const unzip = async blob => JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });

for (const selection of [[rows[14], rows[2]], rows]) {
  test('ZIP содержит только выбранные КП по номерам, всего ' + selection.length, async () => {
    const progress = [];
    const blob = await offerPdfArchive(selection, fetchPdf, { onProgress: (done, total) => progress.push([done, total]) });
    assert.equal(blob.type, 'application/zip');
    const zip = await unzip(blob);
    assert.deepEqual(Object.keys(zip.files), selection.map(r => r.number + '.pdf'));
    assert.deepEqual(progress, selection.map((_, i) => [i + 1, selection.length]));
    for (const r of selection) assert.equal(await zip.file(r.number + '.pdf').async('string'), pdf('/offers/' + r.id + '/pdf'));
  });
}

test('В пакете фирм сохраняется название фирмы, совпадение имён не затирает файлы', async () => {
  const items = ['1/2', '1:2'].map((number, i) => ({ id: 'a' + i, number, companyName: 'Юг' }));
  const zip = await unzip(await offerPdfArchive(items, fetchPdf, { byCompany: true }));
  assert.deepEqual(Object.keys(zip.files), ['Юг_КП-1_2.pdf', 'Юг_КП-1_2 (2).pdf']);
});

test('Ошибка доступа, пропавшее КП, HTML и оборванный PDF прерывают всю сборку', async () => {
  for (const result of [403, 404, '<html>', '%PDF-1.7']) {
    let calls = 0;
    await assert.rejects(offerPdfArchive(rows, async path => {
      if (++calls === 1) return fetchPdf(path);
      if (typeof result === 'number') throw new Error(String(result));
      return { blob: new Blob([result]) };
    }), /403|404|полный PDF/);
    assert.equal(calls, 2);
  }
  for (const items of [[], [rows[0], rows[0]], [{}]]) await assert.rejects(offerPdfArchive(items, fetchPdf), /КП/);
});

test('При отмене или смене сессии даже последний PDF не приводит к скачиванию', async () => {
  const abort = new AbortController();
  await assert.rejects(offerPdfArchive([rows[0]], path => {
    abort.abort();
    return fetchPdf(path);
  }, { signal: abort.signal }), { name: 'AbortError' });
  let active = true;
  await assert.rejects(offerPdfArchive([rows[0]], path => {
    active = false;
    return fetchPdf(path);
  }, { check: () => { if (!active) throw new Error('смена сессии'); } }), /смена сессии/);
});
