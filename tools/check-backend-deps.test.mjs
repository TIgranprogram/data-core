import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertBackendDeps } from './check-backend-deps.mjs';
import { runFullE2e } from './night/full-e2e.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const projectLock = 'backend/pnpm-lock.yaml';
const installedLock = 'backend/node_modules/.pnpm/lock.yaml';
const multerManifest = 'backend/node_modules/multer/package.json';
const lock = "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n";
const remedy = /npx pnpm@9\.15\.0 install --frozen-lockfile/;

function fixture(t) {
  const work = path.join(repo, '.work');
  fs.mkdirSync(work, { recursive: true });
  assert.equal(fs.realpathSync(work), path.join(fs.realpathSync(repo), '.work'));
  const root = fs.mkdtempSync(path.join(work, 'backend-deps-'));
  t.after(() => {
    assert.equal(fs.realpathSync(root), path.join(fs.realpathSync(work), path.basename(root)));
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(fs.existsSync(root), false);
  });
  const write = (file, contents) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  write(projectLock, lock);
  write(installedLock, lock);
  write('backend/package.json', JSON.stringify({
    dependencies: { multer: '2.5.0', range: '^1.2.3' },
    devDependencies: { '@scope/pinned': '1.2.3-beta.1+build' },
    optionalDependencies: { 'other-platform': '1.0.0' },
  }));
  write(multerManifest, '{"version":"2.5.0"}');
  write('backend/node_modules/@scope/pinned/package.json', '{"version":"1.2.3-beta.1+build"}');
  return { root, write };
}

test('lockfile сравнивается независимо от CRLF и завершающих переводов строк', t => {
  const { root, write } = fixture(t);
  write(installedLock, lock.replaceAll('\n', '\r\n') + '\r\n');
  assert.doesNotThrow(() => assertBackendDeps(root));
  write(installedLock, lock.replace('  autoInstallPeers:', '    autoInstallPeers:'));
  assert.throws(() => assertBackendDeps(root), /lock\.yaml не совпадает/);
});

test('устаревший, отсутствующий и повреждённый снимки блокируют проверку', t => {
  const { root, write } = fixture(t);
  write(installedLock, lock.replace('true', 'false'));
  assert.throws(() => assertBackendDeps(root), remedy);
  fs.unlinkSync(path.join(root, installedLock));
  assert.throws(() => assertBackendDeps(root), /lock\.yaml отсутствует/);
  write(installedLock, '\0ошибка');
  assert.throws(() => assertBackendDeps(root), /lock\.yaml не совпадает/);
});

test('совпадение снимков не скрывает Multer 2.2.0 или повреждённый package.json', t => {
  const { root, write } = fixture(t);
  write(multerManifest, '{"version":"2.2.0"}');
  assert.throws(() => assertBackendDeps(root), /multer\/package\.json: ожидается 2\.5\.0, установлено 2\.2\.0/);
  write(multerManifest, '{broken');
  assert.throws(() => assertBackendDeps(root), /multer\/package\.json содержит повреждённый JSON/);
  fs.unlinkSync(path.join(root, multerManifest));
  assert.throws(() => assertBackendDeps(root), /multer\/package\.json отсутствует/);
});

test('оба полных E2E отклоняют устаревшие зависимости до Jest и отчётов', async t => {
  const { root, write } = fixture(t);
  write(multerManifest, '{"version":"2.2.0"}');
  write('backend/node_modules/jest/bin/jest.js', "require('node:fs').writeFileSync('../jest-launched', '')");
  const runDir = path.join(root, 'reports');
  let launches = 0;
  await assert.rejects(runFullE2e({
    root,
    runDir,
    owned: { id: '123456789012345678901234' },
    execute() { launches++; },
  }), remedy);

  const cli = spawnSync(process.execPath, [path.join(repo, 'tools/e2e-proof.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PROOF_COMMIT: 'fixture', PROOF_PORT: '45678', PROOF_NOAUTH: '1' },
  });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, remedy);
  assert.equal(launches, 0);
  assert.equal(fs.existsSync(path.join(root, 'jest-launched')), false);
  assert.equal(fs.existsSync(runDir), false);
  assert.equal(fs.existsSync(path.join(root, 'tools/logs')), false);
});
