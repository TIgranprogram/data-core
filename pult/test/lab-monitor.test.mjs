import test from 'node:test';
import assert from 'node:assert/strict';
import {labHealth, labMonitor} from '../lab-monitor.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const now = Date.now();
const base = {active:'inactive',timer:'active',observerTimer:'active',observer:'inactive',commit:'abc',
  latest:{date:new Date(now).toISOString(),commit:'abc',red:0,quick:false}};
test('Ноутбук показывает успех только для свежей полной проверки', () => {
  const level = patch => labHealth({...base,...patch},now).level;
  assert.equal(level({}),'ok');
  for (const patch of [{timer:'inactive'},{observer:'failed'},{observerTimer:'inactive'},{active:'failed'},
    {latest:null},{latest:{...base.latest,red:1}},{latest:{...base.latest,date:'2020-01-01'}}])
    assert.equal(level(patch),'bad');
  for (const patch of [{active:'activating'},{commit:'other'},{latest:{...base.latest,quick:true}}])
    assert.equal(level(patch),'warn');
});
test('Опрос скрыт без настройки, не дублируется и показывает потерю связи', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pult-lab-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let calls=0, finish;
  const poll=labMonitor(dir,dir,(_exe,_args,_opts,cb)=>{calls++;finish=cb});
  assert.equal(poll(),undefined);
  fs.writeFileSync(path.join(dir,'laptop-lab.json'),'{}');
  poll(); poll();
  assert.equal(calls,1);
  finish(Error('ssh'));
  assert.equal(poll().level,'warn');
  assert.equal(calls,1);
});
