import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { instructionMirrors } from './instruction-mirrors.mjs';
import { prepareCheckMirrors } from './dc.mjs';
import { createGitFixture } from './test-support/git-fixture.mjs';

const sourceRole = '.claude/agents/datacore-example.md';
const mirrorRole = '.codex/agents/datacore-example.toml';
const sourceSkill = '.claude/skills/datacore-sample/SKILL.md';
const mirrorSkill = '.agents/skills/datacore-sample/SKILL.md';
const mdRole = body => '---\nname: datacore-example\nmodel: sonnet\n---\n' + body + '\n';
const mdSkill = body => '---\nname: datacore-sample\ndescription: Локальная задача, пригодная для проверки.\n---\n' + body + '\n';
const toml = 'name = "datacore-example"\nmodel = "local-config"\ndeveloper_instructions = """\nСтрока.\n"""\n';

function fixture(t, options) {
  const { dir, root, env, git, withEnv } = createGitFixture(t, 'dc-instructions-', options);
  const read = path => readFileSync(join(root, path), 'utf8');
  const write = (file, value) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  write(sourceRole, mdRole('Строка.'));
  write(mirrorRole, toml);
  write(sourceSkill, mdSkill('Старое правило.'));
  write(mirrorSkill, mdSkill('Старое правило.'));
  write('docs/roles/maps/example.md', '# Роль\n');
  write('AGENTS.md', '- `datacore-sample` — локальный навык.\n');
  git('add', '.');
  git('commit', '-qm', 'Фикстура');
  return { dir, root, env, git, write, read, check: () => withEnv(() => instructionMirrors(root)),
    sync: () => withEnv(() => instructionMirrors(root, { sync: true })) };
}

test('зеркала обнаруживают правку источника и восстанавливаются без изменения метаданных или индекса', t => {
  const f = fixture(t);
  f.write(sourceRole, mdRole('Путь C:\\repo\\docs. Кавычки """ и строка \\n.'));
  f.write(sourceSkill, mdSkill('Новое правило.'));
  f.write('.claude/skills/datacore-next/SKILL.md', mdSkill('Новый навык.').replace('datacore-sample', 'datacore-next'));
  assert.equal(f.check().issues.length, 3);
  assert.equal(f.git('diff', '--cached'), '');
  const result = f.sync();
  assert.deepEqual(result.issues, []);
  assert.equal(result.updated.length, 3);
  assert.match(f.read(mirrorRole), /^model = "local-config"$/mu);
  assert.ok(f.read(mirrorRole).includes('C:\\\\repo\\\\docs'));
  assert.deepEqual(f.check().issues, []);
  assert.deepEqual(f.sync().updated, []);
  assert.equal(f.git('diff', '--cached'), '');
});

test('отдельная правка зеркала или частично подготовленный источник блокирует запись', t => {
  const f = fixture(t);
  const previous = f.read(mirrorSkill);
  f.write(sourceSkill, mdSkill('Первое изменение.'));
  f.git('add', sourceSkill);
  f.write(sourceSkill, mdSkill('Второе изменение.'));
  assert.match(f.sync().issues[0], /индекса/u);
  assert.equal(f.read(mirrorSkill), previous);

  f.write(sourceSkill, mdSkill('Первое изменение.'));
  f.write(mirrorSkill, mdSkill('Отдельное изменение.'));
  f.git('add', mirrorSkill);
  const staged = f.git('diff', '--cached');
  f.write(mirrorSkill, previous);
  assert.match(f.sync().issues[0], /индекса/u);
  assert.equal(f.git('diff', '--cached'), staged);
  assert.equal(f.read(mirrorSkill), previous);

  f.git('reset', '-q', 'HEAD', '--', mirrorSkill);
  f.write(mirrorSkill, mdSkill('Отдельная правка в рабочем зеркале.'));
  assert.match(f.sync().issues[0], /зеркало сохранено/u);
  assert.equal(f.read(mirrorSkill), mdSkill('Отдельная правка в рабочем зеркале.'));
});

