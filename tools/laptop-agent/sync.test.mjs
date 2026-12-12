import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { syncSnapshot } from './sync.mjs';

const isGitVariable = name => /^GIT_/i.test(name);
const gitVariables = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => isGitVariable(name)));
const nonGitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !isGitVariable(name)));
const samePath = (left, right) => path.relative(left, right) === '';

// Подход tools/test-support/git-fixture.mjs. Установщик кладёт этот тест рядом с sync.mjs
// и не поставляет общий helper, поэтому fixture использует только встроенные модули.
function sandbox(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'dc-lab-sync-')));
  assert.equal(path.dirname(dir), parent);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const template = path.join(dir, 'template');
  const config = path.join(dir, 'empty-config');
  fs.mkdirSync(template);
  fs.writeFileSync(config, '', { flag: 'wx' });
  const cleanGit = {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_ATTR_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  };
  function assertLocal(file) {
    const absolute = fs.existsSync(file) ? fs.realpathSync(file)
      : path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    const relative = path.relative(dir, absolute);
    assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' &&
      !relative.startsWith('..' + path.sep), 'Путь синхронизации вне учебного контура');
  }
  return { dir, repo: (name) => {
    const root = path.join(dir, name);
    assert.equal(path.dirname(root), dir);
    const gitDir = path.join(root, '.git');
    fs.mkdirSync(root);
    const raw = args => execFileSync('git', args, {
      cwd: root, env: { ...nonGitEnv(), ...cleanGit }, encoding: 'utf8',
      windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    raw(['init', '--quiet', '--initial-branch=main', '--template=' + template]);
    const ownedDir = file => fs.lstatSync(file).isDirectory() && samePath(fs.realpathSync(file), file);
    function assertOwned() {
      assert.ok(ownedDir(root) && ownedDir(gitDir), 'Не свой каталог Git');
      const actual = raw(['--no-optional-locks', 'rev-parse', '--path-format=absolute',
        '--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'index', '--git-path', 'objects']).split(/\r?\n/);
      const expected = [root, gitDir, gitDir, path.join(gitDir, 'index'), path.join(gitDir, 'objects')];
      assert.ok(actual.length === expected.length && actual.every((p, index) => samePath(p, expected[index])),
        'Операция Git выходит за пределы учебного репозитория');
      assert.ok(ownedDir(expected[4]));
      const index = fs.lstatSync(expected[3], { throwIfNoEntry: false });
      assert.ok(!index || index.isFile());
    }
    const git = (...args) => { assertOwned(); return raw(args); };
    for (const [key, value] of Object.entries({
      'user.name': 'DataCore fixture', 'user.email': 'fixture@example.invalid', 'commit.gpgsign': 'false',
      'core.autocrlf': 'false', 'core.hooksPath': template, 'core.excludesFile': config, 'core.attributesFile': config,
    })) git('config', '--local', key, value);
    return { root, gitDir, git, sync: ({ bundle, url }) => {
      assertOwned();
      assertLocal(bundle);
      assertLocal(url);
      // syncSnapshot вызывает дочерний Git синхронно и наследует окружение.
      return withGitEnv(cleanGit, () => syncSnapshot({ root, bundle, url }));
    } };
  } };
}

function withGitEnv(env, callback) {
  const previous = gitVariables();
  for (const key of Object.keys(previous)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    const result = callback();
    assert.ok(!result || typeof result.then !== 'function');
    return result;
  } finally {
    for (const key of Object.keys(gitVariables())) delete process.env[key];
    Object.assign(process.env, previous);
  }
}

function commit(repo, value) {
  fs.writeFileSync(path.join(repo.root, 'input.txt'), value);
  repo.git('add', 'input.txt');
  repo.git('commit', '--quiet', '-m', value);
  return repo.git('rev-parse', 'HEAD');
}

function fingerprint(root) {
  const result = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      const relative = path.relative(root, file);
      assert.ok(entry.isFile() || entry.isDirectory());
      result.push([relative, entry.isDirectory() ? 'directory' : createHash('sha256').update(fs.readFileSync(file)).digest('hex')]);
      if (entry.isDirectory()) walk(file);
    }
  }
  walk(root);
  return result;
}

test('Снимок закрепляется в своём Git при унаследованном учебном перенаправлении; сбои сохраняют данные', t => {
  const f = sandbox(t);
  const external = f.repo('external');
  const externalHead = commit(external, 'external');
  const otherIndex = path.join(external.root, 'parent-index');
  fs.copyFileSync(path.join(external.gitDir, 'index'), otherIndex);
  const hooks = path.join(external.root, 'parent-hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 97\n');
  const externalConfig = path.join(external.root, 'parent-config');
  fs.writeFileSync(externalConfig, '[user]\nname = External fixture\n');
  const before = fingerprint(external.root);

  const unsafeParent = {
    Git_Dir: external.gitDir, GIT_WORK_TREE: external.root, GIT_COMMON_DIR: external.gitDir,
    GIT_INDEX_FILE: otherIndex, GIT_OBJECT_DIRECTORY: path.join(external.gitDir, 'objects'),
    GIT_CONFIG_GLOBAL: externalConfig, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks,
  };
  withGitEnv(unsafeParent, () => {
    const inherited = gitVariables();
    const upstream = f.repo('upstream'), worker = f.repo('worker');
    const bundle = path.join(f.dir, 'snapshot.bundle');
    const first = commit(upstream, 'first');
    worker.git('remote', 'add', 'origin', upstream.root);
    worker.git('fetch', '--quiet', 'origin', 'main');
    worker.git('checkout', '--quiet', '-B', 'main', 'origin/main');
    assert.equal(worker.sync({ bundle, url: upstream.root }).commit, first);

    const second = commit(upstream, 'second');
    worker.git('fetch', '--quiet', 'origin', 'main');
    assert.equal(worker.git('rev-parse', 'origin/main'), first, 'Фоновое чтение видит закреплённый bundle');
    assert.equal(worker.git('rev-parse', 'HEAD'), first);
    assert.equal(worker.sync({ bundle, url: upstream.root }).commit, second);
    assert.throws(() => worker.sync({ bundle, url: path.join(f.dir, 'unavailable') }));
    assert.equal(worker.git('rev-parse', 'HEAD'), second);
    fs.writeFileSync(path.join(worker.root, 'input.txt'), 'uncommitted');
    assert.throws(() => worker.sync({ bundle, url: upstream.root }), /сброс запрещён/);
    assert.equal(fs.readFileSync(path.join(worker.root, 'input.txt'), 'utf8'), 'uncommitted');
    assert.deepEqual(gitVariables(), inherited, 'После успешных и отклонённых синхронизаций среда вернулась');
  });
  assert.equal(external.git('rev-parse', 'HEAD'), externalHead);
  assert.deepEqual(fingerprint(external.root), before, 'HEAD, ссылки, индекс, настройки, хуки и файлы внешней фикстуры неизменны');
});
