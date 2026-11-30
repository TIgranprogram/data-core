// C171: реальный HTTP-сервер Пульта; вход, анализ и модель заменены обезличенной fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { createPult } from '../server.mjs';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'pult-c171-ui-'));
const reviewQueueOnly = process.argv.includes('--review-queue');
const output = path.resolve(process.env.DC_INTAKE_UI_PROOF || (reviewQueueOnly ? 'docs/crew/C287-document-review/evidence' : 'docs/crew/C171-document-intake-review'));
const documents = process.platform === 'win32' ? 'C:\\DataCore\\Проверка счетов' : '/DataCore/Проверка счетов';
const owner = 'synthetic-manager'; const target = 'http://127.0.0.1:3102/api';
const arrivalId = '00000000-0000-4000-8000-000000000001';
const name = 'Счёт поставщика 2456 от 20.11.2026 — оборудование мастерской.pdf';
const suspicious = '<img src=x onerror="window.c171Injected=true">';
const issue = { code: 'QUESTION', field: 'gross', message: 'Не подтверждено поле «Итог».', action: 'Сверьте итог счёта с оригиналом.' };
const partyIssue = { code: 'QUESTION', field: 'seller', message: 'ИНН прочитан, но его связь со стороной «поставщик или исполнитель» не подтверждена оригиналом.' };
const pages = ['Счёт № 2456 от 20.11.2026\nООО Альфа ИНН 7707083893\nПлательщик ООО Бета ИНН 7702070139\nУрна 2 шт 50,00 100,00\nВсего 100,00 руб. Без НДС\n' + suspicious];
const raw = {
  kind: 'supplier_invoice', kindEvidence: { page: 1, quote: 'Счёт № 2456 от 20.11.2026' },
  number: { value: '2456', page: 1, quote: 'Счёт № 2456 от 20.11.2026' },
  date: { value: '2026-11-20', page: 1, quote: 'Счёт № 2456 от 20.11.2026' },
  seller: { name: 'ООО Альфа', inn: '7707083893', page: 1, quote: 'Поставщик ООО Альфа ИНН 7707083893' },
  buyer: { name: 'ООО Бета', inn: '7702070139', page: 1, quote: 'Плательщик ООО Бета ИНН 7702070139' },
  currency: { value: 'RUB', page: 1, quote: 'Неподтверждённая цитата модели' }, gross: { value: 101, page: 1, quote: 'Всего 100,00 руб.' },
  vat: { mode: 'none', rate: null, amount: null, page: 1, quote: 'Без НДС' },
  lines: [{ title: 'Урна', qty: 2, unit: 'шт', unitPrice: 50, amount: 100, page: 1, quote: 'Урна 2 шт 50,00 100,00' }],
  doubts: ['Модель нашла два итога, проверьте сумму к оплате.', suspicious],
};
const review = { counts: { pending: 0, checked: 1, question: 1, uploaded: 0 }, items: [
  { arrivalId, name, state: 'question', version: 2, hash: 'a'.repeat(64), issues: [issue],
    maxNotes: [{ kind: 'nearby', group: 'Учебные счета', text: 'Объект <А> · расходы цеха' },
      { kind: 'caption', group: 'Учебные счета', text: 'Заказ № 12-26', suggestion: 'заказ № 12-26' }], copies: [
    { arrivalId, name, receivedAt: '2026-11-20T05:15:00Z' },
    { arrivalId: '00000000-0000-4000-8000-000000000010', name: 'Учебная копия.pdf', receivedAt: '2026-11-20T07:15:00Z' },
  ] },
  { arrivalId: '00000000-0000-4000-8000-000000000002', name: 'Счёт 2457 — проверен локально.pdf', kind: 'supplier_invoice', state: 'checked', version: 1, hash: 'b'.repeat(64), issues: [] },
] };
let picked = false; const opened = []; let analyses = 0; let drafts = 0; let inboxCount = 3;
const originals = []; const decisions = [];
const formatId = '00000000-0000-4000-8000-000000000003';
const formatIssue = { code: 'SOURCE_FORMAT', message: 'Итог PDF расходится с напечатанными позициями.' };
const formatItem = { arrivalId: formatId, name: 'Проверить оформление.pdf', state: 'question', version: 1, hash: 'c'.repeat(64), issues: [formatIssue] };
const quickItems = ['Поставка крепежа.pdf', 'Поставка досок для парковой мебели.pdf'].map((filename, index) => ({
  arrivalId: '00000000-0000-4000-8000-00000000000' + (index + 4),
  name: filename, version: 1, kind: raw.kind, state: 'question', issues: [partyIssue],
  reviewParties: [{ field: 'seller', name: raw.seller.name, inn: raw.seller.inn, page: 1 }],
}));
let partyChecked = false;
function draftFor(selected) {
  if (selected === formatId) return { ...formatItem, owner, target, pages, raw };
  const quick = quickItems.find(item => item.arrivalId === selected);
  if (quick) return { ...quick, owner, target, pages, raw };
  assert.equal(selected, arrivalId);
  const entry = review.items[0];
  return { ...entry, owner, target, pages, raw, kind: raw.kind,
    issues: entry.state === 'checked' ? [] : partyChecked ? [issue] : [issue, partyIssue] };
}
let preparations = 0; let releasePreparation;
const preparationOnly = process.argv.includes('--preparation-only');
const deliveryOnly = process.argv.includes('--delivery-only');
let sends = 0;
const componentSteps = [
  { id: 'windows', title: 'Windows' }, { id: 'disk', title: 'Место для оригиналов и черновиков' },
  { id: 'pdf', title: 'Чтение текстового PDF' }, { id: 'model', title: 'Ответ локальной модели по схеме' },
  { id: 'datacore', title: 'Контур DataCore и права' },
];
const access = `${Buffer.from('{"alg":"test"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600, role: 'manager', version: 1 })).toString('base64url')}.test`;
const inboxFor = root => path.join(root, root.endsWith('default-intake') ? 'Входящие' : 'Inbox');
const engine = {
  async configure({ root }) { return { root, folders: { inbox: inboxFor(root) } }; },
  async status({ root }) { return { counts: { inbox: inboxCount, processing: 0, ready: 0, question: 0 }, folders: { inbox: inboxFor(root) }, running: false }; },
  async report() { return { counts: {}, items: [] }; },
  async reviewStatus(binding) { assert.equal(binding.owner, owner); assert.equal(binding.target, target); return review; },
  async sendReviewCases({ owner: actor, apiBase, token, maxOnly }) {
    assert.equal(actor, owner); assert.equal(apiBase, target); assert.equal(await token(), access);
    if (maxOnly) return { sent: 0, problems: [] };
    review.items[0].caseHandoff = 'sent';
    review.items[0].reviewCaseId = '111111111111111111111111';
    return { sent: 1, problems: [] };
  },
  async processMaxInvoices({ owner:actor, apiBase, token, mode, confirmationId }) {
    assert.equal(actor,owner); assert.equal(apiBase,target); assert.equal(await token(),access);
    if (mode === 'preview') return { id:arrivalId,target,items:[
      {name:'Архивный учебный счёт.pdf',invoiceId:null,number:'М-17',gross:25000,appearedAt:'2026-11-30T20:59:59Z',stage:'received_direct'},
    ], problems:[],exempt:[],confirmed:0 };
    if (mode === 'apply') assert.equal(confirmationId,arrivalId);
    return { target,items:[],problems:[],exempt:[],confirmed: mode === 'apply' ? 1 : 0 };
  },
  async getDraft({ arrivalId: selected }) {
    drafts++;
    return draftFor(selected);
  },
  async getReviewOriginal({ arrivalId: selected }) {
    return { owner, target, original: path.join(documents, draftFor(selected).name) };
  },
  async reviewDecision({ token, arrivalId: selected, version, decision, field, name: partyName, inn, value }) {
    assert.equal(await token(), access);
    decisions.push(decision);
    const quick = quickItems.find(item => item.arrivalId === selected);
    if (selected === formatId) {
      assert.equal(version, formatItem.version++);
      formatItem.returnToManager = decision === 'mark-return';
    } else if (decision === 'confirm-fact') {
      assert.equal(selected, arrivalId);
      assert.equal(field, 'gross');
      assert.equal(value, '100,00');
      const entry = review.items[0];
      assert.equal(version, entry.version++);
      entry.state = 'checked';
      entry.issues = [];
      review.counts.question--;
      review.counts.checked++;
    } else {
      assert.equal(decision, 'confirm-party');
      assert.equal(field, 'seller');
      assert.equal(partyName, raw.seller.name);
      assert.equal(inn, raw.seller.inn);
      if (quick) {
        assert.equal(version, quick.version++);
        quick.state = 'checked';
        quick.issues = [];
        quick.reviewParties = [];
        review.counts.question--;
        review.counts.checked++;
      } else {
        assert.equal(selected, arrivalId);
        assert.equal(version, review.items[0].version++);
        partyChecked = true;
      }
    }
    return draftFor(selected);
  },
  async prepareBatch() {
    return { id: arrivalId, target, items: [{ name: review.items[1].name, version: 1, kind: review.items[1].kind }], problems: [] };
  },
  async sendBatch({ confirmationId }) {
    assert.equal(confirmationId, arrivalId); sends++;
    review.items[1].state = 'uploaded'; review.counts.uploaded = 1; review.counts.checked = 0;
    return { uploaded: 1, problems: [] };
  },
  async analyze({ onProgress, signal, scope }) {
    analyses++;
    if (scope === 'review') return { ...review, processed: 1, total: 1 };
    assert.equal(scope, 'incoming');
    onProgress({ processed: 1, total: 3, current: name, stage: 'proposing', state: 'processing', lastEventAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() });
    if (analyses === 1) {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { ...review, stopped: { code: 'ABORTED' } };
    }
    inboxCount = 0;
    return { ...review, processed: 3, total: 3 };
  },
};
const pult = createPult({
  root: path.resolve(), stateDir: temporary, machine: {}, statusFn: async () => ({ gateFiles: [], branch: 'UI C171', docker: false }),
  documentIntake: {
    defaultRoot: path.join(temporary, 'default-intake'),
    probeModel: async ({ model }) => { if (model !== 'учебная-модель') throw new Error('Offline'); },
    engine: async () => engine,
    prepare: async ({ onStep }) => {
      preparations++;
      if (preparations === 1) {
        onStep?.({ id: 'model', title: 'Ответ локальной модели по схеме', status: 'checking' });
        await new Promise(resolve => { releasePreparation = resolve; });
        const step = { id: 'model', title: 'Ответ локальной модели по схеме', status: 'blocked', recovery: 'Запустите локальную модель и повторите проверку.' };
        onStep?.(step); return { ready: false, steps: [step] };
      }
      const steps = componentSteps.map(step => ({ ...step, status: 'ready' }));
      for (const step of steps) onStep?.(step);
      return { ready: true, steps };
    },
    fetchFn: async () => Response.json({ access, user: { id: owner, role: 'manager', canMoney: true } }),
    pickFolder: async () => picked ? documents : '', openFolder: async value => opened.push(value),
    openOriginal: async value => Boolean(originals.push(value)),
  },
});

