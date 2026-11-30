// Учебный файл с неверным расширением — обычная причина запроса человеку.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { createPult } from '../../../../pult/server.mjs';
import { jsonAtomic, openRoot, saveArrival, sha256, uid } from '../../../../tools/document-intake/store.mjs';
import { analyze, saveDraft } from '../../../../tools/document-intake/analysis.mjs';
import { withOccurrence } from '../../../../tools/document-intake/max-origin-date.mjs';

const repo=fileURLToPath(new URL('../../../../',import.meta.url));
await withTestApp(async (origin, db, credentials) => {
  const tmp=await mkdtemp(path.join(tmpdir(),'datacore-c287-original-'));
  const inbox=path.join(tmp,'docs');
  const server=createPult({root:repo,stateDir:path.join(tmp,'settings'),machine:{},
    statusFn:async()=>({gateFiles:[],branch:'Учебная копия',docker:false}),
    documentIntake:{secureSession:null,pickFolder:async()=>inbox}});
  let browser;
  try {
    const pult='http://127.0.0.1:'+await server.listen(0);
    const apiBase=origin+'/api';
    const login={username:credentials.TEST_ADMIN_USERNAME,password:credentials.TEST_ADMIN_PASSWORD};
    async function local(action,body) {
      const res=await fetch(pult+'/api/document-intake/'+action,{method:body?'POST':'GET',
        headers:{'X-Pult-Token':server.token,Origin:pult,'Content-Type':'application/json'},
        ...(body && {body:JSON.stringify(body)})});
      assert.ok(res.ok,action+' '+res.status+' '+(res.ok?'':await res.text())); return res.json();
    }
    const post=async (action,body)=>local(action,{...body,revision:(await local('status')).revision});
    await post('settings',{apiBase,modelBase:'http://127.0.0.1:1235/v1',model:'Учебная модель'});
    await post('folder',{}); await post('login',login);
    const auth=await fetch(apiBase+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(login)});
    assert.equal(auth.status,200);
    const {access}=await auth.json();
    const store=await openRoot(inbox,{create:false});
    const bytes=Buffer.from('%PDF-1.4\nУчебная проверка расширения.\n%%EOF');
    const filename='Учебная книга с неверным расширением.xlsx';
    await writeFile(path.join(store.folders.inbox,filename),bytes);
    await analyze({root:inbox,apiBase,token:access,model:'Учебная модель'},{stableMs:0});
    const handoff=await post('reviewqueue',{});
    assert.equal(handoff.sent,1,JSON.stringify(handoff)); assert.equal((await post('reviewqueue',{})).sent,0);
    const report=await local('reviewreport');
    const row=report.items.find(x=>x.name===filename);
    assert.match(row.reviewCaseId,/^[a-f0-9]{24}$/);
    const cases=await (await fetch(apiBase+'/supply/document-review/cases?reason=conflict',{headers:{Authorization:'Bearer '+access}})).json();
    assert.equal(cases.items.length,1); assert.equal(cases.items[0].id,row.reviewCaseId); assert.equal(cases.items[0].sourceKey,sha256(bytes));
    assert.ok(!JSON.stringify(cases).includes(filename));
    browser=await chromium.launch({executablePath:findBrowser(),headless:true});
    const context=await browser.newContext({serviceWorkers:'block'});
    await context.route(pult+'/api/status',route=>route.continue({headers:{...route.request().headers(),'x-pult-chain':'test'}}));
    const page=await context.newPage();
    await page.goto(origin+'/app/');
    await page.evaluate(port=>localStorage.setItem('dc-review-pult-port',port),new URL(pult).port);
    await page.locator('input[name=username]').fill(login.username); await page.locator('input[name=password]').fill(login.password);
    await page.getByRole('button',{name:'Войти',exact:true}).click();
    await page.getByRole('link',{name:'Разбор документов',exact:true}).first().click();
    await page.locator('.tcard').first().click();
    const link=page.getByRole('link',{name:'Найти оригинал в моём Пульте'});
    const dest=new URL(await link.getAttribute('href'));
    assert.equal(dest.origin,pult);
    const [popup]=await Promise.all([context.waitForEvent('page'),link.click()]);
    await popup.getByText('Открыто поступление из журнала разбора.').waitFor();
    await popup.locator('.intake-report-doc').filter({hasText:filename}).waitFor();
    const params=new URLSearchParams(dest.hash.split('?')[1]); params.set('reviewCase','111111111111111111111111');
    await popup.goto('about:blank'); await popup.goto(pult+'/#document-intake?'+params);
    await popup.getByText(/Поступление недоступно/).waitFor();
    assert.equal(await popup.locator('.intake-report-doc').filter({hasText:filename}).count(),0);
    assert.equal(await db.collection('supplyinvoices').countDocuments(),0);
    console.log('Пульт передал учебный спорный оригинал один раз. Владелец открыл исходное поступление с сайта. Подмена карточки скрыла оригинал. Счетов создано 0.');
    // Продолжаем с уже проверенного локального черновика, как после разбора первички на рабочем ПК.
    const who=await (await fetch(apiBase+'/auth/me',{headers:{Authorization:'Bearer '+access}})).json();
    const owner=who.id;
    assert.ok(owner);
    const organizations=db.collection('organizations');
    const supplier=await organizations.insertOne({name:'Поставщик учебной поставки',type:['supplier'],inn:'7707083893',deletedAt:null});
    const payer=await organizations.insertOne({name:'Получатель учебной поставки',isOurCompany:true,inn:'7736050003',deletedAt:null});
    const sample=Buffer.from('%PDF-1.4\nУчебный архив MAX C287\n%%EOF');
    const name='Счёт учебной поставки.pdf', hash=sha256(sample), arrivalId=uid();
    const localFolder=path.join(store.folders.ready,arrivalId);
    await mkdir(localFolder);
    await writeFile(path.join(localFolder,name),sample);
    await saveArrival(store,{workflow:'c171',name,hash,arrivalId,batchId:uid(),createdAt:'2026-11-30T19:00:00.000Z',
      state:'ready',reviewOwner:owner,reviewTarget:apiBase});
    await saveDraft(store,{workflow:'c171',hash,owner,target:apiBase,version:1,issues:[],kind:'supplier_invoice',state:'checked',
      proposal:{kind:'supplier_invoice',number:'УЧ-287',date:'2026-10-10',currency:'RUB',gross:150,vat:{mode:'none',rate:null,amount:null},
        lines:[{title:'Опора',unit:'шт',qty:3,unitPrice:50,amount:150}]},parties:{supplierId:String(supplier.insertedId),payerCompanyId:String(payer.insertedId)}});
    const group='СПОРТИН-ЮГ счета 2026';
    await mkdir(path.join(inbox,'.max-invoices'),{recursive:true});
    await jsonAtomic(path.join(inbox,'.max-invoices',hash+'.json'),withOccurrence({name,size:sample.length,groups:[group]},
      {group,at:'2026-11-30T19:00:00.000Z',messageId:'учебная-отправка'}));
    await popup.goto(pult+'/#document-intake');
    await popup.getByRole('button',{name:'Сверить счета MAX…'}).click();
    const apply=popup.getByRole('button',{name:'Применить к показанным счетам'});
    await apply.waitFor();
    assert.equal(await db.collection('supplyinvoices').countDocuments(),0);
    const result=popup.waitForResponse(r=>r.url().endsWith('/document-intake/maxapply') && r.request().method()==='POST');
    await apply.click();
    const ack=await result;
    assert.equal(ack.status(),200);
    const batch=await ack.json();
    assert.equal(batch.confirmed,1,JSON.stringify(batch));
    assert.equal(await db.collection('supplyinvoices').countDocuments({'maxConfirmation.stage':'received_direct'}),1);
    for(const coll of ['supplyinvoicepayments','stockmovements','storageitems','photos']) assert.equal(await db.collection(coll).countDocuments(),0,coll);
    console.log('Кнопки штатного Пульта показали предварительный список и зарегистрировали исторический счёт в «Получено» на тестовом сайте. Оригинал остался в локальной папке.');
  } finally {await browser?.close(); await server.close(); await rm(tmp,{recursive:true,force:true});}
});