test('проверка замечает потерянные роли и навыки, неверные ссылки и старый режим ревью', t => {
  const f = fixture(t);
  f.write(mirrorRole, toml.replace('Строка.', 'architect --done'));
  f.write(sourceRole, mdRole('[Карта](../../docs/roles/maps/absent.md)'));
  f.write('.codex/agents/datacore-next.toml', toml.replace('datacore-example', 'datacore-next'));
  f.write('.agents/skills/datacore-orphan/SKILL.md', mdSkill('Осталось зеркало.'));
  const issues = f.check().issues.join('\n');
  for (const pattern of [/устаревшая команда/u, /недоступная ссылка/u, /datacore-next — отсутствует источник/u, /нет парного исходника/u]) {
    assert.match(issues, pattern);
  }
  rmSync(join(f.root, sourceRole));
  rmSync(join(f.root, mirrorRole));
  assert.match(f.check().issues.join('\n'), /datacore-example — отсутствует источник/u);
});

test('ссылка на собственный источник не выключает проверку зеркала без явного делегирования', t => {
  const f = fixture(t);
  const wrapper = toml.replace('Строка.', 'Читайте ' + sourceRole);
  f.write(mirrorRole, wrapper);
  assert.match(f.check().issues.join('\n'), /отличается от/u);
  f.write(mirrorRole, wrapper.replace('Читайте', '# datacore-instructions: delegated\nЧитайте'));
  assert.match(f.check().issues.join('\n'), /отличается от/u);
  f.write(mirrorRole, '# datacore-instructions: delegated\n' + wrapper);
  assert.deepEqual(f.check().issues, []);
  f.write(mirrorRole, '# datacore-instructions: delegated\n' + toml);
  assert.match(f.check().issues.join('\n'), /нужна ссылка на свою инструкцию/u);
});

test('символьная ссылка или двоичный ресурс останавливает синхронизацию до записи', t => {
  const f = fixture(t);
  const outside = join(f.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'SKILL.md'), 'чужой файл');
  const link = join(f.root, dirname(mirrorSkill));
  rmSync(link, { recursive: true });
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  f.write(sourceSkill, mdSkill('Новое содержимое.'));
  assert.throws(f.sync, /символьная ссылка/u);
  assert.equal(readFileSync(join(outside, 'SKILL.md'), 'utf8'), 'чужой файл');

  rmSync(link);
  f.write(mirrorSkill, mdSkill('Старое правило.'));
  f.write('.claude/skills/datacore-sample/assets/sample.bin', Buffer.from([0, 0xff]));
  assert.throws(f.sync, /не текст UTF-8/u);
  assert.equal(f.read(mirrorSkill), mdSkill('Старое правило.'));
});

test('шаг обычного dc check синхронизирует зеркала, CI и запись gate только читают', t => {
  const f = fixture(t);
  for (const script of ['project-guard.mjs', 'instruction-mirrors.mjs']) {
    f.write('tools/' + script, readFileSync(fileURLToPath(new URL(script, import.meta.url))));
  }
  const env = { ...f.env, CI: '', GITHUB_ACTIONS: '', DC_INSTRUCTIONS_READONLY: '' };
  const run = (extra = {}) => prepareCheckMirrors(f.root, { ...env, ...extra });
  const previous = f.read(mirrorSkill);
  f.write(sourceSkill, mdSkill('Новое правило.'));

  assert.equal(run({ CI: 'true' }), false);
  assert.equal(run({ DC_INSTRUCTIONS_READONLY: '1' }), false);
  assert.equal(f.read(mirrorSkill), previous);
  assert.equal(run(), true);
  assert.equal(f.read(mirrorSkill), mdSkill('Новое правило.'));
  const status = f.git('status', '--porcelain');
  assert.equal(run(), true);
  assert.equal(f.git('status', '--porcelain'), status);

  f.write(sourceSkill, mdSkill('Вторая правка до коммита.'));
  assert.equal(run(), true);
  assert.equal(f.read(mirrorSkill), mdSkill('Вторая правка до коммита.'));
  assert.equal(f.git('diff', '--cached'), '');

  f.write(sourceSkill, mdSkill('Третья правка с конфликтом.'));
  f.write(mirrorSkill, mdSkill('Самостоятельная правка зеркала.'));
  f.git('add', mirrorSkill);
  const staged = f.git('diff', '--cached');
  assert.equal(run(), false);
  assert.equal(f.git('diff', '--cached'), staged);
  assert.equal(f.read(mirrorSkill), mdSkill('Самостоятельная правка зеркала.'));
});

function treeHashes(root) {
  function walk(dir, base = '') {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
      const file = join(dir, entry.name);
      const relative = base + entry.name;
      return entry.isDirectory() ? walk(file, relative + '/') : [
        [relative, createHash('sha256').update(readFileSync(file)).digest('hex')],
      ];
    });
  }
  return walk(root);
}