let browser;
scenario: try {
  await fs.mkdir(output, { recursive: true });
  const port = await pult.listen(0); const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  const errors = []; const actions = [];
  const screenshot = (name, changed = false) => !deliveryOnly && (!preparationOnly || changed) ? page.screenshot({ path: path.join(output, name) }) : Promise.resolve();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().includes('/api/document-intake/')) actions.push(request.url().split('/').at(-1)); });
  await page.route('**/*', route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  await page.goto(origin); await page.getByRole('button', { name: /Разбор документов/ }).click();
  const control = name => page.getByRole('main').getByRole('button', { name, exact: true });
  const aside = page.getByRole('complementary', { name: 'Настройки и отчёт разбора документов' });
  const sideButton = name => aside.getByRole('button', { name, exact: true });
  await page.getByText('Откройте входящие и сложите туда PDF или XLSX.').waitFor();
  assert.ok(await control('Разобрать входящие').isDisabled());
  assert.equal(await control('Продолжить разбор').count(), 0);
  await control('Отчёт').click(); await aside.getByText('Выберите папку, чтобы открыть её отчёт.').waitFor();
  const inboxCard = page.getByRole('main').locator('.intake-card').filter({ has: page.getByRole('heading', { name: 'Входящие', exact: true }) });
  assert.deepEqual(await inboxCard.getByRole('button').allTextContents(), ['Открыть входящие']);
  await sideButton('Настройки').click();
  await sideButton('Папка…').click(); await page.getByText('Папка осталась прежней.').waitFor();
  const address = page.getByRole('textbox', { name: 'Путь к входящим' });
  await control('Открыть входящие').click();
  await page.getByText('Входящие открыты. Положите туда PDF или XLSX.').waitFor();
  assert.equal(await address.inputValue(), path.join(temporary, 'default-intake', 'Входящие'));
  await sideButton('Отключить папку').click();
  await page.getByText('Папка отключена. Файлы остались на диске.').waitFor();
  picked = true; await sideButton('Папка…').click();
  await page.waitForFunction(expected => document.querySelector('.intake-path input').value === expected, path.join(documents, 'Inbox'));
  for (let i = 0; i < 2; i++) {
    await Promise.all([page.waitForResponse('**/api/document-intake/inbox'), control('Открыть входящие').click()]);
  }
  assert.deepEqual(opened, [path.join(temporary, 'default-intake', 'Входящие'), path.join(documents, 'Inbox'), path.join(documents, 'Inbox')]);
  await sideButton('Настройки').click();
  await aside.getByLabel('Адрес сайта', { exact: true }).fill('https://fixture-outside.invalid/api');
  await sideButton('Сохранить настройки').click(); await aside.getByText('Укажите рабочий сайт или адрес локальной копии', { exact: false }).waitFor();
  await sideButton('Тестовая копия на этом ПК').click();
  await sideButton('Сохранить настройки').click(); await aside.getByText('Настройки сохранены.').waitFor();
  assert.equal(await aside.getByLabel('Логин', { exact: true }).inputValue(), 'admin');
  await sideButton('Проверить LM Studio').click();
  await aside.getByText('Выбранная модель не ответила.', { exact: false }).waitFor();
  await aside.getByLabel('Название модели').fill('учебная-модель');
  await sideButton('Проверить LM Studio').click();
  const modelReady = aside.getByText('LM Studio ответила. Модель готова.', { exact: true });
  await modelReady.waitFor();
  assert.match(await modelReady.getAttribute('class'), /intake-model-ready/);
  if (!reviewQueueOnly) await page.screenshot({ path: path.join(output, 'ui-settings-ready-1440.png') });
  await aside.getByLabel('Логин', { exact: true }).fill('учебный-менеджер');
  await aside.getByLabel('Пароль', { exact: true }).fill('fixture-c171-password');
  await sideButton('Войти').click(); await aside.getByText('Вход выполнен.', { exact: false }).waitFor();
  await aside.getByText('Вход выполнен. Сессия действует только до закрытия Пульта.', { exact: true }).waitFor();
  assert.equal(await aside.getByText('Пульт запомнил вход на этом ПК.', { exact: false }).count(), 0);
  assert.equal(await aside.getByLabel('Пароль', { exact: true }).inputValue(), '');
  assert.doesNotMatch(await page.content(), /fixture-c171-password/);
  assert.doesNotMatch(await fs.readFile(path.join(temporary, 'document-intake.json'), 'utf8'), /fixture-c171-password/);
  if (reviewQueueOnly) {
    const response = page.waitForResponse('**/api/document-intake/reviewqueue');
    await control('Передать спорные на разбор').click();
    assert.equal((await response).status(), 200);
    await page.getByText('Передано в «Разбор документов»: 1.', { exact: true }).waitFor();
    await control('Отчёт').click();
    await aside.getByText('Передано в «Разбор документов».', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, 'pult-review-queue.png') });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await control('Сверить счета MAX…').click();
    await aside.getByText(/Архивный учебный счёт.*Получено 30.11.2026 без склада/).waitFor();
    await page.screenshot({ path: path.join(output, 'pult-max-preview.png') });
    const applied = page.waitForResponse('**/api/document-intake/maxapply');
    await sideButton('Применить к показанным счетам').click();
    assert.equal((await applied).status(),200);
    await page.getByText('Подтверждено счетов MAX: 1',{exact:true}).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS C287: разбор, предпросмотр архивного MAX, состав пачки, кнопка применения, ответы HTTP и отчёт в Edge. Учебный обработчик.');
    break scenario;
  }
  await control('Разобрать входящие').click();
  await page.getByRole('main').getByText('Проверяется', { exact: true }).waitFor();
  await screenshot('ui-preparation-progress-1440-light.png', true);
  releasePreparation();
  await page.getByRole('main').getByText('Нужна подготовка', { exact: true }).waitFor();
  await page.getByRole('main').getByText('Запустите локальную модель и повторите проверку.', { exact: true }).waitFor();
  assert.equal(analyses, 0);
  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 1024, height: 1000 });
  await screenshot('ui-preparation-blocked-1024-dark.png', true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1440, height: 1000 });
  await control('Разобрать входящие').click();
  await page.getByText('Обработано 1 из 3', { exact: true }).waitFor();
  await page.getByText('Файл 2 из 3 · ' + name, { exact: true }).waitFor();
  await page.getByRole('list', { name: 'Этапы разбора файла' }).locator('[aria-current=step]').getByText('Ожидаем ответ LM Studio', { exact: true }).waitFor();
  await page.getByText('Пульт на связи', { exact: true }).waitFor();
  const timer = page.getByText(/^На этапе \d+:\d+$/);
  await timer.waitFor();
  const before = await timer.innerText();
  await page.waitForFunction(previous => document.querySelector('.intake-stage-time')?.textContent !== previous, before);
  await screenshot('ui-model-live-1440-light.png', true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1024, height: 1000 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await screenshot('ui-model-live-1024-dark.png', true);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await page.getByRole('main').getByRole('heading', { name: 'Подготовка ПК' }).count(), 0);
  await aside.getByText('Нужна сверка · 1', { exact: true }).waitFor();
  await screenshot('ui-progress-1440-light.png');
  assert.equal(await control('Разобрать входящие').count(), 0);
  await page.reload(); await page.getByText('Обработано 1 из 3', { exact: true }).waitFor();
  await control('Остановить').click(); await page.getByText('Разбор остановлен.', { exact: false }).waitFor();
  await control('Разобрать входящие').click();
  await page.getByText('Обработано 3 из 3. Во входящих нет новых файлов.', { exact: true }).waitFor();
  assert.ok(await control('Разобрать входящие').isDisabled());
  const disabledBackground = await control('Разобрать входящие').evaluate(button => getComputedStyle(button).backgroundColor);
  assert.equal(disabledBackground, await page.locator('.intake-counts div').first().evaluate(box => getComputedStyle(box).backgroundColor));
  await screenshot('ui-empty-inbox-1440-light.png', true);
  assert.equal(analyses, 2);
  await aside.getByRole('button', { name: `Сверить: ${name}`, exact: true }).click();
  const comparison = aside.getByRole('table', { name: 'Поля для сверки' });
  await comparison.waitFor();
  assert.deepEqual(await comparison.getByRole('columnheader').allTextContents(), ['Поле', 'Прочитал Пульт', 'В оригинале PDF']);
  const total = comparison.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Итог', exact: true }) });
  assert.equal(await total.getByRole('textbox', { name: 'Итог по PDF', exact: true }).inputValue(), '101');
  assert.match(await total.getByRole('cell').last().textContent(), /Всего 100,00 руб/);
  assert.equal(await aside.getByRole('table', { name: 'Остальные реквизиты' }).count(), 0);
  assert.equal(await aside.getByText('Модель нашла два итога, проверьте сумму к оплате.', { exact: true }).isVisible(), false);
  await aside.getByText('ИНН есть на странице 1. Проверьте, чьи это реквизиты.', { exact: true }).waitFor();
  await sideButton('Открыть оригинал PDF').click();
  await page.waitForFunction(() => !document.querySelector('.intake-draft-content .intake-actions button')?.disabled);
  assert.deepEqual(originals, [path.join(documents, name)]);
  await screenshot('ui-review-1440-light.png', true);
  const seller = comparison.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Поставщик', exact: true }) });
  await seller.getByRole('button', { name: 'Исправить', exact: true }).click();
  await seller.getByRole('textbox', { name: 'ИНН по PDF', exact: true }).waitFor();
  await screenshot('ui-review-edit-1440-light.png', true);
  await seller.getByRole('button', { name: 'Отмена', exact: true }).click();
  await seller.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await aside.getByText('Подтверждено. Остались замечания.', { exact: true }).waitFor();
  assert.deepEqual(decisions, ['confirm-party']);
  await aside.getByText('Замечания модели', { exact: true }).click();
  await aside.getByText('Модель нашла два итога, проверьте сумму к оплате.', { exact: true }).waitFor();
  assert.equal(await aside.locator('.intake-model-doubts img').count(), 0);
  await aside.getByText('Замечания модели', { exact: true }).click();
  await aside.getByText('Остальные реквизиты', { exact: true }).click();
  await aside.getByText('Строка PDF не найдена', { exact: true }).waitFor();
  assert.equal(await aside.getByText('Неподтверждённая цитата модели', { exact: true }).count(), 0);
  const number = aside.getByRole('button', { name: 'Номер · открыть страницу 1', exact: true });
  await number.focus(); await page.keyboard.press('Enter');
  await aside.getByRole('combobox', { name: 'Страница', exact: true }).waitFor();
  await aside.locator('pre').filter({ hasText: suspicious }).waitFor();
  assert.equal(await page.evaluate(() => !!window.c171Injected), false); assert.equal(await aside.locator('img').count(), 0);
  await aside.getByText('Текст оригинала', { exact: true }).click();
  await aside.getByText('Остальные реквизиты', { exact: true }).click();
  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 1024, height: 1000 });
  await aside.getByText('Позиции · 1', { exact: true }).click();
  await aside.getByRole('table', { name: 'Позиции документа' }).getByText('Урна 2 шт 50,00 100,00', { exact: true }).waitFor();
  await screenshot('ui-review-1024-dark.png', true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await sideButton('Скрыть: ' + name).click();
  await aside.getByText('Проверено в Пульте · 1', { exact: true }).waitFor();
  await screenshot('ui-report-1024-dark.png');
  assert.equal(await page.getByRole('button', { name: /Подтвердить отправку|Повторить выбранные/ }).count(), 0);
  assert.equal(await page.getByText('Готово к отправке', { exact: false }).count(), 0);
  assert.equal(actions.some(action => ['run', 'resume', 'retry'].includes(action)), false);
  await sideButton('Повторить проверку сомнительных').click();
  await page.getByText('Обработано 1 из 1. Во входящих нет новых файлов.', { exact: true }).waitFor();
  assert.equal(analyses, 3);
  assert.ok(await control('Разобрать входящие').isDisabled());
  await control('Отправить на сайт…').click();
  await aside.getByText('Готово к отправке · 1').waitFor();
  await aside.getByText('Контур ' + target).waitFor();
  assert.equal(sends, 0);
  await sideButton('Отмена').click(); assert.equal(sends, 0);
  await control('Отправить на сайт…').click(); await sideButton('Подтвердить отправку').waitFor();
  await aside.getByText(/версия 1/).filter({ hasText: 'Снабжение → Счета' }).waitFor();
  await page.screenshot({ path: path.join(output, 'ui-delivery-confirmation-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1440, height: 1000 });
  await sideButton('Подтвердить отправку').focus(); await page.keyboard.press('Enter');
  await aside.getByText('Отправлено на сайт · 1').waitFor();
  assert.equal(sends, 1);
  await page.screenshot({ path: path.join(output, 'ui-delivery-receipt-light.png') });
  await aside.getByRole('button', { name: `Сверить: ${name}`, exact: true }).click();
  await aside.getByRole('table', { name: 'Поля для сверки' }).waitFor();
  await sideButton('Скрыть: ' + name).click();
  review.items.push(formatItem, ...quickItems);
  review.counts.question += 3;
  await sideButton('Отчёт').click();
  const reportTable = aside.locator('.intake-report-table');
  await reportTable.getByRole('columnheader', { name: 'Документ', exact: true }).waitFor();
  await reportTable.getByText(formatItem.name, { exact: true }).waitFor();
  const copies = reportTable.locator('details').filter({ hasText: 'Поступления · 2' });
  const notes = reportTable.locator('details').filter({ hasText: 'Сообщения MAX · 2' });
  await notes.locator('summary').click();
  await notes.getByText('Объект <А> · расходы цеха', { exact: true }).waitFor();
  await notes.getByText('Соседнее сообщение · проверьте связь со счётом', { exact: true }).waitFor();
  await notes.getByText('Назначение для сверки · заказ № 12-26', { exact: true }).waitFor();
  await notes.locator('summary').click();
  await copies.locator('summary').press('Enter');
  await copies.getByText('Учебная копия.pdf', { exact: false }).waitFor();
  assert.equal(await copies.locator('li').count(), 2);
  await screenshot('ui-inbox-copies.png', true);
  await copies.locator('summary').click();
  assert.deepEqual(await reportTable.getByRole('columnheader').allTextContents(), ['Документ', 'Сверка', 'Действия']);
  const tableFits = () => reportTable.evaluate(table => table.offsetWidth <= table.parentElement.clientWidth && table.scrollWidth <= table.offsetWidth + 1);
  assert.equal(await tableFits(), true);
  const formatButton = sideButton('Сверить оформление: ' + formatItem.name);
  const formatDraft = page.waitForResponse(response => response.url().endsWith('/api/document-intake/draft')
    && response.request().postDataJSON().arrivalId === formatId);
  await formatButton.click();
  const formatResponse = await formatDraft;
  assert.ok(formatResponse.ok(), await formatResponse.text());
  const markResponse = page.waitForResponse('**/api/document-intake/reviewdecision');
  await sideButton('Пометить для возврата менеджеру').click();
  const marked = await markResponse;
  assert.ok(marked.ok(), await marked.text());
  assert.equal((await marked.json()).returnToManager, true);
  await aside.getByText('Вернуть менеджеру · 1', { exact: true }).waitFor();
  await sideButton('Вернуть на сверку').waitFor({ state: 'visible' });
  await sideButton('Вернуть на сверку').click();
  await aside.getByText('Проверить оформление · 1', { exact: true }).waitFor();
  const formatHide = sideButton('Скрыть: ' + formatItem.name);
  if (await formatHide.isVisible()) await formatHide.click();
  assert.deepEqual(decisions, ['confirm-party', 'mark-return', 'undo-return']);

  const quickLabel = (action, item) => action + ': ' + item.name + ' · Поставщик';
  const [first, second] = quickItems;
  const firstRow = reportTable.getByRole('row').filter({ has: page.getByRole('button', { name: quickLabel('Подтвердить', first), exact: true }) });
  await firstRow.getByText(/7707083893/).waitFor();
  const pdfResponse = page.waitForResponse('**/api/document-intake/original');
  await sideButton('PDF: ' + first.name).click();
  assert.ok((await pdfResponse).ok());
  assert.deepEqual(originals, [path.join(documents, name), path.join(documents, first.name)]);
  await screenshot('ui-report-table-1440-light.png', true);

  await sideButton(quickLabel('Исправить', second)).click();
  const inline = reportTable.locator('.intake-report-detail:not([hidden])');
  const inn = inline.getByRole('textbox', { name: 'ИНН по PDF', exact: true });
  await inn.waitFor();
  const secondRow = reportTable.getByRole('row').filter({ has: page.getByRole('button', { name: 'Скрыть: ' + second.name, exact: true }) });
  assert.equal(await inline.evaluate(node => node.previousElementSibling.innerText.includes('Поставка досок')), true);
  assert.equal(await secondRow.count(), 1);
  assert.equal(await inn.inputValue(), raw.seller.inn);
  await inn.fill('1234');
  await sideButton('Сохранить исправление').click();
  assert.equal(await inn.evaluate(input => input.validity.patternMismatch), true);
  assert.deepEqual(decisions, ['confirm-party', 'mark-return', 'undo-return']);
  const refreshed = page.waitForResponse('**/api/document-intake/reviewreport');
  await sideButton('Отчёт').click();
  await refreshed;
  assert.equal(await inn.inputValue(), '1234');
  await inn.fill(raw.seller.inn);
  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 1024, height: 1000 });
  assert.equal(await tableFits(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await inline.locator('.intake-party-edit').scrollIntoViewIfNeeded();
  await screenshot('ui-report-table-edit-1024-dark.png', true);
  await sideButton('Скрыть: ' + second.name).click();
  assert.equal(await inn.isVisible(), false);
  await reportTable.locator('thead').scrollIntoViewIfNeeded();
  await screenshot('ui-report-table-1024-dark.png', true);
  const beforeQuick = drafts;
  await sideButton(quickLabel('Подтвердить', first)).click();
  await aside.getByText('Проверено в Пульте · 1', { exact: true }).waitFor();
  await page.waitForFunction(label => document.activeElement?.getAttribute('aria-label') === label, quickLabel('Подтвердить', second));
  await page.keyboard.press('Enter');
  await aside.getByText('Проверено в Пульте · 2', { exact: true }).waitFor();
  assert.equal(drafts, beforeQuick);
  assert.deepEqual(decisions, ['confirm-party', 'mark-return', 'undo-return', 'confirm-party', 'confirm-party']);
  assert.equal(sends, 1);

  await sideButton('Сверить: ' + name).click();
  const gross = inline.getByRole('textbox', { name: 'Итог по PDF', exact: true });
  await gross.fill('100,00');
  await gross.scrollIntoViewIfNeeded();
  await screenshot('ui-report-gross-edit-1024-dark.png', true);
  const savedGross = page.waitForResponse('**/api/document-intake/reviewdecision');
  await inline.getByRole('button', { name: 'Сохранить', exact: true }).click();
  assert.ok((await savedGross).ok());
  await aside.getByText('Подтверждено. Документ проверен.', { exact: true }).waitFor();
  await aside.getByText('Проверено в Пульте · 3', { exact: true }).waitFor();
  assert.equal(decisions.at(-1), 'confirm-fact');
  assert.equal(sends, 1);

  await sideButton('Настройки').click(); await sideButton('Выйти').click();
  await sideButton('Войти').waitFor();
  await sideButton('Отчёт').click();
  await aside.getByText('Войдите в DataCore в настройках, чтобы открыть локальные черновики.').waitFor();
  assert.equal((await aside.textContent()).includes(name), false);
  assert.ok(drafts >= 1); assert.deepEqual(errors, []);
  console.log('PASS C171/C230: подготовка, отправка, табличная сверка и правка итога. Синтетический обработчик.');
} finally {
  await browser?.close(); await pult.close();
  assert.equal(path.dirname(temporary), await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(temporary).startsWith('pult-c171-ui-'));
  await fs.rm(temporary, { recursive: true, force: true });
}
