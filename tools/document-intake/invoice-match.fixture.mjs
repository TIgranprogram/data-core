// Isolated OS process, temporary uploads and real authenticated Nest endpoints.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withTestApp } from '../isolated-test-app.mjs';
import { analyze, compareSavedInvoice, getDraft } from './analysis.mjs';
import { openRoot, sha256 } from './store.mjs';

const { Workbook } = createRequire(new URL('../../backend/package.json',import.meta.url))('exceljs');
await withTestApp(async (origin, db, credentials) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dc-invoice-comparison-'));
  try {
    const options = {root,apiBase:origin+'/api',scope:'incoming'};
    const json = async (url,body,access) => {
      const response = await fetch(options.apiBase+url,{method:'POST',headers:{'content-type':'application/json',
        ...(access ? {authorization:'Bearer '+access} : {})}, body:JSON.stringify(body)});
      const data=await response.json(); assert.ok(response.ok,JSON.stringify(data)); return data;
    };
    const {access:admin} = await json('/auth/login',{username:credentials.TEST_ADMIN_USERNAME,password:credentials.TEST_ADMIN_PASSWORD});
    const user = { username:'c284-manager', password:'Local-C284-Manager-Only' };
    await json('/admin/users',{...user,role:'manager'},admin);
    const {access} = await json('/auth/login',user);
    options.token = access;
    const seller = {name:'Учебный поставщик',inn:'7707083893',type:['supplier'],isOurCompany:false,deletedAt:null};
    const buyer = {name:'Учебная компания',inn:'7702070139',isOurCompany:true,deletedAt:null};
    const {insertedIds} = await db.collection('organizations').insertMany([seller,buyer],{writeConcern:{w:'majority'}});
    const store = await openRoot(root);
    const number='У17', date='2026-11-20';
    const title='Счёт на оплату № '+number+' от 20.11.2026';
    const s='Поставщик '+seller.name+' ИНН '+seller.inn, b='Плательщик '+buyer.name+' ИНН '+buyer.inn;
    const line='Гайка 2 шт 60,00 120,00', total='Всего 120,00 руб.', tax='В том числе НДС 20% 20,00';
    const pdfFile=path.join(store.folders.inbox,'Счёт.pdf');
    const script="import fitz,sys;d=fitz.open();p=d.new_page();p.insert_font(fontname='local',fontfile='C:/Windows/Fonts/arial.ttf');p.insert_textbox(fitz.Rect(40,40,550,780),sys.argv[2],fontname='local',fontsize=11);d.save(sys.argv[1]);d.close()";
    execFileSync('python',['-c',script,pdfFile,[title,s,b,line,total,tax].join('\n')],{windowsHide:true});
    const pdf=await fs.readFile(pdfFile);
    const sourceSha256=sha256(pdf);
    const form=new FormData();form.append('file',new Blob([pdf],{type:'application/pdf'}),'invoice.pdf');
    const uploaded=await fetch(options.apiBase+'/photos/intake/source-c284-comparison?sha256='+sourceSha256,{
      method:'POST',headers:{authorization:'Bearer '+access},body:form});
    const photo=await uploaded.json();assert.ok(uploaded.ok,JSON.stringify(photo));
    const receipt=await json('/supply/invoices/intake',{uid:'c284-comparison',sourceSha256,fileId:photo.fileId,
      supplierId:String(insertedIds[0]),payerCompanyId:String(insertedIds[1]),no:number,date,currency:'RUB',gross:120,
      vatMode:'included',vatRate:20,vatAmount:20,lines:[{rowKey:'1',title:'Гайка',qty:2,unit:'шт',unitPrice:60,amount:120}]},access);
    assert.ok(receipt.invoiceId);
    const wb=async (name, numberText, item, price, gross, vat) => {
      const book=new Workbook(),ws=book.addWorksheet('Счёт');
      for(const one of [numberText,s,b]) ws.addRow([one]);
      ws.addRow(['Валюта','RUB']); ws.addRow(['Наименование','Количество','Ед. изм.','Цена','Сумма']);
      ws.addRow([item,2,'шт',price,gross]); ws.addRow(['В том числе НДС 20%',vat]);ws.addRow(['Итого к оплате',gross]);
      await book.xlsx.writeFile(path.join(store.folders.inbox,name));
    };
    await wb('Счёт.xlsx',title,'Гайка',60,120,20);
    await wb('Другой товар.xlsx',title,'Винт',60,120,20);
    await wb('Другой итог.xlsx',title,'Гайка',90,180,30);
    await wb('Ошибочный НДС.xlsx',title,'Гайка',60,120,19);
    await wb('Новый номер.xlsx',title.replace(number,'У18'),'Гайка',60,120,20);
    const quote=text=>({page:1,quote:text}),fact=(value,text)=>({value,...quote(text)});
    const raw={kind:'supplier_invoice',kindEvidence:quote(title),number:fact(number,title),date:fact(date,title),
      seller:{name:seller.name,inn:seller.inn,...quote(s)},buyer:{name:buyer.name,inn:buyer.inn,...quote(b)},
      currency:fact('RUB','руб.'),gross:fact(120,total),revision:null,vat:{mode:'included',rate:20,amount:20,...quote(tax)},
      lines:[{title:'Гайка',qty:2,unit:'шт',unitPrice:60,amount:120,...quote(line)}],doubts:[]};
    const collections=['supplyinvoices','supplyrequests','photos','stockmovements','invoicepayments'];
    const snapshot=()=>Promise.all(collections.map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
    const before=await snapshot();
    const batch=await analyze(options,{stableMs:0,propose:async()=>raw});
    const items=Object.fromEntries(batch.items.map(x=>[x.name,x]));
    const compare=(name,patch={})=>compareSavedInvoice({...options,arrivalId:items[name].arrivalId,version:items[name].version,...patch});
    for (const name of ['Счёт.pdf','Счёт.xlsx','Счёт.xlsx']) {
      const result=await compare(name);assert.equal(result.status,'matched',name+' '+JSON.stringify(result));assert.equal(result.invoiceId,receipt.invoiceId);
    }
    const facts=(await getDraft({...options,arrivalId:items['Счёт.xlsx'].arrivalId})).workbook.money;
    assert.ok(facts.evidence.some(cell=>cell.address==='B8' && cell.value==='120'));
    assert.equal((await compare('Другой товар.xlsx')).status,'conflict');
    assert.equal((await compare('Другой итог.xlsx')).status,'conflict');
    assert.equal((await compare('Новый номер.xlsx')).status,'none');
    await assert.rejects(compare('Ошибочный НДС.xlsx'),{code:'QUESTION'});
    await assert.rejects(compare('Счёт.xlsx',{version:999}),{code:'VERSION'});
    await assert.rejects(compare('Счёт.xlsx',{token:admin}),{code:'ACTOR'});
    assert.deepEqual(await snapshot(),before);
    console.log('PASS: один учтённый счёт создан штатной поставкой PDF. PDF и XLSX подтвердили один ID, повтор и пять проверок расхождений/прав сохранили строки Mongo.');
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
