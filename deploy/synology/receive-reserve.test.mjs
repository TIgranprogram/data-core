// Изолированный файловый контур. Команды Docker и HTTP строго подменены.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const old = 'a'.repeat(40);
const recovery = 'b'.repeat(40);
const historicImage = 'sha256:' + 'c'.repeat(64);
const reserveImage = 'sha256:' + 'd'.repeat(64);
const ts = '20261212120000';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-receive-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = (name, body) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), body);
  };
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const exists = name => fs.existsSync(path.join(root, name));
  const copy = (name, to = 'deploy/synology/'+name) => file(to, fs.readFileSync(path.join(here, name)));
  for (const script of ['rollback.sh','receive-reserve.sh']) {
    copy(script);
    copy(script,'tooling/deploy/synology/'+script);
  }
  copy('rollback.sh','rollback-entry.sh');
  file('.release-commit',old+'\n');
  file('backend/pwa/version.json','original');
  file('backend/admin/index.html','original admin');
  file('packages/backend/package.json','{}');
  file('packages/backend/pwa/version.json','reserve');
  file('packages/backend/pwa/main.js','old app with compatible API');
  file('packages/backend/admin/index.html','reserve admin');
  file('docker-compose.prod.yml','original compose');
  file('image-running',historicImage);
  file('trace','');
  fs.mkdirSync(path.join(root,'.ha-operation'));
  file('bin/docker',[
    '#!/usr/bin/env bash','set -eu',
    'printf "%s\\n" "$*" >> trace',
    'case "$*" in',
    '  "inspect -f {{.Image}} datacore-backend") cat image-running ;;',
    '  "inspect -f {{.Config.Image}} datacore-backend") echo lab:current ;;',
    '  "image inspect -f {{.Id}} $RESERVE") [[ "$CASE" != missing ]] && echo "$RESERVE" ;;',
    '  "image inspect -f {{index .Config.Labels \\"org.opencontainers.image.revision\\"}} $RESERVE")',
    '    [[ "$CASE" != wrong ]] && echo "$REVISION" || echo "$ORIGINAL" ;;',
    '  "image inspect $HISTORIC"|"image inspect $RESERVE") : ;;',
    '  "tag $HISTORIC datacore-backend:receive-original-$TS"|"tag $RESERVE datacore-backend:receive-reserve-$TS"|"tag $RESERVE lab:current") : ;;',
    '  "compose -f docker-compose.prod.yml up -d --no-deps --no-build --pull never backend") [[ "$CASE" == wrongRunning ]] || echo "$RESERVE" > image-running ;;',
    '  *) exit 92 ;;',
    'esac','',
  ].join('\n'));
  file('bin/curl',[
    '#!/usr/bin/env bash','set -eu',
    'case "$*" in',
    '  *"/api/health/ready"|*"/app/") printf 200 ;;',
    '  *"/app/version.json") cat backend/pwa/version.json ;;',
    '  *"/admin/index.html") cat backend/admin/index.html ;;',
    '  *) exit 92 ;;',
    'esac','',
  ].join('\n'));
  for (const f of ['bin/curl','bin/docker']) fs.chmodSync(path.join(root,f),0o755);
  const fakeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const run = (script, mode='ok') => spawnSync(bash, ['-c',
    'if command -v cygpath >/dev/null; then export PATH="$(cygpath -u "$FIXTURE")/bin:$PATH"; else export PATH="$FIXTURE/bin:$PATH"; fi\n'+script,
  ], {cwd:root,env:{...fakeEnv, FIXTURE:root, DC_ROLLBACK_ROOT:root, CASE:mode, ORIGINAL:old, REVISION:recovery, HISTORIC:historicImage, RESERVE:reserveImage, TS:ts},
    encoding:'utf8',timeout:15000});
  const archive = run('tar -czf .ha-operation/reserve.tgz -C packages backend && tar -czf .ha-operation/release.tgz -C tooling deploy');
  assert.equal(archive.status,0,archive.stderr);
  const digest = createHash('sha256').update(fs.readFileSync(path.join(root,'.ha-operation/reserve.tgz'))).digest('hex');
  const prepare = mode => run('set -e; source deploy/synology/receive-reserve.sh; prepare_receive_reserve "$TS" "$ORIGINAL" "$REVISION" "$RESERVE" '+digest+' .ha-operation/release.tgz .ha-operation/reserve.tgz',mode);
  return {file,read,exists,run,prepare};
}

