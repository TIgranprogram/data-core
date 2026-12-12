import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isGitVariable = name => /^GIT_/i.test(name);
const withoutGit = env => Object.fromEntries(Object.entries(env).filter(([name]) => !isGitVariable(name)));

function run(command, args, options) {
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  return result;
}

function gitOutput(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout || 'Git завершился с ошибкой');
  return result.stdout.trim();
}

export function createGitFixture(t, prefix, { parentEnv = process.env } = {}) {
  const parent = fs.realpathSync(os.tmpdir());
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, prefix)));
  assert.equal(path.dirname(dir), parent);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const root = path.join(dir, 'repo');
  const gitDir = path.join(root, '.git');
  const template = path.join(dir, 'template');
  const config = path.join(dir, 'global-config');
  fs.mkdirSync(root);
  fs.mkdirSync(template);
  fs.writeFileSync(config, '', { flag: 'wx' });
  const env = Object.freeze({
    ...withoutGit(parentEnv),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
  });
  const options = { cwd: root, env, encoding: 'utf8', windowsHide: true };

  // В новой пустой папке init получает чистое окружение и собственный пустой шаблон.
  gitOutput(run('git', ['init', '--quiet', '--initial-branch=main', '--template=' + template], options));

  const samePath = (a, b) => path.relative(a, b) === '';
  const ownDirectory = (file) => fs.lstatSync(file).isDirectory() && samePath(fs.realpathSync(file), file);
  function assertOwned() {
    assert.ok(ownDirectory(root) && ownDirectory(gitDir), 'Git-фикстура потеряла собственный корень или .git');
    const result = run('git', ['--no-optional-locks', 'rev-parse', '--path-format=absolute',
      '--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'index', '--git-path', 'objects'], options);
    const locations = gitOutput(result).split(/\r?\n/);
    const expected = [root, gitDir, gitDir, path.join(gitDir, 'index'), path.join(gitDir, 'objects')];
    assert.ok(locations.length === expected.length && locations.every((p, i) => samePath(p, expected[i])),
      'Git-фикстура указывает за пределы собственного репозитория');
    assert.ok(ownDirectory(expected[4]), 'Каталог объектов Git находится вне фикстуры');
    const index = fs.lstatSync(expected[3], { throwIfNoEntry: false });
    assert.ok(!index || index.isFile(), 'Индекс Git находится вне фикстуры');
  }

  const exec = (command, args, { date, timeout } = {}) => {
    assertOwned();
    const runEnv = date ? { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : env;
    return run(command, args, { ...options, env: runEnv, timeout });
  };
  const git = (...args) => gitOutput(exec('git', args));
  git('config', '--local', 'user.name', 'DataCore fixture');
  git('config', '--local', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'commit.gpgsign', 'false');
  git('config', '--local', 'core.autocrlf', 'false');
  git('config', '--local', 'core.hooksPath', template);
  git('config', '--local', 'core.excludesFile', config);
  git('config', '--local', 'core.attributesFile', config);

  // Синхронный вызов библиотек, которым рабочее приложение передаёт обычное окружение.
  // Восстанавливаем его до выхода из callback, поэтому индекс родителя сохраняет свою семантику.
  function withEnv(callback) {
    assertOwned();
    const previous = Object.entries(process.env).filter(([name]) => isGitVariable(name));
    for (const [name] of previous) delete process.env[name];
    const scoped = Object.entries(env).filter(([name]) => isGitVariable(name));
    for (const [name, value] of scoped) process.env[name] = value;
    try {
      const result = callback();
      assert.ok(!result || typeof result.then !== 'function', 'Окружение Git-фикстуры можно применять только синхронно');
      return result;
    } finally {
      for (const [name] of scoped) delete process.env[name];
      for (const [name, value] of previous) process.env[name] = value;
    }
  }

  return { dir, root, env, exec, git, withEnv };
}
