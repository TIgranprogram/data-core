import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { syncSnapshot } from './sync.mjs';

test('GitHub-снимок закреплён; следующий коммит не меняет текущий прогон; недоступность и dirty не маскируются', () => {
  const parent=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(parent,'dc-lab-sync-'));
  if (!path.resolve(dir).startsWith(parent + path.sep)) throw Error('Fixture выходит из временной папки');
  const upstream=path.join(dir,'upstream'),root=path.join(dir,'worker'),bundle=path.join(dir,'snapshot.bundle');
  const git=(cwd,args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  fs.mkdirSync(upstream);
  try {
    git(upstream,['init','-b','main']);
    const commit=value=>{
      fs.writeFileSync(path.join(upstream,'input.txt'),value);
      git(upstream,['add','input.txt']);
      git(upstream,['-c','user.name=Test','-c','user.email=test@localhost','commit','-m',value]);
      return git(upstream,['rev-parse','HEAD']);
    };
    const first=commit('first'); git(dir,['clone','--no-hardlinks',upstream,root]);
    assert.equal(syncSnapshot({root,bundle,url:upstream}).commit,first);
    const second=commit('second');
    git(root,['fetch','origin','main']);
    assert.equal(git(root,['rev-parse','origin/main']),first,'night читает только закреплённый bundle');
    assert.equal(git(root,['rev-parse','HEAD']),first);
    assert.equal(syncSnapshot({root,bundle,url:upstream}).commit,second);
    assert.throws(()=>syncSnapshot({root,bundle,url:path.join(dir,'unavailable')}));
    assert.equal(git(root,['rev-parse','HEAD']),second);
    fs.writeFileSync(path.join(root,'input.txt'),'uncommitted');
    assert.throws(()=>syncSnapshot({root,bundle,url:upstream}),/сброс запрещён/);
    assert.equal(fs.readFileSync(path.join(root,'input.txt'),'utf8'),'uncommitted');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