for (const mode of ['missing','wrong']) {
  test('отказ подготовки: '+mode, t => {
    const f=fixture(t);
    const res=f.prepare(mode);
    assert.notEqual(res.status,0,res.stdout+res.stderr);
    assert.equal(f.read('.release-commit').trim(),old);
    assert.equal(f.read('backend/pwa/version.json'),'original');
    assert.doesNotMatch(f.read('trace'),/^tag |^compose /m);
    assert.equal(f.exists('.rollback-'+ts),false);
    assert.equal(f.exists('.receive-replay-epoch'),false);
  });
}

for (const manually of [false,true]) {
  test('резерв штатно подготовлен, возврат '+(manually?'ручной':'аварийный'),t=>{
    const f=fixture(t);
    const prep=f.prepare();
    assert.equal(prep.status,0,prep.stdout+prep.stderr);
    assert.equal(f.read('backend/pwa/version.json'),'original');
    assert.equal(f.read('backend.original-'+ts+'/pwa/version.json'),'original');
    assert.equal(f.read('backend.prev-'+ts+'/pwa/version.json'),'reserve');
    assert.match(f.read('.release-original-'+ts),new RegExp(historicImage));
    assert.match(f.read('.rollback-'+ts),new RegExp(reserveImage));
    assert.match(f.read('.rollback-'+ts),new RegExp('release='+recovery));
    if (!manually) f.file('deploy/synology/receive-reserve.sh','exit 98');
    const rollback=f.run(manually?'bash rollback-entry.sh':'bash rollback-entry.sh backend.prev-'+ts);
    assert.equal(rollback.status,0,rollback.stdout+rollback.stderr);
    assert.equal(f.exists('.release-commit'),false);
    assert.equal(f.read('.receive-replay-recovery').trim(),recovery);
    assert.equal(f.read('.receive-replay-writer').trim(),recovery+' '+reserveImage);
    assert.equal(f.read('backend/pwa/version.json'),'reserve');
    assert.equal(f.read('backend.original-'+ts+'/pwa/version.json'),'original');
    assert.match(f.read('trace'),/up -d --no-deps --no-build --pull never backend/);
  });
}

test('повреждённые экраны, возврат только экранов и старый слот заблокированы до изменения версии',t=>{
  const f=fixture(t);
  const prep=f.prepare();
  assert.equal(prep.status,0,prep.stdout+prep.stderr);
  f.file('backend.prev-20261211120000/pwa/version.json','unsafe');
  f.file('.rollback-20261211120000','image='+historicImage+'\nrelease='+old+'\nmode=full\n');
  assert.notEqual(f.run('bash rollback-entry.sh backend.prev-20261211120000').status,0);
  assert.notEqual(f.run('bash rollback-entry.sh backend.prev-'+ts+' --screens-only').status,0);
  f.file('backend.prev-'+ts+'/pwa/main.js','broken');
  assert.notEqual(f.run('bash rollback-entry.sh').status,0);
  assert.equal(f.read('.release-commit').trim(),old);
  assert.equal(f.read('backend/pwa/version.json'),'original');
  assert.doesNotMatch(f.read('trace'),/^compose /m);
});

test('совместимый обычный слот требует образ из манифеста даже с HTTP 200', t => {
  const f = fixture(t);
  const prep = f.prepare();
  assert.equal(prep.status, 0, prep.stdout+prep.stderr);
  const slot = 'backend.prev-'+ts;
  const manifest = '.rollback-'+ts;
  const ordinary = 'image='+reserveImage+'\nrelease='+recovery+'\nreceive_replay=1\n';
  f.file(manifest, ordinary+'mode=fast\n');
  const screens = f.run('bash rollback-entry.sh '+slot);
  assert.notEqual(screens.status, 0);
  assert.match(screens.stdout, /экраны совместимой копии требуют того же серверного образа/);
  assert.equal(f.read('.release-commit').trim(), old);
  f.file(manifest, ordinary+'mode=full\n');
  const full = f.run('bash rollback-entry.sh '+slot, 'wrongRunning');
  assert.notEqual(full.status, 0);
  assert.match(full.stdout, /запущенный образ не совпал с манифестом/);
  assert.equal(f.exists('.release-commit'), false);
  assert.equal(f.exists('.receive-replay-writer'), false);
  assert.equal(f.exists('.receive-replay-recovery'), false);
});
