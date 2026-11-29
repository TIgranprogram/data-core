import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from './browser-path.mjs';
import { withTestApp } from './isolated-test-app.mjs';
import { matrixArgs, matrixCases, matrixVersion, saveMatrix } from './design-checks/look-matrix.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const backend = path.join(root, 'backend');
const requireBackend = createRequire(path.join(backend, 'package.json'));
const requireBrowser = createRequire(path.join(root, 'tools/design-checks/package.json'));

export function lookTarget(value) {
  const hash = (value || '').replace(/^#/, '');
  if (!/^[a-z][a-z0-9-]*(\?[^#\s\x00-\x1F]*)?$/u.test(hash)) {
    throw new Error('Укажите экран приложения, например dc look "#kit" или dc look "products?q=3201".');
  }
  return '#' + hash;
}

export function verifyTarget(expected, actual, role) {
  const target = new URL(expected, 'http://localhost/app/');
  const requested = target.hash.slice(1).split('?');
  const received = actual.replace(/^#/, '').split('?');
  if (requested[0] === 'kit' && role !== 'admin') throw new Error('Для экрана #kit нужна роль admin.');
  if (received[0] !== requested[0]) throw new Error('Ожидался ' + expected + ', открылся ' + actual);
  const current = new URLSearchParams(received[1]);
  for (const [key, value] of new URLSearchParams(requested[1])) {
    if (current.get(key) !== value) throw new Error('Открытый экран потерял параметр ' + key + '.');
  }
}

function localMongo() {
  const name = process.platform === 'win32' ? 'mongod.exe' : 'mongod';
  const configured = process.env.DC_LOOK_MONGOD;
  const candidate = configured || (process.env.PATH || '').split(path.delimiter)
    .filter(Boolean).map(dir => path.join(dir, name)).find(existsSync);
  if (!candidate || !path.isAbsolute(candidate) || !existsSync(candidate)) {
    throw new Error('Нужен локальный mongod версии 4.4 в PATH или абсолютный путь DC_LOOK_MONGOD.');
  }
  return candidate;
}

async function buildBackend(temp) {
  const output = path.join(temp, 'compiled');
  const config = path.join(temp, 'tsconfig.json');
  const ts = requireBackend('typescript');
  const project = path.join(backend, 'tsconfig.build.json');
  const configHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: diagnostic => {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  } };
  const sources = ts.getParsedCommandLineOfConfigFile(project, {}, configHost);
  if (sources.errors.length) throw new Error(ts.flattenDiagnosticMessageText(sources.errors[0].messageText, '\n'));
  // Список проекта включает его глобальные .d.ts. Учебный bootstrap добавляется к той же сборке.
  await fs.writeFile(config, JSON.stringify({
    extends: project,
    compilerOptions: { rootDir: backend, outDir: output, incremental: false },
    include: [],
    files: [...sources.fileNames, path.join(backend, 'test/setup/test-db.ts')],
  }));
  await fs.symlink(path.join(backend, 'node_modules'), path.join(temp, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const built = spawnSync(process.execPath, [requireBackend.resolve('typescript/bin/tsc'), '-p', config],
    { cwd: backend, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (built.error) throw built.error;
  if (built.status !== 0) throw new Error('Сборка backend завершилась ошибкой.\n' + (built.stdout + built.stderr).trim());
  await fs.access(path.join(output, 'src/main.js'));
  await fs.access(path.join(output, 'test/setup/test-db.js'));
  return output;
}

// Получает логин только от запущенного процессом учебного стенда.
export async function captureLook(origin, credentials, hash, chromium, matrix = false) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, serviceWorkers: 'block',
      ...(matrix ? { deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'ru-RU', timezoneId: 'Europe/Moscow' } : {}) });
    page.setDefaultTimeout(15000);
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const failedRequests = [];
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin === origin && url.pathname.startsWith('/api/') && response.status() >= 500) {
        failedRequests.push(response.status() + ' ' + url.pathname);
      }
    });
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.username);
    await page.locator('input[name=password]').fill(credentials.password);
    const [response] = await Promise.all([
      page.waitForResponse(reply => reply.url() === origin + '/api/auth/login' && reply.request().method() === 'POST'),
      page.getByRole('button', { name: 'Войти', exact: true }).click(),
    ]);
    if (!response.ok()) throw new Error('Учебный вход вернул HTTP ' + response.status());
    const role = (await response.json()).user?.role;
    if (!role) throw new Error('Ответ входа не содержит роль.');
    verifyTarget(hash, hash, role);
    await page.locator('.login-card').waitFor({ state: 'hidden' });

    await page.goto(origin + '/app/' + hash);
    if (!matrix) return await capturePage(page, hash, role, failedRequests);
    const frames = [];
    for (const item of matrixCases) {
      await page.setViewportSize({ width: item.width, height: item.height });
      await page.evaluate(theme => localStorage.setItem('dc-theme', theme), item.theme);
      const frame = await capturePage(page, hash, role, failedRequests);
      const actual = await page.evaluate(() => [innerWidth, innerHeight, document.documentElement.dataset.theme, devicePixelRatio]);
      assert.deepEqual(actual, [item.width, item.height, item.theme, 1], 'Размер или тема страницы отличаются от заданных');
      frames.push({ ...frame, key: item.key });
    }
    return { frames, browser: browser.version(), role };
  } finally {
    await browser.close();
  }
}

