// Настоящий Nest на отдельной MongoDB 4.4. Для проверки достаточно локального mongod.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const repo = new URL('../../../../', import.meta.url);
const req = createRequire(new URL('backend/package.json', repo));
const path = 'supply/document-review/';
await withTestApp(async (origin, db, credentials) => {
  if (process.argv.includes('--export')) {
    execFileSync(process.execPath, ['-r', req.resolve('ts-node/register'),
      fileURLToPath(new URL('backend/src/export-openapi.ts', repo)),
      fileURLToPath(new URL('docs/openapi.json', repo))], { windowsHide: true });
    const swagger = JSON.parse(await readFile(new URL('docs/openapi.json', repo), 'utf8'));
    assert.ok(swagger.paths['/api/' + path + 'cases'].get);
    assert.ok(swagger.paths['/api/' + path + 'route'].post);
    console.log('Выгружен актуальный OpenAPI.');
  }
  const login = { username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD };
  const auth = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(login) });
  assert.equal(auth.status, 200);
  const {access} = await auth.json();
  const api = (sub, body) => fetch(origin + '/api/' + path + sub, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    ...(body && {body: JSON.stringify(body)}),
  });
  const effects = () => Promise.all(['supplyrequests', 'supplyinvoices', 'supplyinvoicepayments', 'stockmovements', 'storageitems'].map(c => db.collection(c).countDocuments()));
  const before = await effects();
  const inputs = ['А-101', 'А-102', 'Б-201'].map((number, i) => ({
    source:'max', sourceKey:createHash('sha256').update('Учебный оригинал '+number).digest('hex'),
    kind:'invoice', reason:'payment', number, date:'2026-10-05',
    supplier:i < 2 ? 'Учебная фабрика' : 'Учебный цех', order:i < 2 ? 'Учебный заказ А' : 'Учебный заказ Б',
  }));
  const cards=[];
  for (const input of inputs) {
    const result=await api('cases',input); assert.equal(result.status,200,await result.clone().text());
    cards.push(await result.json());
  }
  assert.equal((await (await api('cases',inputs[0])).json()).id,cards[0].id);
  assert.equal((await (await api('cases?source=max&reason=payment&limit=1')).json()).total,3);
  const selection=cards.slice(0,2).map(({id,revision})=>({id,revision}));
  let command={requestId:randomUUID(),items:selection,reason:'receipt',note:'Оплату сверили отдельно. Проверить получение.'};
  if (process.argv.includes('--browser')) {
    const browser=await chromium.launch({executablePath:findBrowser(),headless:true});
    try {
      const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
      await page.goto(origin+'/app/');
      await page.locator('input[name=username]').fill(login.username);
      await page.locator('input[name=password]').fill(login.password);
      await page.getByRole('button',{name:'Войти',exact:true}).click();
      await page.getByRole('link',{name:'Разбор документов',exact:true}).first().click();
      await page.getByLabel('Поставщик',{exact:true}).fill('Учебная фабрика');
      await page.getByRole('button',{name:'Применить',exact:true}).click();
      await page.getByText('А-101',{exact:false}).first().waitFor();
      await page.waitForFunction(()=>!document.body.innerText.includes('Б-201'));
      assert.ok(await page.getByText('А-102',{exact:false}).first().isVisible());
      await page.locator('.board section[data-key="payment"]').getByRole('button',{name:'Выбрать все'}).click();
      await page.getByRole('button',{name:'Перенести в колонку'}).click();
      const dialog=page.getByRole('dialog');
      await dialog.getByLabel('Куда перенести').selectOption('receipt');
      await dialog.getByLabel('Почему переносите документы?',{exact:true}).fill(command.note);
      const response=page.waitForResponse(r=>r.url().endsWith('/document-review/route') && r.request().method()==='POST');
      await dialog.getByRole('button',{name:'Подтвердить перенос'}).click();
      const result=await response;
      assert.equal(result.status(),200);
      command=result.request().postDataJSON();
      assert.deepEqual(command.items.map(item=>item.id).sort(),selection.map(item=>item.id).sort());
      console.log('В Edge отобраны и перенесены две карточки одного поставщика.');
    } finally {await browser.close();}
  }
  const saved=await api('route',command); assert.equal(saved.status,200);
  const receipt=await saved.json();
  const retry=await api('route',command); assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),receipt);
  const conflict=await api('route',{...command,requestId:randomUUID(),items:[{id:cards[2].id,revision:1},selection[0]]});
  assert.equal(conflict.status,409);
  const left=await (await api('cases?reason=payment')).json();
  assert.deepEqual(left.items.map(c=>c.id),[cards[2].id]);
  assert.equal((await (await api('cases?reason=receipt')).json()).total,2);
  assert.deepEqual(await effects(),before);
  console.log('3 поступления, 2 переноса, повтор сохранённой команды, 409 без частичного переноса. Изменений в заявках, счетах, платежах, движениях и остатках: 0.');
});
