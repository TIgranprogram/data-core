import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyRows, pageRows, sheetRows } from './routing.mjs';
import { inspectWorkbook } from './proposal.mjs';

const supplier = { id: '1'.repeat(24), name: 'Учебная сторона', inn: '7707083893', type: ['supplier'], isOurCompany: false };
const company = { id: '2'.repeat(24), name: 'Учебная сторона', inn: '7702070139', isOurCompany: true };
const header = 'Счёт на оплату № У-17 от 20.11.2026';
const seller = 'Поставщик: ' + supplier.name + ' ИНН ' + supplier.inn;
const buyer = 'Плательщик: ' + company.name + ' ИНН ' + company.inn;
const amendment = ['Дополнительное соглашение № Д-3 от 22.11.2026', 'К договору № К-1 от 01.11.2026',
  'Исполнитель: ' + company.name + ' ИНН ' + company.inn, 'Заказчик: ' + supplier.name + ' ИНН ' + supplier.inn];
const contract = { id: '3'.repeat(24), orderNo: 'К-1', contractDate: '2026-11-01', stage: 'active',
  companyId: company.id, counterpartyId: supplier.id, legal: { sourceNumber: 'К-1', sourceDate: '2026-11-01',
    companySnapshot: company, counterpartySnapshot: supplier, documents: [{ kind: 'contract' }] } };

function api(orgs = [supplier, company], contracts = [contract]) {
  return { async get(path, query) {
    if (path === '/salesorders/' + contract.id) return contracts[0];
    const items = path === '/organizations' ? orgs.filter(org => org.inn === query.search)
      : path === '/salesorders' ? (query.deleted ? [] : contracts) : assert.fail(path);
    return { items, total: items.length };
  } };
}
const sheet = lines => sheetRows({ sheet: 'Основание', headingRows: lines.map((value, i) => [{ value, address: 'A' + (i+1) }]) });
const classify = (lines, client = api(), opts = {}) => classifyRows(sheet(lines), client, { workbook: true, ...opts });

test('входящий и исходящий счета направляются по роли своей стороны, включая одинаковые названия', async () => {
  const incoming = await classify([header, seller, buyer]);
  assert.equal(incoming.handler, 'invoices');
  assert.equal(incoming.direction, 'incoming');
  assert.deepEqual(incoming.matched, { supplierId: supplier.id, payerCompanyId: company.id });
  assert.deepEqual(incoming.document, { number: 'У-17', date: '2026-11-20' });
  assert.deepEqual(incoming.evidence[1], { sheet: 'Основание', cells: ['A2'], quote: seller });
  const outgoing = await classify([header, seller.replace(supplier.inn, company.inn), buyer.replace(company.inn, supplier.inn)]);
  assert.equal(outgoing.kind, 'customer_invoice'); assert.equal(outgoing.handler, 'contracts');
});

test('ложный и спорный счёт без передачи: реквизиты, ИНН, роль, несколько документов', async () => {
  assert.equal(await classify(['Спецификация', seller, buyer]), null);
  for (const [lines, client, issue] of [
    [[header, seller], api(), /две различные/], [[header,seller,buyer,buyer], api(), /несколько строк/],
    [[header.replace('20.11.', '31.11.'),seller,buyer], api(), /дату/],
    [[header,seller,buyer], api([supplier, company, company]), /нескольких карточках/],
    [[header,seller,buyer], api([{ ...supplier, type: [] }, company]), /роли поставщика/],
    [[header,seller,buyer], api([supplier,{ ...company,isOurCompany:false }]), /наша компания/],
    [[header,seller,buyer,'Договор поставки № К-1'], api(), /несколько деловых/],
    [[header,seller,buyer,'КПП: 123450001'], api(), /КПП/],
    [[header,seller.replace(supplier.inn,company.inn),buyer.replace(company.inn,supplier.inn)], api([company]), /отсутствует/],
    [[header,seller.replace(supplier.inn,'0000000001'),buyer], api(), /ИНН/],
  ]) {
    const route = await classify(lines,client); assert.equal(route.handler,null); assert.match(route.message,issue);
  }
  assert.equal((await classify([header,seller,buyer],api(),{ routingIssue:'Заполнены несколько листов.' })).handler,null);
});

test('дополнение подтверждает номер, дату, стороны и доступный комплект исходного договора; при конфликте остаётся на сверке', async () => {
  const routed = await classifyRows(pageRows([amendment.join('\n')]),api());
  assert.equal(routed.handler,'contracts'); assert.equal(routed.contractId,contract.id);
  assert.deepEqual(routed.reference,{ number:'К-1', date:'2026-11-01' });
  assert.deepEqual(routed.evidence.at(-1),{page:1, quote:amendment[1]});
  for (const [lines,client] of [[amendment.slice(0,1).concat(amendment.slice(2)),api()],[[...amendment,'К договору № К-2 от 01.11.2026'],api()],
    [amendment,api(undefined,[])],[amendment,api(undefined,[contract,contract])],[amendment,api(undefined,[{...contract,activeArchiveVersion:1}])],
    [[...amendment,header],api()]]) {
    assert.equal((await classifyRows(pageRows([lines.join('\n')]),client)).handler,null);
  }
});

test('сторонний заголовок в ячейке за пределами колонок позиций не уходит обработчику счёта', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'c284-route-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const { Workbook } = createRequire(new URL('../../backend/package.json',import.meta.url))('exceljs');
  const book = new Workbook();
  const ws = book.addWorksheet('Общий лист');
  for (const text of [header,seller,buyer]) ws.addRow([text]);
  ws.addRow(['Наименование','Количество','Ед. изм.']);
  ws.addRow(['Учебная гайка',1,'шт',null,'Договор поставки № К-2']);
  const file = path.join(root,'Общий лист.xlsx');
  await book.xlsx.writeFile(file);
  const result = await inspectWorkbook(file);
  assert.equal(result.rows.length,1);
  const route = await classifyRows(sheetRows(result),api(),{ workbook:true, routingIssue:result.routingIssue });
  assert.equal(route.handler,null);
  assert.match(route.message,/'Общий лист'!E5/);
});
