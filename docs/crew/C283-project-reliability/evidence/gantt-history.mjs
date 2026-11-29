import assert from 'node:assert/strict';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

await withTestApp(async (origin, db, credentials) => {
  const insert = async (name, row) => (await db.collection(name).insertOne({ deletedAt: null, ...row })).insertedId;
  const orderId = await insert('salesorders', { orderNo:'C053', title:'Учебный заказ', customer:'Учебный', stage:'production' });
  const incomeId = await insert('incomes', { orderId, title:'Учебная позиция', qty:1 });
  const workTypeId = await insert('worktypes', { name:'Учебная сборка' });
  const personId = await insert('persons', { lastName:'Учебный', firstName:'Мастер', workTypeIds:[workTypeId] });
  const oid = () => new orderId.constructor();
  const stepId = oid(), otherId = oid();
  const planId = await insert('orderlineplans',{ incomeId, rev:1, createdAt:new Date(), steps:[
    { _id:stepId, workTypeId, hours:4 },{ _id:otherId, workTypeId, hours:2 },
  ], parts:[] });
  const browser = await chromium.launch({ executablePath:findBrowser(),headless:true });
  try {
    const page = await browser.newPage({ viewport:{width:1440,height:1000},serviceWorkers:'block' });
    page.setDefaultTimeout(10000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin+'/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button',{name:'Войти',exact:true}).click();
    await page.locator('.login-card').waitFor({state:'hidden'});
    await page.goto(origin+'/app/#work?view=gantt');
    const bar = page.locator('.k-pl-bar[data-bar="'+stepId+'"]');
    await page.locator('.k-pl-node').first().waitFor();
    for(let i=0; i<6 && !(await bar.count()); i++) {
      await page.locator('.k-pl-node[aria-expanded=false]').first().click();
    }
    await bar.click();
    const panel = page.locator('.drawer');
    const oldStart = await panel.locator('[name=start]').inputValue();
    const next = new Date(oldStart+'T12:00:00Z');
    do { next.setUTCDate(next.getUTCDate()+1); } while ([0,6].includes(next.getUTCDay()));
    const nextDay = next.toISOString().slice(0,10);
    await panel.locator('[name=end]').fill(nextDay);
    await panel.locator('[name=start]').fill(nextDay);
    await panel.locator('[name=assigneeId]').selectOption(String(personId));
    const path = '/api/orderline-plans/'+planId+'/steps/'+stepId;
    const response = page.waitForResponse(r => new URL(r.url()).pathname===path && r.request().method()==='PATCH');
    await panel.getByRole('button',{name:'Сохранить',exact:true}).click();
    assert.equal((await response).status(),200);
    await panel.waitFor({ state:'hidden' });
    const saved = await db.collection('orderlineplans').findOne({_id:planId});
    assert.equal(String(saved.steps[0].assigneeId),String(personId));
    assert.equal(saved.steps[0].plan.start.toISOString().slice(0,10),nextDay);
    await page.goto(origin+'/app/#work?view=gantt&of=wsstep&open='+stepId);
    await page.reload();
    assert.equal(await panel.locator('[name=start]').inputValue(),nextDay);
    assert.equal(await panel.locator('[name=assigneeId]').inputValue(),String(personId));
    const audit = await db.collection('auditlogs').findOne({action:'orderlineplan.step',entityId:planId});
    assert.ok(audit);
    if (process.argv.includes('--before')) {
      assert.equal(await panel.getByText('История переносов',{exact:true}).count(),0);
      assert.equal(audit.details.before,undefined);
      console.log('До: сроки и исполнитель сохранены, после открытия исходное состояние и действие возврата отсутствуют.');
      return;
    }
    await panel.getByText('История переносов',{exact:true}).waitFor();
    await panel.getByText(new RegExp(credentials.TEST_ADMIN_USERNAME+' ·')).waitFor();
    await panel.getByText(/Не назначен → Учебный Мастер/).waitFor();
    for (const [width, colorScheme] of [[1440, 'light'], [1024, 'dark']]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
      await panel.getByRole('button', { name: 'Вернуть прежние значения', exact: true }).scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const output = new URL('./gantt-history-' + colorScheme + '.png', import.meta.url);
      await page.screenshot({ path: fileURLToPath(output), animations: 'disabled' });
    }
    assert.deepEqual(audit.details.meta.fields,['dates','assigneeId']);
    assert.equal(audit.details.before.automatic,true);
    const command = (url, body) => page.evaluate(async ({url,body}) => {
      const {api} = await import('/app/core/api.js');
      try { return { status:200, result:await api(url,{method:'PATCH',body}) }; }
      catch (e) { return { status:e.status }; }
    }, {url,body});
    const route = path.slice(4);
    const other = '/orderline-plans/'+planId+'/steps/'+otherId;
    assert.equal((await command(other,{rev:2,restoreFrom:String(audit._id)})).status,404);
    const hidden = await db.collection('auditlogs').insertOne({action:'orderlineplan.step',entityType:'OrderLinePlan',entityId:planId,
      userName:'Прежний мастер',createdAt:new Date(),details:{after:{bar:{stepId:String(stepId),start:oldStart,end:oldStart,assigneeId:null}}}});
    assert.equal((await command(route,{rev:2,restoreFrom:String(hidden.insertedId)})).status,400);
    assert.equal((await command(other,{rev:2,hours:3})).status,200);
    async function undo(status) {
      await panel.getByRole('button',{name:'Вернуть прежние значения',exact:true}).click();
      const reply = page.waitForResponse(r=>new URL(r.url()).pathname===path && r.request().method()==='PATCH');
      await page.getByRole('button',{name:'Вернуть',exact:true}).click();
      assert.equal((await reply).status(),status);
    }
    await undo(409);
    await panel.getByText('План изменился. Откройте шаг заново.').waitFor();
    assert.equal(String((await db.collection('orderlineplans').findOne({_id:planId})).steps[0].assigneeId),String(personId));
    await page.reload();
    await panel.getByText(/Прежние значения неизвестны/).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Вернуть прежние значения'}).count(),1);
    await undo(200);
    await panel.waitFor({state:'hidden'});
    await page.goto(origin+'/app/#work?view=gantt&of=wsstep&open='+stepId);
    await page.reload();
    assert.equal(await panel.locator('[name=assigneeId]').inputValue(),'');
    assert.equal(await panel.locator('[name=start]').inputValue(),oldStart);
    const restored = await db.collection('orderlineplans').findOne({_id:planId});
    assert.equal(restored.rev,4);
    assert.equal(restored.steps[0].plan,undefined);
    assert.equal(restored.steps[0].assigneeId,undefined);
    assert.equal(restored.steps[1].hours,3);
    assert.equal(await db.collection('auditlogs').countDocuments({'details.meta.restoredFrom':String(audit._id)}),1);
    const logs = db.collection('auditlogs');
    const previousLogCount = await logs.countDocuments({entityId:planId});
    const previousValidator = (await db.listCollections({name:'auditlogs'}).next()).options?.validator || {};
    try {
      await db.command({collMod:'auditlogs',validator:{action:{$ne:'orderlineplan.step'}}});
      assert.equal((await command(route,{rev:4,start:nextDay,end:nextDay})).status,500);
    } finally { await db.command({collMod:'auditlogs',validator:previousValidator}); }
    const same = await db.collection('orderlineplans').findOne({_id:planId});
    assert.equal(same.rev,4);
    assert.equal(same.steps[0].plan,undefined);
    assert.equal(await logs.countDocuments({entityId:planId}),previousLogCount);
    if (process.argv.includes('--openapi')) {
      const root = new URL('../../../../',import.meta.url);
      const req = createRequire(new URL('backend/package.json',root));
      const result = spawnSync(process.execPath,['-r',req.resolve('ts-node/register'),fileURLToPath(new URL('backend/src/export-openapi.ts',root)),
        fileURLToPath(new URL('tools/logs/c053-openapi.json',root))], { stdio:'inherit',windowsHide:true });
      assert.equal(result.status,0);
    }
    console.log('C053 Э5: перенос и автор видны после открытия. Чужой шаг 404, прежняя запись 400, старая вкладка 409, явный возврат 200; автоматические даты восстановлены, чужая правка сохранена.');
  } finally { await browser.close(); }
});
