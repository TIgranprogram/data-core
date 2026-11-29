import assert from 'node:assert/strict';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

const supplier = 'Учебный поставщик C283';
const inn = '0000000007';

async function journey(origin, db, credentials) {
  const organizations = db.collection('organizations');
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    page.setDefaultTimeout(15000);
    const posts = [];
    page.on('response', response => {
      if (new URL(response.url()).pathname === '/api/partners' && response.request().method() === 'POST') {
        posts.push(response.status());
      }
    });
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });

    const openForm = () => page.goto(origin + '/app/#partners?type=supplier&new=1');
    const name = page.locator('input[name=name]');
    const field = page.locator('input[name=inn]');
    const create = page.getByRole('button', { name: 'Создать', exact: true });
    const header = page.locator('.drawer-head h2').filter({ hasText: supplier });
    await openForm();
    await name.fill(supplier);
    await field.fill(inn);
    await create.click();
    await header.waitFor();
    const record = await organizations.findOne({ name: supplier, inn });
    assert.ok(record);
    const isSavedCard = url => new URLSearchParams(url.hash.split('?')[1]).get('open') === String(record._id);
    await page.waitForURL(isSavedCard);
    await page.reload();
    await header.waitFor();

    await openForm();
    await name.fill('Второй учебный поставщик');
    await field.fill(inn);
    await create.click();
    const error = page.locator('.form-error').filter({ hasText: /Вернитесь к списку «Контрагенты» и найдите эту карточку по ИНН/ });
    await error.waitFor();
    assert.ok((await error.innerText()).includes(supplier));
    assert.equal(await name.inputValue(), 'Второй учебный поставщик');
    assert.equal(await organizations.countDocuments({ inn }), 1);
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    await page.getByRole('button', { name: 'Да, отменить', exact: true }).click();
    await page.getByPlaceholder('Поиск: название, ИНН, почта, телефон…').fill(inn);
    await page.getByRole('cell', { name: supplier, exact: true }).click();
    await page.waitForURL(isSavedCard);
    await header.waitFor();
    assert.deepEqual(posts, [201, 409]);
  } finally {
    await browser.close();
  }
}

await withTestApp(journey);
console.log('AIT-1 PASS · Chromium 1440×1000 · 201 и 409 · одна запись · тот же ID после перезагрузки и поиска');
