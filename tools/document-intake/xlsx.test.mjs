import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyze, getDraft, reviseDraft, reviewStatus, saveDraft, workbookBatch } from './analysis.mjs';
import { prepareBatch } from './delivery.mjs';
import { preflight } from './preflight.mjs';
import { inspectWorkbook } from './proposal.mjs';
import { openRoot, sha256 } from './store.mjs';

const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
const { Workbook } = backendRequire('exceljs');
const JSZip = createRequire(backendRequire.resolve('exceljs'))('jszip');
const owner = 'training-manager';
const target = 'http://127.0.0.1:3102/api';
const api = { get: async endpoint => {
  assert.equal(endpoint, '/auth/me');
  return { id: owner, role: 'manager', canMoney: true };
} };

function table(book, sheet = 'Позиции') {
  const ws = book.addWorksheet(sheet);
  ws.mergeCells('A1:D1'); ws.getCell('A1').value = 'Учебный перечень';
  for (const [ref, value] of Object.entries({ B3: 'Наименование', D3: 'Кол-во', G3: 'Ед. изм.', B4: '<Тестовая гайка>', D4: 12.5, G4: 'кг' })) {
    ws.getCell(ref).value = value;
  }
  return ws;
}

async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'datacore-xlsx-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('штатные входящие: XLSX без модели и PyMuPDF, сохранённые координаты, повтор и запрет записи', async t => {
  const root = await temporary(t);
  const store = await openRoot(root);
  const book = new Workbook();
  book.addWorksheet('Описание').getCell('A1').value = 'Учебная таблица';
  table(book);
  const original = Buffer.from(await book.xlsx.writeBuffer());
  await fs.writeFile(path.join(store.folders.inbox, 'Таблица.xlsx'), original);
  const options = { root, apiBase: target, token: 'training', scope: 'incoming', automatic: true };
  assert.equal(await workbookBatch({ root, owner, target, scope: options.scope }), true);
  const prepared = await preflight({ ...options, workbookOnly: true }, {
    platform: 'win32', statfs: async () => ({ bavail: 500000, bsize: 4096 }),
    connectApi: () => api, fetchFn: () => assert.fail('Статическая книга не вызывает модель'),
  });
  assert.equal(prepared.ready, true, JSON.stringify(prepared.steps));
  assert.deepEqual(prepared.steps.map(x => x.id), ['windows', 'disk', 'xlsx', 'datacore']);
  await fs.writeFile(path.join(store.folders.inbox, 'После снимка.pdf'), '%PDF-1.4');
  assert.equal(await workbookBatch({ root, owner, target, scope: options.scope }), false);
  const deps = { stableMs: 0, connect: () => api, extract: () => assert.fail('Вызван PDF-парсер'),
    propose: () => assert.fail('Вызвана модель'), renderImages: () => assert.fail('Вызван визуальный разбор') };
  const result = await analyze({ ...options, workbookOnly: true }, deps);
  assert.equal(result.processed, 1);
  const [item] = result.items;
  assert.equal(item.state, 'question');
  assert.equal(item.issues[0].code, 'XLSX_REVIEW');
  assert.equal(item.hash, sha256(original));
  assert.deepEqual(await fs.readdir(store.folders.inbox), ['После снимка.pdf']);
  const draft = await getDraft({ root, arrivalId: item.arrivalId });
  assert.deepEqual(draft.workbook.sheets, ['Описание', 'Позиции']);
  assert.equal(draft.workbook.sheet, 'Позиции');
  assert.equal(draft.workbook.headerRow, 3);
  assert.deepEqual(draft.workbook.rows, [{ row: 4, title: { address: 'B4', value: '<Тестовая гайка>' },
    quantity: { address: 'D4', value: '12.5', decimal: '12.5' }, unit: { address: 'G4', value: 'кг' } }]);
  assert.equal((await reviewStatus({ root, owner: 'other', target })).items.length, 0);
  assert.deepEqual((await prepareBatch(options, deps)).items, []);
  await assert.rejects(reviseDraft({ ...options, arrivalId: item.arrivalId, version: draft.version, raw: {} }, deps), { code: 'SELECTION' });
  const repeat = await analyze({ ...options, workbookOnly: true, scope: 'review' }, deps);
  assert.equal(repeat.items[0].arrivalId, item.arrivalId);
  assert.deepEqual((await getDraft({ root, arrivalId: item.arrivalId })).workbook, draft.workbook);
});

