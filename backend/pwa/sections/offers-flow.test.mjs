import {chromium} from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import {findBrowser} from '../../../tools/browser-path.mjs';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
test('Интеграция реестра КП', async t => {
  const b = await chromium.launch({executablePath:findBrowser()});
  t.after(() => b.close());
  const page = await b.newPage({viewport:{width:1540,height:940},serviceWorkers:'block'});
  page.setDefaultTimeout(4000);
  const base='http://127.0.0.1:4362';
  const user={id:'test',role:'manager',sections:['offers'],canMoney:true};
  const companyId='111111111111111111111111';
  const offer={id:'222222222222222222222222',customer:'Клиент',companyId,companyName:'СИЮ',objectName:'Зона',number:'КП-1',total:12500,status:'draft',
    versions:[{by:'Автор',at:'2026-01-02',reason:'Уточнение цены'}],
    items:[{productName:'Стул',quantity:1,unit:'шт',unitPrice:12500,photoUrl:'/uploads/test.png'}]};
  const copy={...offer,id:'333333333333333333333333',number:'КП-2'};
  const {versions,...registryOffer}=offer;
  const calls=[],writes=[],errors=[],details=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(user=>{
    if(location.search==='?readonly')user.canMoney=false;
    localStorage.setItem('dca_user',JSON.stringify(user));
    localStorage.setItem('dca_refresh','synthetic');localStorage.setItem('dca_access','synthetic');
  }, user);
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),p=u.pathname;
    if(u.origin!==base)return r.abort();
    if(p.startsWith('/app/')){
      const f=p.slice(5)||'index.html';
      const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.woff2':'font/woff2'};
      try{return await r.fulfill({contentType:mime[extname(f)]||'application/octet-stream',body:await readFile(new URL('../'+f,import.meta.url))});}
      catch{return r.fulfill({status:404});}
    }
    if(p==='/uploads/test.png')return r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
    if(r.request().method()!=='GET'){
      writes.push([r.request().method(),p,r.request().postDataJSON()]);
      return r.fulfill({json:copy});
    }
    if(p==='/api/auth/me')return r.fulfill({json:user});
    if(p==='/api/offers/companies')return r.fulfill({json:[{id:companyId,name:'СИЮ'}]});
    if(p==='/api/offers/'+offer.id){
      details.push(p);
      return r.fulfill({json:offer});
    }
    if(p==='/api/offers/'+copy.id)return r.fulfill({json:copy});
    if(p==='/api/offers'){
      calls.push(Object.fromEntries(u.searchParams));
      return r.fulfill({json:{items:[registryOffer],total:1,page:1,limit:50,customers:['Клиент']}});
    }
    return r.fulfill({json:{items:[],total:0,page:1,limit:50}});
  });
  const click=name=>page.getByRole('button',{name,exact:true}).last().click();
  const text=name=>page.getByText(name,{exact:true}).last().click();
  const open=()=>page.goto(base+'/app/#offers');
  try{
  await open();
  const filtered=page.waitForResponse(r=>new URL(r.url()).searchParams.get('period')==='30');
  for(const [name,value] of [['Все заказчики','Клиент'],['Все наши фирмы',companyId],['Все статусы','draft'],['Весь период','30']]){
    await page.getByLabel(name,{exact:true}).selectOption(value);
  }
  await filtered;
  assert.deepEqual(calls.at(-1),{customer:'Клиент',companyId,status:'draft',period:'30',page:'1',limit:'25',sort:'-date'});
  await page.locator('.registry-toggle').first().click();
  await page.waitForFunction(()=>document.querySelector('.registry-preview img')?.naturalWidth>0);
  const subtitle = row => page.evaluate(async r => {
    const {offers}=await import('/app/sections/offers.js');
    return offers.list.card.sub(r);
  },row);
  assert.match(await subtitle({total:0,items:[{unitPrice:0,total:0}]}),/0,00\s*₽/);
  assert.match(await subtitle({total:0,items:[{unitPrice:null,total:0}]}),/без цены/);
  assert.match(await subtitle({total:null}),/без цены/);
  if(process.env.C363_SHOTS){
    for(const theme of ['light','soft','dark']){
      await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
      await page.screenshot({path:process.env.C363_SHOTS+'/registry-'+theme+'.png',animations:'disabled'});
    }
  }
  await page.locator('.registry-actions').getByText('Ещё').click();
  await text('История версий');
  await page.getByText(versions[0].by+' · '+versions[0].reason).waitFor();
  assert.ok(details.includes('/api/offers/'+offer.id));
  await click('Закрыть');
  await page.locator('.registry-actions').getByText('Ещё').click();
  await text('Создать копию');
  await click('Создать копию');
  await page.waitForURL(/open=333/);
  assert.deepEqual(writes,[['POST',`/api/offers/${offer.id}/copy`,{companyId,markupPercent:0}]]);
  await open();
  await page.reload();
  await page.getByRole('button', { name: /Другие способы/ }).click();
  await page.getByRole('menuitem', { name: 'Расширенная форма' }).click();
  const lines=page.locator('.of-line');
  await lines.waitFor();
  const lineName=lines.getByLabel('Название *',{exact:true});
  assert.equal(await lineName.inputValue(),'');
  await page.locator('[name=companyId]').selectOption(companyId);
  await page.locator('[name=customer]').fill('Заказчик тест');
  await click('Создать');
  await page.getByText('В строках укажите название и количество').first().waitFor();
  assert.equal(writes.length,1,'Пустая позиция не должна отправляться на сервер');
  await click('Добавить позицию');
  await page.getByLabel('Название',{exact:true}).fill('Скамья');
  await page.getByLabel('Цена за единицу, ₽',{exact:true}).fill('16300');
  await click('Добавить в КП');
  assert.equal(await page.locator('.of-line').count(),1);
  await click('Создать');
  await page.waitForURL(/open=333/);
  assert.equal(writes.length,2);
  const [method,path,body]=writes[1];
  assert.equal(method,'POST');
  assert.equal(path,'/api/offers');
  assert.equal(body.customer,'Заказчик тест');
  assert.equal(body.companyId,companyId);
  assert.deepEqual(body.items,[{productName:'Скамья',quantity:1,unit:'шт',unitPrice:16300}]);
  user.canMoney=false;
  await page.goto(base+'/app/?readonly#offers');
  await page.locator('.registry-toggle').first().click();
  await page.locator('.registry-preview tbody').waitFor();
  assert.equal(await page.getByRole('button',{name:'+ КП',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:/Другие способы/}).count(),0);
  assert.doesNotMatch(await subtitle(offer),/₽|без цены|12\s*500/);
  assert.doesNotMatch(await page.locator('.registry-preview').innerText(),/Редактировать|PDF|Ещё|Итого|₽/);
  assert.deepEqual(errors,[]);
  }catch(e){console.log(errors,(await page.locator('body').innerText()).slice(-800),writes);throw e;}
});
