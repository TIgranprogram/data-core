import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import { createGitFixture } from './test-support/git-fixture.mjs';

test('PARTIAL сохраняется только в явно незавершённой WIP-ветке', t => {
  const { root: dir, git, exec } = createGitFixture(t, 'dc-commit-msg-');
  const hook = resolve('.githooks/commit-msg').replaceAll('\\', '/');
  mkdirSync(join(dir, 'backend/pwa'), {recursive: true});
  mkdirSync(join(dir, 'backend/scripts'), {recursive: true});
  copyFileSync(resolve('backend/scripts/review-scope.mjs'), join(dir, 'backend/scripts/review-scope.mjs'));
  writeFileSync(join(dir, 'backend/pwa/example.js'), '// fixture\n');
  git('add', 'backend/pwa/example.js');
  const message = join(dir, 'message.txt');
  const run = (body) => {
    writeFileSync(message, body);
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    return exec(bash, [hook, message.replaceAll('\\', '/')]);
  };
  const partial = 'feat: рабочая копия\n\nКласс: XL\nДизайнер: PARTIAL\n';
  const unfinished = '⚠ Недоделано: визуальная приёмка и общий QA\n';
  assert.equal(run(partial + unfinished).status, 1);
  git('symbolic-ref', 'HEAD', 'refs/heads/codex/wip-test');
  assert.equal(run(partial).status, 1);
  const accepted = run(partial + unfinished);
  assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);
  assert.equal(run('feat: готово\n\nКласс: XL\nДизайнер: принято\n').status, 0);
  assert.equal(run('feat: нет класса\n\nДизайнер: PARTIAL\n' + unfinished).status, 1);
});
