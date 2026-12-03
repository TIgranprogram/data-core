// Настоящие PDF и XLSX, Пульт и Edge. Изолированные учебные HTTP-справочники и воспроизводимый JSON модели.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../tools/browser-path.mjs';
import { openRoot } from '../../tools/document-intake/store.mjs';
import { createPult } from '../server.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { Workbook } = createRequire(new URL('../../backend/package.json', import.meta.url))('exceljs');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'datacore-route-ui-'));
const incoming = path.join(temp, 'documents');
const actor = { id: 'training-manager', role: 'manager', canMoney: true };
const token = 'test.' + Buffer.from(JSON.stringify({ sub: actor.id, exp: Math.floor(Date.now()/1000) + 3600 })).toString('base64url') + '.test';
const trace = [];
const seller = { id: '1'.repeat(24), inn: '7707083893', name: 'Учебный поставщик', type: ['supplier'], isOurCompany: false };
const buyer = { id: '2'.repeat(24), inn: '7702070139', name: 'Учебный плательщик', isOurCompany: true };
const number = 'У-17';
const header = 'Счёт на оплату № ' + number + ' от 20.11.2026';
const sell = 'Поставщик ' + seller.name + ' ИНН ' + seller.inn;
const buy = 'Плательщик ' + buyer.name + ' ИНН ' + buyer.inn;
const line = 'Урна 2 шт 50,00 100,00';
const total = 'Всего 100,00 руб.';
const quote = text => ({ page: 1, quote: text });
const fact = (value, text) => ({ value, ...quote(text) });
const raw = { kind: 'supplier_invoice', kindEvidence: quote(header), number: fact(number,header), date: fact('2026-11-20',header),
  seller: { name:seller.name,inn:seller.inn,...quote(sell) }, buyer:{ name:buyer.name,inn:buyer.inn,...quote(buy) },
  currency:fact('RUB','руб.'),gross:fact(100,total),revision:null,vat:{mode:'none',rate:null,amount:null,...quote('Без НДС')},
  lines:[{title:'Урна',qty:2,unit:'шт',unitPrice:50,amount:100,...quote(line)}],doubts:[] };
const contract = { id:'3'.repeat(24), orderNo:'К-1', contractDate:'2026-11-01', companyId:buyer.id,counterpartyId:seller.id,
  legal:{sourceNumber:'К-1',sourceDate:'2026-11-01',companySnapshot:buyer,counterpartySnapshot:seller,documents:[{kind:'contract'}]} };
const service = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  trace.push(req.method + ' ' + url.pathname);
  const send = value => res.end(JSON.stringify(value));
  if (url.pathname === '/api/auth/login' && req.method === 'POST') return send({access:token,user:actor});
  if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
    const chunks=[]; for await (const buf of req) chunks.push(buf);
    const body=JSON.parse(Buffer.concat(chunks));
    const type=body.response_format.json_schema.name;
    assert.ok(['document_intake_probe','document_proposal'].includes(type));
    const value=type === 'document_intake_probe' ? {ready:true} : raw;
    return send({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
  }
  if (req.method === 'GET' && req.headers.authorization === 'Bearer ' + token) {
    if (url.pathname === '/api/auth/me') return send(actor);
    if (url.pathname === '/api/salesorders/' + contract.id) return send(contract);
    if (url.pathname === '/api/organizations' || url.pathname === '/api/salesorders') {
      const items = url.pathname.endsWith('/organizations') ? [seller,buyer].filter(p=>p.inn===url.searchParams.get('search'))
        : url.searchParams.has('deleted') ? [] : [contract];
      return send({items,total:items.length});
    }
  }
  res.writeHead(404); res.end();
});
const pult = createPult({ root: repo, stateDir: path.join(temp, 'settings'), machine: {},
  statusFn: async () => ({ gateFiles: [], branch: 'XLSX', docker: false }),
  documentIntake: { secureSession: null, pickFolder: async () => incoming } });