// Полная навигация исключает чтение прежнего экрана после смены адреса, ширины или темы.
async function capturePage(page, hash, role, failedRequests) {
    await page.reload();
    await page.locator('#page > :first-child').first().waitFor({ state: 'visible' });
    await page.waitForLoadState('networkidle', { timeout: 15000 });
    const actual = new URL(page.url()).hash;
    verifyTarget(hash, actual, role);
    if (hash.split('?')[0] === '#kit') {
      await page.getByRole('heading', { name: 'Эталоны', exact: true, level: 1 }).waitFor();
    }
    const targetParams = new URLSearchParams(hash.split('?')[1]);
    if (targetParams.has('open') || targetParams.has('new')) await page.locator('.drawer:visible').first().waitFor();
    const main = await page.locator('#page').innerText();
    if (!main.trim() || main.includes('Раздел не открылся') || failedRequests.length) {
      throw new Error('Не удалось загрузить экран ' + hash + '. ' + failedRequests.join(', '));
    }
    await page.evaluate(() => document.fonts.ready);
    const text = await page.locator('body').innerText();
    const png = await page.screenshot({ animations: 'disabled' });
    verifyTarget(hash, new URL(page.url()).hash, role);
    return { png, text, actual, role };
}

export async function saveLook(capture, logs, metadata) {
  const result = await capture;
  await fs.mkdir(logs, { recursive: true });
  const dir = await fs.mkdtemp(path.join(logs, 'look-'));
  try {
    await fs.writeFile(path.join(dir, 'screen.png'), result.png);
    await fs.writeFile(path.join(dir, 'screen.txt'), result.text + '\n');
    await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify({
      ...metadata, actual: result.actual, role: result.role,
    }, null, 2) + '\n');
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  return dir;
}

const help = [
  'dc look "<hash>" — собрать учебный стенд, войти и сохранить PNG и текст в tools/logs.',
  'Пример: dc look "#kit". Витрина требует учебную роль admin.',
  'Шесть PNG и текстов: dc look "#products" --matrix. Сравнение: добавьте --baseline <каталог прошлого прогона>.',
  'Нужен mongod 4.4 в PATH. Если программа в другом месте, один раз задайте переменную DC_LOOK_MONGOD.',
  'Для текущего PowerShell: $env:DC_LOOK_MONGOD = "C:\\путь\\к\\mongod.exe".',
  'Для новых сеансов PowerShell: [Environment]::SetEnvironmentVariable("DC_LOOK_MONGOD", $env:DC_LOOK_MONGOD, "User").',
  'Далее вызывайте dc look "#kit" без дополнительных параметров.',
];

export async function cmdLook(args, { say, log }) {
  if (!args.length || args[0] === '--help') {
    for (const line of help) { say(line); log(line); }
    return args.length ? 0 : 2;
  }
  const hash = lookTarget(args[0]);
  const matrix = matrixArgs(args.slice(1));
  const version = matrix ? await matrixVersion(root) : null;
  const binary = localMongo();
  const { chromium } = requireBrowser('playwright-core');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'datacore-look-build-'));
  try {
    const compiledBackend = await buildBackend(temporary);
    const builtAt = new Date().toISOString();
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
    const capture = withTestApp((origin, _db, fixture) =>
      captureLook(origin, { username: fixture.TEST_ADMIN_USERNAME, password: fixture.TEST_ADMIN_PASSWORD }, hash, chromium, !!matrix),
    { binary, compiledBackend });
    const metadata = { hash, build: 'passed', builtAt, baseCommit: revision.status === 0 ? revision.stdout.trim() : null };
    if (matrix) {
      const result = await saveMatrix(capture, path.join(root, 'tools/logs'), { ...metadata, ...version }, matrix.baseline);
      const message = 'Матрица ' + hash + ': ' + result.status + ', различий по кадрам ' + result.changed + '. ' + path.relative(root, result.dir);
      say(message);
      log(message);
      return result.changed ? 1 : 0;
    }
    const dir = await saveLook(capture, path.join(root, 'tools/logs'), metadata);
    const message = 'Экран ' + hash + ', сборка прошла. PNG, текст и результат: ' + path.relative(root, dir);
    say(message);
    log(message);
    return 0;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}
