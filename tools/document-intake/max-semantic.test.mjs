import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import {auditMaxMessages} from './max-semantic.mjs';

const group='СПОРТИН-ЮГ счета 2026', hash='f'.repeat(64);
async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'max-semantic-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'.intake'));
  await fs.mkdir(path.join(root,'.max-invoices'));
  await fs.writeFile(path.join(root,'.max-invoices',hash+'.json'), JSON.stringify({
    name:'Счёт 1.pdf',groups:[group],notes:[{group,kind:'nearby',text:'Оплачено'}]}));
  await fs.writeFile(path.join(root,'.intake','max-messages-one.jsonl'), [
    {group,text:'Заказ 36-26',quote:'Счёт 1.pdf'}, {group,text:'Где счёт на поставку?'},
  ].map(row=>JSON.stringify(row)).join('\n'));
  return {root,modelBase:'http://127.0.0.1:1235/v1',model:'test'};
}
function reply(rows) { return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({rows})}}]})}; }

test('Проверка каждого сообщения с исходной цитатой; неподтвержденные связи на сверку',async t=>{
  const config=await setup(t);
  const fetchFn=async(url, request)=>{
    assert.equal(url.hostname,'127.0.0.1');assert.equal(request.redirect,'error');
    return reply([{id:2,topic:'счёт'},{id:0,topic:'оплата'},{id:1,topic:'объект'}]);
  };
  const r=await auditMaxMessages({...config,fetchFn});
  assert.equal(r.status,'reviewed_snapshot');assert.equal(r.checked,3);assert.equal(r.reviewCount,2);
  assert.equal(r.rows.find(x=>x.topic==='объект').hash,hash);
  assert.deepEqual((await auditMaxMessages({...config,fetchFn:()=>assert.fail('Кэш не прочитан')})).rows,r.rows);
});
test('Недоступная модель, внешний URL или неполный ответ оставляют непроверенные записи',async t=>{
  const config=await setup(t);
  for (const overrides of [
    {fetchFn:async()=>{throw Error()}},
    {modelBase:'http://example.ru',fetchFn:()=>assert.fail('Внешняя передача')},
    {fetchFn:async()=>reply([{id:0,topic:'оплата'}])},
  ]) {
    const result=await auditMaxMessages({...config,...overrides});
    assert.equal(result.checked,0);assert.equal(result.status,'partial');assert.equal(result.reviewCount,3);
  }
});
test('Упоминание отсутствующего файла при пустой подписи остаётся в списке сверки',async t=>{
  const config=await setup(t);
  await fs.appendFile(path.join(config.root,'.intake','max-messages-one.jsonl'),'\n'+JSON.stringify({group,file:'Нет в загрузках.pdf',text:''}));
  const fetchFn=async(url,request)=>reply(JSON.parse(JSON.parse(request.body).messages[1].content)
    .map(({id})=>({id,topic:'прочее'})));
  const result=await auditMaxMessages({...config,fetchFn});
  assert.equal(result.rows.find(r=>r.file==='Нет в загрузках.pdf').review,true);
});
test('HTML выдаёт фильтры и экранирует исходное сообщение как текст',async t=>{
  const config=await setup(t);
  const raw='<script>window.broken=1</script>';
  await fs.appendFile(path.join(config.root,'.intake','max-messages-one.jsonl'),'\n'+JSON.stringify({group,text:raw}));
  await auditMaxMessages({...config,fetchFn:async()=>{throw Error()}});
  const html=await fs.readFile(path.join(config.root,'Сверка переписки MAX.html'),'utf8');
  assert.ok(!html.includes(raw));
  assert.ok(html.includes('&lt;script&gt;window.broken=1&lt;/script&gt;'));
  for (const expected of ['id="group"','id="reason"','Content-Security-Policy','Соседнее сообщение','Требует сопоставления']) assert.ok(html.includes(expected));
});
