import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exactVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const packageName = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9_~-][a-z0-9._~-]*$/;

function fail(detail) {
  throw new Error(`Зависимости backend: ${detail}. Выполните из backend: npx pnpm@9.15.0 install --frozen-lockfile`);
}

function read(root, file) {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8');
  } catch (error) {
    fail(`${file} ${error.code === 'ENOENT' ? 'отсутствует' : 'недоступен для чтения'}`);
  }
}

function readManifest(root, file) {
  const source = read(root, file);
  let manifest;
  try {
    manifest = JSON.parse(source);
  } catch {
    fail(`${file} содержит повреждённый JSON`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail(`${file} имеет неверный формат`);
  return manifest;
}

function normalizeLock(source) {
  return source.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

export function assertBackendDeps(root) {
  const sourceFile = 'backend/pnpm-lock.yaml';
  const installedFile = 'backend/node_modules/.pnpm/lock.yaml';
  const source = normalizeLock(read(root, sourceFile));
  const installed = normalizeLock(read(root, installedFile));
  if (!source || source !== installed) fail(`${installedFile} не совпадает с ${sourceFile}`);

  const manifestFile = 'backend/package.json';
  const manifest = readManifest(root, manifestFile);
  for (const field of ['dependencies', 'devDependencies']) {
    const entries = manifest[field];
    if (entries === undefined) continue;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) fail(`${manifestFile}: неверное поле ${field}`);
    for (const [name, expected] of Object.entries(entries)) {
      if (typeof expected !== 'string' || !packageName.test(name) || name.startsWith('@./') || name.startsWith('@../')) {
        fail(`${manifestFile}: неверная запись в ${field}`);
      }
      if (!exactVersion.test(expected)) continue;
      const file = `backend/node_modules/${name}/package.json`;
      const actual = readManifest(root, file).version;
      if (actual !== expected) {
        const version = typeof actual === 'string' && exactVersion.test(actual) ? actual : 'некорректная версия';
        fail(`${file}: ожидается ${expected}, установлено ${version}`);
      }
    }
  }
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    assertBackendDeps(path.resolve(path.dirname(script), '..'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
