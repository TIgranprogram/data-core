import test from 'node:test';
import assert from 'node:assert/strict';
import { due, observe, resolveJob, fullNeeded, redact, failedTestFiles } from './policy.mjs';

test('адресный повтор допускает только файлы исходного набора, не произвольный путь из журнала',()=>{
  const log="test at backend/pwa/one.test.mjs:1:2\nlocation: '/repo/backend/pwa/two.test.mjs:5:1'\ntest at /tmp/foreign.test.mjs:1:1\ntest at ../../foreign.test.mjs:3:2";
  assert.deepEqual(failedTestFiles(log,'/repo',['backend/pwa/one.test.mjs','backend/pwa/two.test.mjs']),['backend/pwa/one.test.mjs','backend/pwa/two.test.mjs']);
});

test('проверка нужна при изменении входов или после суток, а не при каждом опросе', () => {
  assert.equal(due({input:'same',at:100},'same',200),false);
  assert.equal(due({input:'same',at:100},'new',200),true);
  assert.equal(due({input:'same',at:100},'same',86400100),true);
});
test('новый main ставится один раз; ошибка того же SHA не создаёт бесконечный цикл', () => {
  assert.equal(fullNeeded({head:'b',latest:{commit:'a'},now:100}),true);
  assert.equal(fullNeeded({head:'b',latest:{commit:'a'},requested:{commit:'b',at:90},now:100}),false);
  assert.equal(fullNeeded({head:'b',latest:{commit:'b',red:1},now:100}),false);
});
test('находка дедуплицируется по доказательству и вновь открывается после регрессии', () => {
  const state={}; const event={job:'e2e',commit:'a',evidence:'run1',title:'проверка упала',now:1};
  const first=observe(state,event);
  observe(state,{...event,now:2}); assert.equal(first.occurrences,1);
  observe(state,{...event,commit:'b',evidence:'run2',now:3});
  assert.equal(Object.keys(state.findings).length,1);
  assert.equal(state.findings[first.id].occurrences,2);
  resolveJob(state,'e2e',4); assert.equal(state.findings[first.id].status,'resolved');
  observe(state,{...event,now:5}); assert.equal(state.findings[first.id].status,'open');
});
test('из пакета удаляются URI с паролями, токены и JWT', () => {
  const source='mongodb://root:private@localhost/db kppd_abcdefghijkl github_pat_abcdefghijkl password=hidden eyJabcdef.abcdef.abcdef';
  const result=redact(source);
  for(const secret of ['private','abcdefghijkl','hidden','eyJabcdef']) assert.ok(!result.includes(secret));
});
