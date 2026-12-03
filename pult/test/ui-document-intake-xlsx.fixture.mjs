// Локальный Пульт и настоящий XLSX. Учебная служба отвечает только на login и /auth/me.
import assert from 'node:assert/strict';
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
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'datacore-xlsx-ui-'));
const incoming = path.join(temp, 'documents');
const actor = { id: 'training-manager', role: 'manager', canMoney: true };
const token = 'test.' + Buffer.from(JSON.stringify({ sub: actor.id, exp: Math.floor(Date.now()/1000) + 3600 })).toString('base64url') + '.test';
const trace = [];
const service = http.createServer((req, res) => {
  trace.push(req.method + ' ' + req.url);
  if (req.url === '/api/auth/login' && req.method === 'POST') res.end(JSON.stringify({ access: token, user: actor }));
  else if (req.url === '/api/auth/me' && req.method === 'GET' && req.headers.authorization === 'Bearer ' + token) res.end(JSON.stringify(actor));
  else { res.writeHead(404); res.end(); }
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
  await post('settings', { apiBase, model: 'training-offline', modelBase: 'http://127.0.0.1:1/v1' });
  await post('folder', {}); await post('login', { username: 'training', password: 'training' });
  const dirs = (await openRoot(incoming, { create: false })).folders;
  const book = new Workbook();
  const ws = book.addWorksheet('Детали');
  ws.addRow(['Наименование', 'Количество', 'Ед. изм.']); ws.addRow(['<Учебная гайка>', 12.5, 'кг']);
  await book.xlsx.writeFile(path.join(dirs.inbox, 'Учебная.xlsx'));
  const doubtful = new Workbook(); const bad = doubtful.addWorksheet('Сомнения');
  bad.addRow(['Наименование', 'Количество', 'Ед. изм.']);
  bad.addRow(['Учебная деталь', { formula: '2+2', result: 4 }, 'шт']);
  await doubtful.xlsx.writeFile(path.join(dirs.inbox, 'Формула.xlsx'));
  await wait(2300); // штатная проверка окончания копирования
  browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin); await page.getByRole('button', { name: /Разбор документов/ }).click();
  await page.getByRole('main').getByRole('button', { name: 'Разобрать входящие', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'Настройки и отчёт разбора документов' });
  await pane.getByRole('button', { name: 'Сверить: Учебная.xlsx', exact: true }).click({ timeout: 15000 });
  const table = pane.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Количество', exact: true }) }).last();
  await table.getByText('<Учебная гайка>', { exact: true }).waitFor();
  assert.match(await table.innerText(), /A2/); assert.match(await table.innerText(), /12.5/);
  assert.match(await table.innerText(), /B2/); assert.match(await table.innerText(), /C2/);
  await pane.getByText('Таблица позиций · Детали', { exact: true }).waitFor();
  if (process.env.DC_INTAKE_XLSX_PROOF) await page.screenshot({ path: process.env.DC_INTAKE_XLSX_PROOF });
  await pane.getByRole('button', { name: 'Сверить: Формула.xlsx', exact: true }).click();
  await pane.getByText(/'Сомнения'!B2 содержит формулу/).last().waitFor();
  assert.deepEqual(errors, []);
  assert.ok(trace.includes('GET /api/auth/me'));
  assert.ok(trace.every(item => ['POST /api/auth/login','GET /api/auth/me'].includes(item)), JSON.stringify(trace));
  console.log('PASS Пульт → Входящие → XLSX → Отчёт → Детали!A2/B2/C2; Сомнения!B2 оставлена на сверке; только вход и GET /auth/me.');
} finally {
  await browser?.close(); await pult.close();
  service.closeAllConnections(); await new Promise(resolve => service.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}
