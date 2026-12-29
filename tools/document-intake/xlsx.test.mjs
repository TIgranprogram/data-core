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

function invoice() {
  const book = new Workbook();
  const sheet = book.addWorksheet('Счёт');
  sheet.addRow(['Счёт на оплату № У-17 от 20.11.2026']);
  sheet.addRow(['Поставщик: Учебная сторона ИНН 7707083893']);
  sheet.addRow(['Плательщик: Учебная компания ИНН 7702070139']);
  sheet.addRow(['Валюта', 'RUB']);
  sheet.addRow(['Наименование', 'Количество', 'Ед. изм.', 'Цена', 'Сумма']);
  sheet.addRow(['Учебный лист', 1.5, 'м²', '80,10', 120.15]);
  sheet.addRow(['Шайба', 1, 'шт', 0.04, 0.04]);
  sheet.addRow(['НДС сверх 20%', 24.04]);
  sheet.addRow(['Итого к оплате:', 144.23]);
  return { book, sheet };
}

test('XLSX · сумма и НДС округляются по строкам, видны адреса итогов, повтор не разрешает отправку', async t => {
  const root = await temporary(t);
  const store = await openRoot(root);
  const { book, sheet } = invoice();
  await book.xlsx.writeFile(path.join(store.folders.inbox, 'Счёт с НДС.xlsx'));
  sheet.getCell('B8').value = 24.03;
  await book.xlsx.writeFile(path.join(store.folders.inbox, 'Ошибка НДС.xlsx'));
  const orgs = [
    { id: '1'.repeat(24), name: 'Учебная сторона', inn: '7707083893', type: ['supplier'], isOurCompany: false },
    { id: '2'.repeat(24), name: 'Учебная компания', inn: '7702070139', isOurCompany: true },
  ];
  const deps = { stableMs: 0, connect: () => ({
    get: async (url, query) => {
      if (url === '/auth/me') return api.get(url);
      assert.equal(url, '/organizations');
      const items = orgs.filter(org => org.inn === query.search);
      return { items, total: items.length };
    },
    post: () => assert.fail('Локальная сверка не отправляет документы'),
  }) };
  const options = { root, apiBase: target, token: 'training', automatic: true, workbookOnly: true };
  for (const scope of ['incoming', 'review']) {
    const result = await analyze({ ...options, scope }, deps);
    assert.equal(result.items.length, 2);
    for (const item of result.items) {
      const draft = await getDraft({ root, arrivalId: item.arrivalId });
      assert.equal(item.state, 'question');
      assert.equal(draft.route.handler, 'invoices');
      assert.equal(draft.workbook.rows.length, 2);
      assert.ok(!draft.autoDispatch && !draft.proposal);
      const facts = draft.workbook.money;
      if (item.name === 'Ошибка НДС.xlsx') {
        assert.match(draft.route.message, /не совпадает/);
        assert.equal(facts.gross, undefined);
        continue;
      }
      assert.equal(facts.gross, 144.23);
      assert.deepEqual(facts.vat, { mode: 'excluded', rate: 20, amount: 24.04 });
      assert.deepEqual(facts.lines.map(l => [l.unitPrice, l.amount, l.priceCell, l.amountCell]),
        [[80.1, 120.15, 'D6', 'E6'], [0.04, 0.04, 'D7', 'E7']]);
      assert.ok(facts.evidence.some(c => c.address === 'D6' && c.value === '80,10'));
      assert.match(draft.route.message, /К оплате 144,23 ₽/);
      assert.deepEqual(draft.route.evidence.at(-1), { sheet: 'Счёт', cells: ['A9', 'B9'], quote: 'Итого к оплате: 144.23' });
    }
    assert.deepEqual((await prepareBatch(options, deps)).items, []);
  }
});

test('XLSX · включённый НДС 22%, без НДС и округление половины копейки', async t => {
  const file = path.join(await temporary(t), 'Проверка суммы.xlsx');
  const { book, sheet } = invoice();
  sheet.getCell('B6').value = 0.5;
  sheet.getCell('D6').value = 243.99;
  sheet.getCell('E6').value = 122;
  sheet.getCell('A8').value = 'В том числе НДС 22%';
  sheet.getCell('B8').value = 22.01;
  sheet.getCell('B9').value = 122.04;
  await book.xlsx.writeFile(file);
  assert.deepEqual((await inspectWorkbook(file)).money.vat, { mode: 'included', rate: 22, amount: 22.01 });
  sheet.getCell('A8').value = 'Без НДС';
  sheet.getCell('B8').value = null;
  await book.xlsx.writeFile(file);
  assert.deepEqual((await inspectWorkbook(file)).money.vat, { mode: 'none', rate: null, amount: 0 });
});

test('XLSX · неоднозначные деньги, скрытые значения, формулы и повторные итоги не подтверждают сумму', async t => {
  const file = path.join(await temporary(t), 'Сверка.xlsx');
  for (const [change, expected] of [
    [ws => ws.getCell('B4').value = 'USD', /валют/],
    [ws => ws.getCell('D6').value = '80,100', /копеек.*D6/],
    [ws => ws.getCell('D6').value = -80, /копеек.*D6/],
    [ws => ws.getCell('D6').numFmt = '0%', /формат суммы/],
    [ws => ws.getCell('D6').value = { formula: '80+0.1', result: 80.1 }, /формул/],
    [ws => ws.getColumn(5).hidden = true, /скрытый/],
    [ws => ws.getCell('F5').value = 'Цена за единицу', /Неоднозначный/],
    [ws => ws.mergeCells('E7:F7'), /объединённые/],
    [ws => ws.getCell('E6').value = null, /не указаны/],
    [ws => ws.getCell('E6').value = 120.16, /не подтверждают.*E6/],
    [ws => ws.getCell('A8').value = 'НДС сверх 19%', /Ставка/],
    [ws => ws.getCell('B9').value = 144.22, /не совпадает/],
    [ws => ws.addRow(['Всего к оплате', 144.23]), /единственный/],
    [ws => ws.addRow(['Шайба', 1, 'шт', 0.04, 0.04]), /После итогов/],
  ]) {
    const { book, sheet } = invoice();
    change(sheet);
    await book.xlsx.writeFile(file);
    const result = await inspectWorkbook(file);
    assert.match(result.reason || result.money?.issue || '', expected, String(change));
    assert.equal(result.money?.gross, undefined);
  }
});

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
