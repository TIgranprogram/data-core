import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '../design-checks/node_modules/playwright-core/index.mjs';
import {openRoot, sha256} from './store.mjs';
import {auditMaxFiles, auditMaxInstances, retryMaxInstances, refreshMaxFiles, reconcileMaxFiles} from './max-files-audit.mjs';

test('Имена в разных группах и одинаковые имена не подтверждают покрытие',()=>{
  const matches = new Map([['с.pdf',[{hash:'1',owned:false,intact:true}]],['д.pdf',[{hash:'2',owned:true,intact:true}]]]);
  const result = reconcileMaxFiles(['С .PDF','д.pdf','д.pdf','е.xlsx'],matches,[['е.xlsx','повтор']],true);
  assert.equal(result.verifiedCount,0);
  assert.deepEqual(result.rows.map(r=>r.state),['группа не подтверждена','совпадение имён — проверить документы','отсутствует локальная квитанция']);
  assert.equal(reconcileMaxFiles([],new Map(),[],false).status,'требуется сверка');
  assert.equal(reconcileMaxFiles([],matches,[],true).status,'требуется сверка');
});

test('Независимая вкладка в Edge и SHA оригинала', async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dc-audit-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=await openRoot(root,{localized:true}), group='СПОРТИН-ЮГ счета 2026';
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<button id="group"></button><button aria-controls="files">Файлы</button><div id="files" style="height:130px;overflow:auto"><button aria-label="Скачать"><span class="title">Оригинал</span><span class="info">PDF • 1.2 KB</span></button></div>');
  await page.locator('#group').evaluate((el,g)=>el.textContent=g,group);
  const bytes=Buffer.from('%PDF-тест'), hash=sha256(bytes);
  const folder=path.join(root,'.max-invoices');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder,hash+'.json'),JSON.stringify({name:'Оригинал.pdf', groups:[group]}));
  const source=path.join(store.folders.inbox,'MAX-'+hash.slice(0,16)+'-Оригинал.pdf');
  await fs.writeFile(source,bytes);
  const good=await auditMaxFiles({page,group,store});
  assert.equal(good.status,'сверено по списку');
  assert.equal(good.verifiedCount,1);
  await fs.writeFile(source,'замена');
  const bad=await auditMaxFiles({page,group,store});
  assert.match(bad.rows[0].state,/изменился/);
  assert.match(await fs.readFile(bad.reportPath,'utf8'),/требуется сверка/);
});

test('Два одинаковых имени сверяются по отдельным скачанным байтам', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dc-instance-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=await openRoot(root,{localized:true}), group='СПОРТИН-ЮГ счета 2026';
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<button id="group"></button><button aria-controls="files">Файлы</button><div id="files" style="height:160px;overflow:auto"></div>');
  await page.evaluate(group=>{
    document.querySelector('#group').textContent=group;
    for (const n of [1,2]) {
      const button=document.createElement('button');
      button.style.display='block';
      button.innerHTML='<span class="title">Счёт</span><span class="info">PDF • 9 B</span>';
      button.onclick=()=>{const a=document.createElement('a');a.download='Счёт.pdf';a.href='data:application/pdf,%25PDF-test'+n;a.click();};
      document.querySelector('#files').append(button);
    }
  },group);
  assert.equal((await auditMaxFiles({page,group,store})).remoteCount,2);
  const result=await auditMaxInstances({page,group,store});
  assert.equal(result.verified,2);
  assert.equal(result.added,2);
  assert.equal(result.complete,true);
  assert.equal(new Set(result.records.map(r=>r.hash)).size,2);
  const file=path.join(root,'.intake','max-instances-'+sha256(group).slice(0,12)+'.json');
  const saved=JSON.parse(await fs.readFile(file,'utf8'));
  saved.records[0]={...saved.records[0],verified:false,issue:'контроль повтора'};
  delete saved.records[0].hash;
  await fs.writeFile(file,JSON.stringify(saved));
  const openGroup=async()=>{
    const fresh=await browser.newPage();
    await fresh.setContent(await page.content());
    await fresh.locator('#files button').first().evaluate(button=>{
      button.onclick=()=>{const a=document.createElement('a');a.download='Изменённое имя.pdf';a.href='data:application/pdf,%25PDF-test1';a.click();};
    });
    return fresh;
  };
  const retry=await retryMaxInstances({store,group,openGroup,workers:1});
  assert.equal(retry.verified,2);
  assert.equal(retry.records[0].remoteName,'Изменённое имя.pdf');
  assert.equal(retry.records[0].hash,result.records[0].hash);
  const merged=await refreshMaxFiles({store,group});
  assert.equal(merged.verifiedCount,2);
  assert.equal(merged.rows[0].state,'сверено по отдельным скачиваниям');
});