let browser;
try {
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  const apiBase = 'http://127.0.0.1:' + service.address().port + '/api';
  const origin = 'http://127.0.0.1:' + await pult.listen(0);
  const local = async (action, body) => {
    const res = await fetch(origin + '/api/document-intake/' + action, { method: body ? 'POST' : 'GET',
      headers: { 'X-Pult-Token': pult.token, Origin: origin, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json(); assert.ok(res.ok, JSON.stringify(data)); return data;
  };
  const post = async (action, fields) => local(action, { revision: (await local('status')).revision, ...fields });
  await post('settings', { apiBase, model: 'training-replay', modelBase: apiBase.replace('/api','/v1') });
  await post('folder', {}); await post('login', { username: 'training', password: 'training' });
  const dirs = (await openRoot(incoming, { create: false })).folders;
  async function workbook(name, titles) {
    const book = new Workbook();
    const ws = book.addWorksheet('Реквизиты');
    for (const text of titles) ws.addRow([text]);
    ws.addRow(['Наименование', 'Количество', 'Ед. изм.', 'Цена', 'Сумма']);
    ws.addRow(['Урна',2,'шт',50,100]);
    await book.xlsx.writeFile(path.join(dirs.inbox,name));
  }
  function pdf(name, lines) {
    const script = "import fitz,sys;d=fitz.open();p=d.new_page();p.insert_font(fontname='local',fontfile='C:/Windows/Fonts/arial.ttf');p.insert_textbox(fitz.Rect(40,40,550,780),sys.argv[2],fontname='local',fontsize=11);d.save(sys.argv[1]);d.close()";
    execFileSync('python',['-c',script,path.join(dirs.inbox,name),lines.join('\n')],{windowsHide:true});
  }
  await workbook('Поставка.xlsx',[header,sell,buy]);
  await workbook('Смешанная.xlsx',[header,'Спецификация № А-2',sell,buy]);
  await workbook('Перечень.xlsx',['Спецификация № А-2']);
  pdf('Поставка.pdf',[header,sell,buy,line,total,'Без НДС']);
  pdf('Дополнение.pdf',['Дополнительное соглашение № Д-3 от 22.11.2026','К договору № К-1 от 01.11.2026',
    'Исполнитель '+buyer.name+' ИНН '+buyer.inn,'Заказчик '+seller.name+' ИНН '+seller.inn]);
  await wait(2300); // штатная проверка окончания копирования
  browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin); await page.getByRole('button', { name: /Разбор документов/ }).click();
  await page.getByRole('main').getByRole('button', { name: 'Разобрать входящие', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'Настройки и отчёт разбора документов' });
  const open = name => pane.getByRole('button').filter({visible:true}).and(page.locator('[aria-label$=": ' + name + '"]')).first().click({timeout:25000});
  async function shown(text) {
    try { await pane.getByText(text,{exact:true}).last().waitFor({timeout:10000}); }
    catch (error) { throw new Error(text + '\n' + await pane.innerText() + '\n' + trace.join('\n'), { cause: error }); }
  }
  const invoiceTitle = 'Счёт поставщика · Снабжение → Счета';
  await open('Поставка.xlsx'); await shown(invoiceTitle);
  await shown('Реквизиты!A1 · '+header); await shown('Реквизиты!A2 · '+sell);
  await shown('Реквизиты!A3 · '+buy);
  if (process.env.DC_INTAKE_ROUTING_PROOF) await page.screenshot({path:process.env.DC_INTAKE_ROUTING_PROOF});
  await open('Поставка.pdf'); await shown(invoiceTitle); await shown('Стр. 1 · '+header);
  await open('Дополнение.pdf'); await shown('Дополнительное соглашение · Комплект договора заказчика');
  await shown('Основание: договор № К-1 от 2026-11-01');
  await open('Смешанная.xlsx'); await shown('Маршрут требует сверки');
  await shown('В оригинале несколько деловых заголовков. Разделите документы.');
  await open('Перечень.xlsx'); await shown('Таблица позиций · Реквизиты');
  assert.deepEqual(errors, []);
  assert.ok(trace.includes('GET /api/salesorders/'+contract.id));
  assert.ok(trace.every(item => item.startsWith('GET ') || ['POST /api/auth/login','POST /v1/chat/completions'].includes(item)), JSON.stringify(trace));
  console.log('PASS Edge: PDF и XLSX У-17 → Снабжение/Счета; допсоглашение → К-1; смешанная книга → вопрос; спецификация → просмотр. Записей в деловой API 0.');
} finally {
  await browser?.close(); await pult.close();
  service.closeAllConnections(); await new Promise(resolve => service.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}
