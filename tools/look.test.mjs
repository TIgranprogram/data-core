import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captureLook, lookTarget, saveLook, verifyTarget } from './look.mjs';
import { matrixArgs, matrixCases, saveMatrix } from './design-checks/look-matrix.mjs';

test('одиночный вызов сохранён, прошлый каталог для сравнения выбирается явно', () => {
  assert.equal(matrixArgs([]), null);
  assert.deepEqual(matrixArgs(['--matrix']), { baseline: null });
  assert.deepEqual(matrixArgs(['--matrix', '--baseline', 'first']), { baseline: path.resolve('first') });
  assert.throws(() => matrixArgs(['--matrix', '--baseline']));
  assert.throws(() => matrixArgs(['--baseline', 'first']));
});

test('неполная матрица и чужой экран не публикуются как сравнение', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'look-matrix-test-'));
  try {
    const meta = { hash: '#products' };
    const capture = { frames: [], browser: 'test', role: 'admin' };
    await assert.rejects(saveMatrix(capture, dir, meta, null), /Неполная/);
    assert.deepEqual(await fs.readdir(dir), []);
    capture.frames = matrixCases;
    const other = { format: 'dc-look-matrix-v1', ...capture, hash: '#kit', cases: matrixCases };
    await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify(other));
    await assert.rejects(saveMatrix(capture, dir, meta, dir), /прошлый прогон того же экрана/);
    assert.deepEqual(await fs.readdir(dir), ['result.json']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dc look принимает hash экрана с поиском и не принимает адрес другого сайта', () => {
  assert.equal(lookTarget('products?q=3201'), '#products?q=3201');
  assert.equal(lookTarget('#kit'), '#kit');
  for (const value of ['', '##kit', 'http://localhost:3102/app/#kit', '//other.invalid', '#kit#home']) {
    assert.throws(() => lookTarget(value));
  }
});

test('для витрины требуется реальная роль admin', () => {
  assert.doesNotThrow(() => verifyTarget('#kit', '#kit', 'admin'));
  assert.throws(() => verifyTarget('#kit', '#kit', 'manager'), /admin/);
  assert.throws(() => verifyTarget('#kit?theme=light', '#home', 'director'), /admin/);
});

test('перенаправление или потеря фильтра отменяют фиксацию результата', () => {
  assert.throws(() => verifyTarget('#unknown-screen', '#home', 'admin'), /открылся/);
  assert.throws(() => verifyTarget('#products?q=3201', '#products', 'admin'), /параметр q/);
  assert.throws(() => verifyTarget('#products?q=3201', '#products?q=3202', 'admin'), /параметр q/);
});

test('кодирование параметра и дополненные параметры PWA сохраняют нужный экран', () => {
  assert.doesNotThrow(() => verifyTarget('#products?q=Урна', '#products?filter=all&q=%D0%A3%D1%80%D0%BD%D0%B0', 'manager'));
});

// Только при явном адресном запуске с выделенной MongoDB.
if (process.env.DC_LOOK_VERIFY_ACCESS === '1') {
  test('вход менеджера в #kit и перенаправление администратора отклонены настоящим маршрутом', async () => {
    const { withTestApp } = await import('./isolated-test-app.mjs');
    const { chromium } = await import('./design-checks/node_modules/playwright-core/index.mjs');
    const originalEnv = { ...process.env };
    const originalDirectory = process.cwd();
    const unchanged = () => {
      assert.equal(process.cwd(), originalDirectory);
      assert.deepEqual(Object.keys(process.env).sort(), Object.keys(originalEnv).sort());
      for (const key of Object.keys(originalEnv)) assert.ok(process.env[key] === originalEnv[key], 'Изменилось имя окружения ' + key);
    };
    await withTestApp(async (origin, _db, fixture) => {
      const admin = { username: fixture.TEST_ADMIN_USERNAME, password: fixture.TEST_ADMIN_PASSWORD };
      const login = await fetch(origin + '/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(admin),
      });
      assert.equal(login.status, 200);
      const { access } = await login.json();
      const manager = { username: 'look-manager', password: 'LocalC283Only123' };
      const created = await fetch(origin + '/api/users', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + access },
        body: JSON.stringify({ ...manager, role: 'manager' }),
      });
      assert.equal(created.status, 201);
      const logs = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-look-access-'));
      try {
        const record = (who, hash) => saveLook(captureLook(origin, who, hash, chromium), logs, { hash });
        await assert.rejects(record(manager, '#kit'), /нужна роль admin/);
        assert.deepEqual(await fs.readdir(logs), []);
        await assert.rejects(record(admin, '#not-a-datacore-screen'), /открылся #home/);
        assert.deepEqual(await fs.readdir(logs), []);
      } finally {
        await fs.rm(logs, { recursive: true, force: true });
      }
    }, { binary: process.env.DC_LOOK_MONGOD });
    unchanged();
    const failure = new Error('Ожидаемая ошибка маршрута');
    await assert.rejects(withTestApp(async () => { throw failure; }, { binary: process.env.DC_LOOK_MONGOD }),
      error => error === failure);
    unchanged();
  });
}