test('Вкладка не прочитана — количество неизвестно, повтор отдельно от очереди и истории', async t=>{
  const {pendingInventories}=await import('./max-invoices.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dc-files-only-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=await openRoot(root,{localized:true}), group='СПОРТСТРОЙЮГ счета 2026';
  const id=sha256(group).slice(0,12), file=part=>path.join(root,'.intake','max-'+part+id+'.json');
  const journal=JSON.stringify({head:'old',coveredThrough:'2026-10-12',issues:Array.from({length:36},(_,i)=>['test'+i+'.pdf','повтор'])});
  await fs.writeFile(file(''),journal);
  await fs.writeFile(file('audit-'),JSON.stringify({group,readable:true,remoteCount:543}));
  assert.deepEqual(await pendingInventories(store),[]);
  const failed=await auditMaxFiles({page:{},group,store});
  assert.equal(failed.readable,false);
  assert.equal(failed.remoteCount,null);
  assert.equal(failed.status,'требуется сверка');
  assert.match(await fs.readFile(failed.reportPath,'utf8'),/количество неизвестно/);
  assert.deepEqual(await pendingInventories(store),[group]);
  assert.equal(JSON.parse(await fs.readFile(file('previous-'),'utf8')).remoteCount,543);
  assert.equal((await refreshMaxFiles({store,group})).readable,false);
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<button>'+group+'</button><button aria-controls="files">Файлы</button><div id="files" style="height:130px;overflow:auto">Нет файлов</div>');
  const next=await auditMaxFiles({page,group,store});
  assert.equal(next.readable,true);
  assert.equal(next.remoteCount,0);
  assert.equal(next.status,'требуется сверка');
  assert.deepEqual(await pendingInventories(store),[]);
  assert.equal(await fs.readFile(file(''),'utf8'),journal);
});

test('Поштучный режим • два одноимённых, пропуск, неизменная квитанция и один повтор',async t=>{
  const {checkSelectedInstances}=await import('./max-files-audit.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dc-instances-only-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=await openRoot(root,{localized:true}), group='СПОРТИН-ЮГ счета 2026';
  const id=sha256(group).slice(0,12), journal=path.join(root,'.intake','max-'+id+'.json');
  const history=JSON.stringify({head:'ok',issues:[['Другое.pdf','ошибка']]});
  await fs.writeFile(journal,history);
  const bytes=Buffer.from('%PDF-verified'), hash=sha256(bytes);
  const receipt=path.join(root,'.max-invoices',hash+'.json');
  await fs.mkdir(path.dirname(receipt),{recursive:true});
  const old=JSON.stringify({name:'Старый.pdf',groups:[group],notes:[{kind:'exact'}]});
  await fs.writeFile(receipt,old);
  await fs.writeFile(path.join(store.folders.inbox,'MAX-'+hash.slice(0,16)+'-Старый.pdf'),bytes);
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  let round=0;
  const clicked=[];
  const openGroup=async()=>{
    const page=await browser.newPage();
    await page.exposeFunction('clicked',n=>clicked.push(n));
    await page.setContent('<button id="group"></button><button aria-controls="files">Файлы</button><div id="files" style="height:160px;overflow:auto"></div>');
    await page.evaluate(({group,round})=>{
      document.querySelector('#group').textContent=group;
      const names=['Старый','Счёт','Счёт','Новый'];
      if(round===2) names.push('Ещё');
      names.forEach((name,n)=>{
        const button=document.createElement('button');
        button.style.display='block';
        button.innerHTML='<span class="title">'+name+'</span><span class="info">PDF • 9 B</span>';
        button.disabled=n===2 && !round;
        button.onclick=()=>{window.clicked(n);const a=document.createElement('a');a.download=name+'.pdf';a.href='data:application/pdf,%25PDF-test'+n;a.click();};
        document.querySelector('#files').append(button);
      });
    },{group,round});
    return page;
  };
  const page=await openGroup();
  await auditMaxFiles({store,group,page});
  await page.close();
  const run=()=>checkSelectedInstances({store,group,openGroup});
  const initial=await run();
  assert.equal(initial.audit.verifiedCount,2);
  assert.deepEqual(clicked,[1,3]);
  round=2;
  await assert.rejects(run,/Список изменился/);
  round=1;
  const retry=await run();
  assert.equal(retry.attempted,1);
  assert.equal(retry.audit.verifiedCount,4);
  assert.equal(retry.audit.status,'требуется сверка');
  assert.equal((await run()).attempted,0);
  assert.deepEqual(clicked,[1,3,2]);
  const attempts=await fs.readFile(path.join(root,'.intake','max-attempts-'+id+'.jsonl'),'utf8');
  assert.deepEqual(attempts.trim().split('\n').map(line=>JSON.parse(line).name),['Счёт.pdf','Счёт.pdf','Новый.pdf','Счёт.pdf']);
  assert.equal(await fs.readFile(receipt,'utf8'),old);
  assert.equal(await fs.readFile(journal,'utf8'),history);
  assert.ok((await fs.readdir(path.dirname(journal))).some(f=>f.startsWith('max-instances-'+id+'-')));
});