test('унаследованные Git-пути остаются в родительской фикстуре, а зеркала используют свой индекс', t => {
  const parent = fixture(t);
  const oldHead = parent.git('rev-parse', 'HEAD');
  const index = join(parent.root, '.git', 'index');
  const parentIndex = join(parent.dir, 'parent-index');
  const hooks = join(parent.dir, 'sentinel-hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), 'Учебный маркер\n');
  writeFileSync(parentIndex, readFileSync(index));
  const inherited = {
    ...parent.env,
    GIT_DIR: join(parent.root, '.git'),
    GIT_WORK_TREE: parent.root,
    GIT_INDEX_FILE: parentIndex,
  };
  const beforeInit = treeHashes(parent.dir);
  const child = fixture(t, { parentEnv: {
    ...inherited,
    GIT_COMMON_DIR: inherited.GIT_DIR,
    GIT_OBJECT_DIRECTORY: join(inherited.GIT_DIR, 'objects'),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: hooks,
    git_config_system: join(parent.dir, 'absent-system'),
  } });
  assert.deepEqual(treeHashes(parent.dir), beforeInit, 'инициализация не меняет ни один байт родительского Git');

  // Отрицательный контроль исходного приёма: меняем только одноразовый родительский Git.
  // Именно имя каталога cwd не изолировало init/config/add/commit.
  const unguardedGit = (...args) => execFileSync('git', args, {
    cwd: child.root, env: inherited, encoding: 'utf8', windowsHide: true,
  }).trim();
  assert.equal(unguardedGit('rev-parse', 'HEAD'), oldHead);
  unguardedGit('init', '-q');
  unguardedGit('config', '--local', 'fixture.baseline', 'redirected');
  parent.write('baseline-marker', 'Изменено в учебном контроле.');
  unguardedGit('add', 'baseline-marker');
  unguardedGit('commit', '-qm', 'Небезопасный вызов в одноразовой фикстуре');
  assert.notEqual(parent.git('rev-parse', 'HEAD'), oldHead);
  assert.equal(parent.git('config', '--local', '--get', 'fixture.baseline'), 'redirected');

  for (const script of ['project-guard.mjs', 'instruction-mirrors.mjs']) {
    const bytes = readFileSync(fileURLToPath(new URL(script, import.meta.url)));
    parent.write('tools/' + script, bytes);
    child.write('tools/' + script, bytes);
  }
  parent.write(sourceSkill, mdSkill('Подготовленная родительская правка.'));
  unguardedGit('add', sourceSkill);
  parent.write(sourceSkill, mdSkill('Другая родительская правка.'));
  const before = treeHashes(parent.dir);
  assert.equal(prepareCheckMirrors(parent.root, { ...inherited, CI: '', GITHUB_ACTIONS: '', DC_INSTRUCTIONS_READONLY: '' }), false);
  assert.deepEqual(treeHashes(parent.dir), before, 'родительская команда видит частично подготовленный исходник и ничего не пишет');

  assert.equal(Object.keys(child.env).some(name => /^git_config_system$/i.test(name)), false);
  assert.equal(child.git('log', '-1', '--format=%s'), 'Фикстура');
  child.write(sourceSkill, mdSkill('Изменение только в дочерней фикстуре.'));
  assert.equal(prepareCheckMirrors(child.root, { ...child.env, CI: '', GITHUB_ACTIONS: '', DC_INSTRUCTIONS_READONLY: '' }), true);
  assert.equal(child.read(mirrorSkill), mdSkill('Изменение только в дочерней фикстуре.'));
  child.git('add', sourceSkill, mirrorSkill);
  child.git('commit', '-qm', 'Изменение в собственной фикстуре');
  assert.equal(child.git('log', '-1', '--format=%s'), 'Изменение в собственной фикстуре');
  assert.deepEqual(treeHashes(parent.dir), before);
});

test('Git-фикстура останавливается, если её .git заменили ссылкой', t => {
  const parent = fixture(t);
  const child = fixture(t);
  const before = treeHashes(parent.dir);
  const childGit = join(child.root, '.git');
  const savedGit = join(child.dir, 'saved-git');
  renameSync(childGit, savedGit);
  try {
    symlinkSync(join(parent.root, '.git'), childGit, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => child.git('config', '--local', 'fixture.escaped', 'true'), /собственный корень или \.git/u);
  } finally {
    rmSync(childGit, { force: true });
    renameSync(savedGit, childGit);
  }
  assert.deepEqual(treeHashes(parent.dir), before);
});