test('формула с кэшем, ссылка, пересечение, неоднозначный лист и испорченные байты остаются вопросами', async t => {
  const root = await temporary(t);
  const file = path.join(root, 'Тест.xlsx');
  const cases = [
    [ws => { ws.getCell('D4').value = { formula: '2+2', result: 4 }; }, /'Позиции'!D4.*формул/],
    [ws => { ws.getCell('B4').value = { text: 'Страница', hyperlink: 'https:\/\/example.invalid\/training' }; }, /'Позиции'!B4.*гиперссылк/],
    [ws => { ws.getCell('G4').value = null; }, /'Позиции'!G4/],
    [ws => { ws.mergeCells('B4:C4'); }, /'Позиции'!B4:C4/],
    [ws => { ws.getRow(4).hidden = true; }, /скрыты/],
    [ws => { ws.getCell('D4').value = '1,234'; }, /неоднозначен разделитель/],
    [(ws,book) => { table(book, 'Ещё один'); }, /'Позиции'!B3.*'Ещё один'!B3/],
  ];
  for (const [change,expected] of cases) {
    const book = new Workbook(); const ws = table(book); change(ws,book);
    await book.xlsx.writeFile(file);
    const result = await inspectWorkbook(file);
    assert.match(result.reason, expected);
    assert.equal(result.rows, undefined);
  }
  await fs.writeFile(file, Buffer.from('PK\x03\x04учебные данные'));
  assert.match((await inspectWorkbook(file)).reason, /не удалось прочитать/i);
});

test('проверены манифест OOXML, тип первой части и тип каждого рабочего листа', async t => {
  const root = await temporary(t);
  const file = path.join(root, 'Файл.xlsx');
  const book = new Workbook(); table(book);
  const bytes = await book.xlsx.writeBuffer();
  for (const [from,to,reason] of [
    ['spreadsheetml.sheet.main+xml','wordprocessingml.document.main+xml', /не является обычной книгой/],
    ['spreadsheetml.sheet.main+xml','ms-excel.sheet.macroEnabled.main+xml', /не является обычной книгой/],
    ['spreadsheetml.worksheet+xml','spreadsheetml.chartsheet+xml', /Тип листа/],
  ]) {
    const zip = await JSZip.loadAsync(bytes);
    const manifest = await zip.file('[Content_Types].xml').async('string');
    assert.ok(manifest.includes(from));
    zip.file('[Content_Types].xml', manifest.replace(from,to));
    await fs.writeFile(file, await zip.generateAsync({type:'nodebuffer'}));
    assert.match((await inspectWorkbook(file)).reason,reason);
  }
});

test('имя другого формата не присваивает общий черновик и не скрывает правильное поступление при обоих порядках', async t => {
  const book = new Workbook(); table(book);
  const xlsx = Buffer.from(await book.xlsx.writeBuffer());
  for (const format of ['xlsx', 'pdf']) for (const validFirst of [false, true]) {
    const root = await temporary(t);
    const store = await openRoot(root);
    const options = { root, apiBase: target, token: 'training', scope: 'incoming' };
    const bytes = format === 'xlsx' ? xlsx : Buffer.from('%PDF-1.4\nУчебный сохранённый договор');
    const hash = sha256(bytes);
    if (format === 'pdf') await saveDraft(store, { workflow: 'c171', owner, target, hash, version: 4, state: 'uploaded',
      issues: [], history: [], receipt: { id: 'existing-training-receipt' } });
    const right = 'Оригинал.' + format;
    const wrong = 'Неверное имя.' + (format === 'xlsx' ? 'pdf' : 'xlsx');
    for (const name of validFirst ? [right, wrong] : [wrong, right]) {
      await fs.writeFile(path.join(store.folders.inbox, name), bytes);
      await analyze(options, { stableMs: 0, connect: () => api });
    }
    const result = await reviewStatus({ root, owner, target, collapseCopies: true });
    assert.equal(result.items.length, 2);
    const correct = result.items.find(row => row.name === right);
    const invalid = result.items.find(row => row.name === wrong);
    assert.equal(invalid.state, 'question');
    assert.equal(invalid.issues[0].code, 'SOURCE_MISMATCH');
    assert.equal(invalid.sourceMismatch.container, format === 'pdf' ? 'pdf' : 'zip');
    assert.equal(invalid.version, 0);
    await assert.rejects(getDraft({ root, arrivalId: invalid.arrivalId }), { code: 'SELECTION' });
    const draft = await getDraft({ root, arrivalId: correct.arrivalId });
    if (format === 'xlsx') assert.equal(draft.workbook.rows[0].quantity.address, 'D4');
    else {
      assert.equal(draft.state, 'uploaded');
      assert.deepEqual(draft.receipt, { id: 'existing-training-receipt' });
      assert.equal(draft.version, 4);
    }
  }
});
