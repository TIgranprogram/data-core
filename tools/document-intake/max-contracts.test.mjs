import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from './store.mjs';
import { createMaxContracts } from './max-contracts.mjs';

async function setup(t) {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(),'c377-test-'));
  t.after(() => fs.rm(stateDir,{recursive:true,force:true}));
  const photo = {mime:'image/jpeg',bytes:Buffer.from('fixture')};
  const source = {orderNo:'75',company:'СИЮ',customer:'Учебный',shipDate:'2026-12-12',paymentForm:'б/р',notes:'Учебная поставка',
    lines:[{title:'Позиция 1',qty:2,unit:'шт',photos:[photo]}, {title:'Позиция 2',qty:1,unit:'пар',photos:[photo]}]};
  const db = {orders:[],photos:[],writes:[],fail:'',files:['one']};
  const api = {
    async get(url,q) {
      if (url === '/salesorders') {
        const items = db.orders.filter(o=>Number(!!o.deletedAt)===q.deleted);
        return {items,total:items.length,page:q.page};
      }
      if (url === '/photos') return db.photos;
      const row = [...db.orders,...db.photos].find(r=>url.endsWith('/'+r.id));
      assert.ok(row);
      return structuredClone(row);
    },
    async original(){return db.corrupt ? Buffer.from('other') : photo.bytes;},
    async post(url,body) {
      db.writes.push(url);
      const id = db.writes.length.toString(16).padStart(24,'0');
      let row;
      if (url === '/salesorders') {
        assert.equal(body.productionAssignment,'unassigned');
        assert.equal(body.productionNo,undefined);
        db.orders.push(row = {...body,id,lines:[]});
      } else if (url === '/incomes') {
        assert.equal(body.matchingMode,'manual');
        db.orders[0].lines.push(row = {...body,id,photoIds:[]});
      } else if (url === '/photos/upload') {
        const f = body.get('file');
        db.photos.push(row = {id, storageUrl:'/uploads/sample.jpeg',mimeType:f.type,originalFilename:f.name,sizeBytes:f.size,variant:'original'});
      } else {
        const line = db.orders[0].lines.find(l=>url==='/incomes/'+l.id+'/photos');
        assert.ok(line);
        line.photoIds.push(body.photoId);
      }
      if (db.fail===url) { db.fail=''; throw Error('обрыв'); }
      return row;
    }
  };
  const make = () => createMaxContracts({stateDir, connect:()=>api, files:{
    listOrderFiles:async()=>db.files.map(x=>({hash:sha256(x),name:'Заказ №75.xlsx',conflict:db.conflict})),
    readOrderFile:async h=>Buffer.from(db.files.find(x=>h===sha256(x)))
  },parse:async bytes=>{if (bytes.toString()==='bad') throw Error('формат');return source;}});
  const args = {apiBase:'http://127.0.0.1:3102/api',owner:'A',session:{}};
  const run = make();
  const send = async (engine=run, preview, extra={})=>engine({...args,send:true,hash:sha256('one'),
    confirmationId:(preview||await engine(args)).confirmationId,...extra});
  return {run,make,db,send,args};
}

for (const stage of ['/salesorders','/incomes','/photos/upload','/incomes/000000000000000000000002/photos']) {
  test('продолжение после потери ответа '+stage,async t=>{
    const {db,make,send,args} = await setup(t);
    db.fail=stage;
    await assert.rejects(send(),/обрыв/);
    const restarted=make();
    assert.deepEqual(await send(restarted),{orderNo:'75',lines:2,photos:2});
    const preview=await restarted(args);
    assert.equal(preview.items[0].reason,'Уже загружен');
    await assert.rejects(send(restarted,preview));
    assert.equal(db.orders.length,1);
    assert.equal(db.orders[0].lines.length,2);
    assert.equal(db.photos.length,1);
    for(const l of db.orders[0].lines) assert.deepEqual(l.photoIds,[db.photos[0].id]);
    assert.equal(db.writes.length,6);
  });
}
test('смена сессии, чужой журнал, изменённый срок, оплата или назначенный заказ блокируют продолжение',async t=>{
  const {db,run,send,args}=await setup(t);
  await assert.rejects(send(run,await run(args),{session:{}}));
  assert.equal(db.writes.length,0);
  db.fail='/salesorders';
  await assert.rejects(send(),/обрыв/);
  const other=await run({...args,owner:'B'});
  assert.equal(other.items[0].customer,undefined);
  await assert.rejects(send(run,other,{owner:'B'}));
  for (const [k,v] of Object.entries({productionNo:'1-26',shipDate:'2026-11-11',paymentForm:'нал',notes:'изменение',companyName:'ССЮ'})) {
    const saved=db.orders[0][k];
    db.orders[0][k]=v;
    await assert.rejects(send());
    db.orders[0][k]=saved;
  }
  assert.equal(db.writes.length,1);
});
test('новая редакция, непонятная книга, совпадение в корзине и уже существующий договор',async t=>{
  const {db,send,run,args}=await setup(t);
  const approved=await run(args);
  db.conflict=true;
  await assert.rejects(send(run,approved));
  db.conflict=false;
  for(const file of ['bad','two']){
    const preview=await run(args);
    db.files.push(file);
    await assert.rejects(send(run,preview));
    db.files.pop();
  }
  for(const deletedAt of [null,'2026-01-01']){
    db.orders=[{id:'a'.repeat(24),orderNo:'075 (2026)',companyName:'СИЮ',deletedAt}];
    await assert.rejects(send());
  }
  assert.equal(db.writes.length,0);
});
test('ошибка сверки фото не подтверждает договор и не размножает файлы',async t=>{
  const {db,send}=await setup(t);
  db.corrupt=true;
  await assert.rejects(send(),/Оригинал/);
  assert.deepEqual(db.orders[0].lines[0].photoIds,[]);
  db.corrupt=false;
  await send();
  assert.equal(db.photos.length,1);
});
