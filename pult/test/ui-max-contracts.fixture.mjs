// Синтетическая очередь. Команды, личная сессия MAX и сайт не запускаются.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {chromium} from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import {createPult} from '../server.mjs';

test('C377 · договор после сверки, повтор, недоступная книга и выход',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'c377-ui-'));
  const apiBase='http://127.0.0.1:3102/api';
  const owner='b'.repeat(24);
  const claims=Buffer.from(JSON.stringify({sub:owner,exp:Math.floor(Date.now()/1000)+600})).toString('base64url');
  const access='e30.'+claims+'.fixture';
  await fs.writeFile(path.join(root,'document-intake.json'),JSON.stringify({root:'',apiBase,modelBase:'http://127.0.0.1:1235/v1',model:'fixture'}));
  const pult=createPult({stateDir:root,machine:{},statusFn:async()=>({gateFiles:[],branch:'C377',docker:false}),
    documentIntake:{secureSession:null,fetchFn:async()=>Response.json({access,user:{id:owner,baseRole:'manager',canMoney:true}})}});
  let browser;
  t.after(async()=>{await browser?.close();await pult.close();await fs.rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+await pult.listen(0);
  for (const action of ['ordersprepare','orderssend']) {
    const url=origin+'/api/document-intake/'+action;
    const post=async (from,token,revision=0)=>(await fetch(url,{method:'POST',
      headers:{Origin:from,'Content-Type':'application/json','x-pult-token':token},body:JSON.stringify({revision})})).status;
    assert.equal(await post(origin,'wrong'),401);
    assert.equal(await post('https://example.invalid',pult.token),403);
    assert.equal(await post(origin,pult.token,10),409);
    assert.equal(await post(origin,pult.token),401);
    pult.jobs.set('fixture',{state:'running',risk:'prod-write'});
    try {assert.equal(await post(origin,pult.token),409);} finally {pult.jobs.delete('fixture');}
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(7500);
  let writes=0;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin)return r.abort();
    if(url.pathname==='/api/document-intake/ordersprepare')return r.fulfill({json:{target:apiBase,confirmationId:'fixture',items:[
      {hash:'a'.repeat(64),orderNo:'75',customer:'Учебный заказчик',company:'СИЮ',photos:1,reason:writes?'Уже загружен':'',
       lines:[{title:'Позиция <img src=x>',qty:2,unit:'шт',photos:1}]},
      {name:'Заказ №34.xlsx',reason:'Пустая позиция'}]}});
    if(url.pathname==='/api/document-intake/orderssend'){
      const data=r.request().postDataJSON();
      assert.equal(data.confirmationId,'fixture');assert.equal(data.hash,'a'.repeat(64));
      writes++;
      return r.fulfill({json:{orderNo:'75',photos:1,lines:1}});
    }
    return r.continue();
  });
  await page.goto(origin);
  const btn=name=>page.getByRole('button',{name,exact:true});
  await page.getByRole('button',{name:/^.*Сайт\s*\d+$/}).first().click();
  await page.getByRole('heading',{name:'Забрать заказы из MAX'}).waitFor();
  await page.getByRole('button',{name:/Разбор документов/}).click();
  const aside=page.getByRole('complementary',{name:'Настройки и отчёт разбора документов'});
  await aside.getByRole('button',{name:'Настройки',exact:true}).click();
  await aside.getByRole('textbox',{name:'Логин',exact:true}).fill('manager');
  await aside.getByLabel('Пароль',{exact:true}).fill('example');
  await aside.getByRole('button',{name:'Войти',exact:true}).click();
  await btn('Сверить с сайтом').click();
  await page.locator('.max-contracts summary').first().click();
  await page.getByText('Пустая позиция',{exact:true}).first().waitFor();
  assert.equal(await page.locator('.max-contracts img').count(),0);
  assert.equal(writes,0);
  if(process.env.C377_PROOF)await page.screenshot({path:process.env.C377_PROOF});
  await btn('Создать договор без заказа').click();
  await page.getByText(/сохранён без заказа/).waitFor();
  await page.getByText('Уже загружен',{exact:true}).waitFor();
  assert.equal(writes,1);
  assert.equal(await btn('Создать договор без заказа').count(),0);
  await aside.getByRole('button',{name:/Выйти/}).click();
  await page.locator('.max-contracts summary').first().waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});
