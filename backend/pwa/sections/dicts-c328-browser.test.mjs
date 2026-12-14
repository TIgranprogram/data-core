import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';
import { catalogGroups } from './products/catalog-groups.js';
const origin = 'http://c328.test';
const root = new URL('../', import.meta.url);
const css = (await readFile(new URL('index.html', root), 'utf8')).match(/<link[^>]*rel="stylesheet"[^>]*>/g).join('');
const baseGroup = catalogGroups[0];
const otherGroup = catalogGroups.find(g => g.type === baseGroup.type && g.groupNo !== baseGroup.groupNo);
const stamp = '2026-12-14T10:00:00.000Z';
const named = { name:'Учебный ответ', updatedAt:stamp };
const facets = [
  { id: 'value-1', ...named, parentId:'facet-1', mergeScope:'facet-1', duplicateKey:'facet-1|ответ' },
  { id: 'value-2', ...named, parentId:'facet-2', mergeScope:'facet-2', duplicateKey:'facet-2|ответ' },
  { id: 'value-3', ...named, parentId:'facet-1', mergeScope:'facet-1', duplicateKey:'facet-1|ответ' },
  { id: 'blocked', ...named, mergeScope:'facet-1', mergeBlocked:'Системное значение' },
];
const section = { id:'section-1', name:baseGroup.type };
const group = { id:'group-1', name:baseGroup.group, groupNo:baseGroup.groupNo, parentId:section.id };
const neighbor = { id:'group-2', name:otherGroup.group, groupNo:otherGroup.groupNo, parentId:section.id };
const fieldName = { key:'name', label:'Название', required:true };
const dictionary = (key,title,items,more={})=>({dict:{key,title,mergeBlocked:null,fields:[fieldName],columns:[],refs:{},...more},items});
test('C328: совместимые цели, старые ссылки, категории и повторное открытие', async (t) => {
 const browser = await chromium.launch({executablePath:findBrowser(),headless:true,args:['--disable-background-networking']});
 t.after(()=>browser.close());
 const page = await browser.newPage({viewport:{width:1093,height:614},deviceScaleFactor:1.25});
 page.setDefaultTimeout(4500);
 const writes=[],errors=[], external=[];
 page.on('pageerror', e => errors.push(e.message));
 let categoryState='empty', categoryRequests=0;
 const dictionaries={
   productFacetValues:dictionary('productFacetValues','Значения признаков',facets),
   productSections:dictionary('productSections','Разделы изделий',[section]),
   productGroups:dictionary('productGroups','Группы изделий',[group,neighbor],{fields:[fieldName,{key:'groupNo',label:'Номер'},{key:'parentId',label:'Раздел',type:'select',ref:'productSections',required:true}]}),
   passportPhrases:dictionary('passportPhrases','Тексты паспорта',[{id:'p-root',name:'Монтаж',section:'installation'},{id:'p-child',parentId:'p-root',name:'Учебный текст',text:'Текст',allCategories:true,mergeBlocked:'Перенос ссылок не поддерживается.'}]),
   colors:dictionary('colors','Цвета',[{id:'c1',name:'Учебный цвет',mergeScope:'',updatedAt:null},{id:'c2',name:'Учебный цвет 2',mergeScope:'',mergeBlocked:'История',mergeTargetBlocked:null,updatedAt:null}]),
 };
 const headers = () => ({'content-type':'application/json'});
 await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()), method=req.method();
   if(u.origin!==origin) {external.push(u.origin);return route.abort();}
   if(u.pathname==='/app/test.html') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8>'+css});
   if(u.pathname.startsWith('/app/')) {
     try{return route.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':'text/javascript',body:await readFile(new URL(u.pathname.slice(5),root))});}catch{return route.fulfill({status:404});}
   }
   if(u.pathname==='/api/categories') { categoryRequests++; return categoryState==='failure'?route.fulfill({status:500,headers:headers(),json:{message:'Сбой'}})
     : categoryState==='denied'?route.fulfill({status:403,headers:headers(),json:{message:'Нет прав'}})
       : route.fulfill({json:categoryState==='ready'?[{id:'c-a',name:'Каркас'},{id:'c-b',name:'Ограждение'}]:[]}); }
   if(u.pathname==='/api/showcase/study')return route.fulfill({json:{id:'study',composition:[]}});
   if(u.pathname==='/api/modules') {
     if(method==='POST'){const body=req.postDataJSON();writes.push({module:body});return route.fulfill({status:201,json:{id:'new-module',...body}});}
     return route.fulfill({json:writes.filter(x=>x.module).map(x=>({id:'new-module',...x.module}))});
   }
   if(u.pathname==='/api/dicts') return route.fulfill({json:{items:[{group:'Продукция',items:Object.values(dictionaries).map(x=>x.dict)}]}});
   const [,,,key,id,action]=u.pathname.split('/');
   if(dictionaries[key]){
     const d=dictionaries[key];
     if(key==='productGroups')d.dict.refs.productSections=[{value:section.id,label:section.name}];
     if(!id)return route.fulfill({json:d});
     const row=d.items.find(x=>x.id===id);
     if(!row)return route.fulfill({status:404});
     if(action==='usage')return route.fulfill({json:{tracked:true,busy:false,mergeBlocked:row.mergeBlocked}});
     if(action==='merge'&&method==='POST'){
       const body=req.postDataJSON();writes.push({merge:body});
       d.items=d.items.filter(x=>x.id!==id);
       return route.fulfill({json:{id:body.intoId,moved:1}});
     }
     if(method==='PATCH'){const body=req.postDataJSON();writes.push({id,body});Object.assign(row,body);}
     return route.fulfill({json:{...row,dictInfo:d.dict}});
   }
   return route.fulfill({json:{items:[],total:0}});
 });
 await page.addInitScript(()=>localStorage.setItem('dca_user',JSON.stringify({role:'admin'})));
 const enter=async (hash='')=>{
   await page.goto(origin+'/app/test.html'+hash);
   await page.reload();
 };
 const mountDicts=()=>page.evaluate(async()=>{
   const {mountDicts}=await import('/app/sections/dicts.js');
   const {current,onChange}=await import('/app/core/router.js');
   const view=mountDicts(current().params); window.dictView=view; document.body.append(view.el); onChange(({params})=>view.update(params));
 });
 const appendUsage=(id)=>page.evaluate(async id=>{
   const {dict}=await import('/app/sections/dicts.js');
   const row=await dict.get(id);
   const fields=await dict.form.fields(row);
   document.body.append(fields.find(x=>x.key==='_usage').widget().el);
 },id);
 await enter('#dicts?d=productFacetValues');await mountDicts();
 await page.getByText('Найдено 4 из 4').waitFor();
 assert.equal(await page.getByText('дубль · 2',{exact:true}).count(),2);
 await appendUsage('value-1');
 await page.getByRole('button',{name:'Объединить с…'}).click();
 const keep=page.getByLabel('Оставить',{exact:true});
 await keep.waitFor();
 assert.deepEqual(await keep.locator('option').evaluateAll(o=>o.map(x=>x.value)),['','value-3']);
 await keep.selectOption('value-3');
 await page.getByRole('button',{name:'Объединить',exact:true}).click();
 await page.getByText('Объединено: перенесено записей — 1').waitFor();
 assert.deepEqual(writes[0],{merge:{intoId:'value-3',expectedTargetUpdatedAt:stamp}});
 await enter('#dicts?d=productFacetValues');await mountDicts(); await page.getByText('Найдено 3 из 3').waitFor();
 assert.equal(await page.getByText('дубль · 2',{exact:true}).count(),0);
 await enter('#dicts?d=colors');await mountDicts();await page.getByText('Найдено 2 из 2').waitFor();await appendUsage('c1');
 await page.getByRole('button',{name:'Объединить с…'}).click();await keep.waitFor();
 assert.deepEqual(await keep.locator('option').evaluateAll(o=>o.map(x=>x.value)),['','c2']);
 await enter('#dicts?d=passportPhrases');await appendUsage('p-child');
 assert.equal(await page.getByRole('button',{name:'Объединить с…'}).count(),0);
 await page.getByText('Перенос ссылок не поддерживается.').waitFor();

 async function update(key,id,name) {
   await page.evaluate(async({key,id,name})=>{
     const {dict}=await import('/app/sections/dicts.js');
     const row=await dict.get(id);
     window.pending=dict.form.update(id,{name},row).catch(e=>{ if(!e.sessionCancelled) throw e; });
   },{key,id,name});
 }
 await enter('#dicts?d=productGroups');await mountDicts();await page.getByText('Найдено 2 из 2').waitFor();
 await page.getByText(group.name,{exact:true}).click();
 await page.evaluate(async () => {
   const { dict } = await import('/app/sections/dicts.js');
   const { current } = await import('/app/core/router.js');
   const { openCard } = await import('/app/ui/kit/card.js');
   openCard(dict, { id: current().params.open }, { close() {}, changed: () => void window.dictView.reload() });
 });
 const rename=page.locator('.drawer').getByRole('textbox',{name:'Новое значение'});
 const saveGroup=page.locator('.drawer').getByRole('button',{name:'Сохранить',exact:true});
 await rename.fill('Переименованная группа');
 await saveGroup.click();
 await page.getByRole('button',{name:'Отмена',exact:true}).last().click();
 assert.equal(writes.length,1);
 assert.equal(await rename.inputValue(),'Переименованная группа');
 await saveGroup.click();
 await page.getByRole('button',{name:'Сохранить вне каталога',exact:true}).click();
 await page.getByRole('button',{name:'Открыть запись',exact:true}).click();
 assert.match(page.url(),/open=group-1/);
 await page.locator('table').getByText('Переименованная группа',{exact:true}).waitFor();
 assert.equal(String(group.groupNo),String(baseGroup.groupNo));
 assert.equal(neighbor.name,otherGroup.group);
 await enter('#dicts?d=productGroups&of=dict&open=group-1');await mountDicts();
 await page.getByText('Переименованная группа',{exact:true}).waitFor();
 await enter('#dicts?d=productSections');await mountDicts();await page.getByText('Найдено 1 из 1').waitFor();
 await update('productSections',section.id,'Переименованный раздел');
 await page.getByText(/Групп, которые перейдут во вкладку «Вне каталога»: 1/).waitFor();
 await page.getByRole('button',{name:'Сохранить вне каталога',exact:true}).click();await page.evaluate(()=>window.pending);
 await enter('#dicts?d=productSections&of=dict&open=section-1');await mountDicts();await page.getByText('Переименованный раздел',{exact:true}).waitFor();
 assert.equal(neighbor.parentId,section.id);

 const moduleForm=()=>page.evaluate(async()=>{
   const {modules}=await import('/app/sections/modules.js');
   const {buildForm}=await import('/app/ui/kit/form.js');
   const view=buildForm(modules.form.fields());document.body.append(view.el);
 });
 await enter();await moduleForm();
 await page.getByText('Категорий модулей пока нет.',{exact:true}).waitFor();
 assert.match(await page.getByRole('link',{name:'Добавить категорию модуля'}).getAttribute('href'),/#dicts\?d=moduleCategories/);
 categoryState='denied';await enter();await moduleForm();
 await page.getByText('У вашей роли нет доступа к категориям модулей.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('link',{name:'Добавить категорию модуля'}).count(),0);
 categoryState='failure';await enter();await moduleForm();
 await page.getByText('Не загрузились категории модулей',{exact:true}).waitFor();
 categoryState='ready';
 await page.getByRole('button',{name:'Повторить',exact:true}).click();
 const categories=page.getByRole('combobox',{name:'Категория модуля'});
 await categories.waitFor();assert.equal(await categories.inputValue(),'');
 await categories.selectOption('c-b');
 await enter();await page.evaluate(async()=>{
   document.documentElement.dataset.theme='dark';
   const {mountCompositionFunnel}=await import('/app/sections/passports/book-composition-funnel.js');
   await mountCompositionFunnel(document.body,'study');
 });
 await page.getByText('Модуль (сборка)',{exact:true}).click();
 await page.getByRole('button',{name:'Создать модуль',exact:true}).click();
 await categories.waitFor();assert.equal(await categories.inputValue(),'');
 const create=page.getByRole('button',{name:'Создать и выбрать',exact:true});
 assert.equal(await create.isDisabled(),true);
 await page.getByRole('textbox',{name:'Название',exact:true}).fill('Учебный модуль');
 await page.getByRole('textbox',{name:'Обозначение (артикул)',exact:true}).fill('C328');
 await categories.selectOption('c-b');
 await create.click();
 await page.getByText('Создано — укажите количество и нажмите «В состав».',{exact:true}).waitFor();
 assert.deepEqual(writes.at(-1),{module:{name:'Учебный модуль',article:'C328',categoryId:'c-b'}});
 categoryState='denied';
 const priorCategoryRequests=categoryRequests;
 await enter();
 await page.evaluate(async()=>{
   const {openBookModules}=await import('/app/sections/passports/book-modules.js');
   openBookModules(document.body,{productId:'study',defaults:{modules:[]}},{
     save:async (payload)=>{window.savedManualModules=payload;},done:()=>{},isCurrent:()=>true,
   });
 });
 await page.getByRole('button',{name:'Добавить модуль',exact:true}).click();
 await page.getByRole('textbox',{name:'Название',exact:true}).fill('Печатная строка модуля');
 await page.getByRole('textbox',{name:'Количество, шт.',exact:true}).fill('2');
 await page.getByRole('button',{name:'Сохранить модули',exact:true}).click();
 await page.waitForFunction(()=>window.savedManualModules);
 assert.equal((await page.evaluate(()=>window.savedManualModules)).modules[0].name,'Печатная строка модуля');
 assert.equal(categoryRequests,priorCategoryRequests);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
});
