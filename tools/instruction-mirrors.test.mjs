import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { instructionMirrors } from './instruction-mirrors.mjs';
import { prepareCheckMirrors } from './dc.mjs';

const sourceRole = '.claude/agents/datacore-example.md';
const mirrorRole = '.codex/agents/datacore-example.toml';
const sourceSkill = '.claude/skills/datacore-sample/SKILL.md';
const mirrorSkill = '.agents/skills/datacore-sample/SKILL.md';
const mdRole = body => '---\nname: datacore-example\nmodel: sonnet\n---\n' + body + '\n';
const mdSkill = body => '---\nname: datacore-sample\ndescription: Локальная задача, пригодная для проверки.\n---\n' + body + '\n';
const toml = 'name = "datacore-example"\nmodel = "local-config"\ndeveloper_instructions = """\nСтрока.\n"""\n';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dc-instructions-'));
  const root = join(dir, 'repo');
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const read = path => readFileSync(join(root, path), 'utf8');
  const write = (file, value) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', join(dir, 'no-hooks'));
  write(sourceRole, mdRole('Строка.'));
  write(mirrorRole, toml);
  write(sourceSkill, mdSkill('Старое правило.'));
  write(mirrorSkill, mdSkill('Старое правило.'));
  write('docs/roles/maps/example.md', '# Роль\n');
  write('AGENTS.md', '- `datacore-sample` — локальный навык.\n');
  git('add', '.');
  git('commit', '-qm', 'Фикстура');
  return { dir, root, git, write, read, check: () => instructionMirrors(root),
    sync: () => instructionMirrors(root, { sync: true }) };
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
  const env = { ...process.env, CI: '', GITHUB_ACTIONS: '', DC_INSTRUCTIONS_READONLY: '' };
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
