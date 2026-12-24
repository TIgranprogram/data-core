import { mountHome } from './sections/home.js';
import { allowsStockPanel, allowsWoodPanel, canFollow, canOpen, canViewStock, stockScreenAccess, stockView, woodScreen, OWNER } from './core/route-access.js';
import { startRain, stopRain } from './ui/cat-rain.js';
import { startLiveSync, stopLiveSync } from './core/live-sync.js';
import { resetHeldStock } from './core/stock-list.js';
import { isDragging } from './ui/kit/drag.js';
/* «Рабочее место» — вход, шапка, разделы (docs/PRODUCT.md, docs/CANON.md).
 * Раздел = описание в sections/*.js; список, карточка и форма — общие компоненты из ui/. */
import { api, canEditSection, events, login, PREFIX, quietLoadFor, resetRequestScope, session, trackLoad } from './core/api.js';
import { getViewAs, setViewAs, syncViewAsRoles, viewAsActive } from './core/view-as.js';
import { $, h } from './core/dom.js';
import { mark } from './ui/kit/mark.js';
import { closeStep, current, go, onChange, onNav, patch, setGuard } from './core/router.js';
import { confirmDlg, modal } from './ui/kit/dialog.js';
import { searchBox } from './ui/kit/searchbox.js';
import { popout, popoutWanted } from './core/popout.js';
import { installGlobalErrors } from './ui/kit/errors.js';
import { toast, toastError } from './ui/kit/toast.js';
import { icon } from './ui/icons.js';
import { closePopMenu, isOpenFor, openPopMenu } from './ui/kit/pop-menu.js';
import { button, iconButton } from './ui/kit/buttons.js';
import { lookups } from './sections/lookups.js';
/** Включаемые разделы: ФОТ — презентационный (TASKS Д3.6), false — пропадёт из меню и не откроется. */
const FEATURES = { payroll: true };
// раздел «История» — под своим именем: иначе импорт перекрывает window.history и ‹ › ломаются (НВ.1)
import { recoverStale, versionLabel, watchUpdates } from './core/update-check.js';
import { avatarNode } from './ui/avatars.js';
import { bellButton } from './ui/bell.js';
import { chatButton } from './ui/chat-button.js';
import { recentCardsButton, recentRecorder } from './ui/kit/recent-cards.js';
import { serverPrefs, startPrefs } from './core/prefs.js';
import { makeResizable } from './ui/resizer.js';
import { reportError } from './core/errors.js';
import { failBlock } from './ui/kit/busy.js';
import { setCrumbs, crumbsEl } from './ui/kit/crumbs.js';
// Неудачный запрос, включая 4xx: в журнал с методом и безопасным контекстом действий (C160).
events.onFail = (e, { url, method }) => reportError(e, { kind: method === 'GET' ? 'background' : 'action', action: `${method} · ${method === 'GET' ? 'загрузка' : 'запись'}`, url });
// ОШ: любая необработанная ошибка — в сборщик и понятным русским текстом (детали — в консоль), без повторов;
// нет связи — уже видна полоса «нет связи», всплывашка не нужна
installGlobalErrors((e) => { if (recoverStale(e)) return; reportError(e, { kind: 'unhandled' }); if (e?.status !== 0) toastError(e); });

// Скорость: разделы грузятся при первом открытии (import() с кэшем промиса), а не все сразу при старте (канал медленный).
const SECTIONS = {};   // имя раздела -> описание (заполняется по мере загрузки)
const FN = {};         // имя функции монтирования -> функция
// ключ загрузчика -> [загрузчик модуля, [[имя в SECTIONS или @функция, экспорт]]]
const LAZY = {
  // list.js импортирует набор компонентов. Начинаем оба запроса одновременно,
  // чтобы при первом открытии таблицы не ждать ещё один сетевой обмен.
  listUi: [() => Promise.all([import('./ui/kit/list.js'), import('./ui/kit/index.js')]).then(([list]) => list), [['@mountList', 'mountList']]],
  cardUi: [() => import('./ui/kit/card.js'), [['@openCard', 'openCard']]],
  desk: [() => import('./sections/desk.js'), [['@mountDesk', 'mountDesk'], ['desk', 'deskTask']]],
  woodgrid: [() => import('./sections/wood-grid.js'), [['@mountWoodGrid', 'mountWoodGrid'], ['wooditem', 'woodItem']]],
  partwork: [() => import('./sections/part-work.js'), [['partwork','partWork']]], // C122: виды работ детали — правая панель
  requests: [() => import('./sections/requests.js'), [['requests','requests'],['reqreceive','reqReceive']]],
  stock: [() => import('./sections/stock.js'), [['stock','stock'], ['@mountPipeGrid','mountPipeGrid'], ['@mountSheetGrid','mountSheetGrid']]],
  movements: [() => import('./sections/movements.js'), [['movements','movements']]],
  orders: [() => import('./sections/orders.js'), [['orders','orders'],['incpay','incPay'],['incprice','incPrice']]],
  customercontracts: [() => import('./sections/customercontracts.js'), [['customercontracts','customercontracts']]],
  salesorders: [() => import('./sections/salesorders.js'), [['salesorders','salesorders'],['salesorder','salesorder'],['orderedit','orderEdit']]],
  design: [() => import('./sections/design.js'), [['design','design']]],
  work: [() => import('./sections/work.js'), [['work','work'],['worklaunch','workLaunch'],['workplan','workPlan']]],
  workschedule: [() => import('./sections/work-schedule.js'), [['workschedule','workSchedule'],['wsstep','wsStep']]],
  offers: [() => import('./sections/offers.js'), [['offers','offers']]],
  designorder: [() => import('./sections/design-order.js'), [['designorder','designOrder']]],
  prodreq: [() => import('./sections/design-requests.js'), [['prodreq','designRequest']]],
  profile: [() => import('./sections/profile.js'), [['profile','profile']]],
  matching: [() => import('./sections/matching-queue.js'), [['@mountMatchingQueue','mountMatchingQueue'], ['matching','matching']]],
  designsettings: [() => import('./sections/design-settings.js'), [['designsettings','designSettings']]],
  chat: [() => import('./sections/chat.js'), [['chat','chat']]],
  help: [() => import('./sections/atlas.js'), [['help','atlas']]], // старый адрес «Работы с сайтом» — открывает карту сайта
  atlas: [() => import('./sections/atlas.js'), [['atlas','atlas']]],
  shipdo: [() => import('./sections/order-shipments.js'), [['shipdo','shipdo']]],
  partners: [() => import('./sections/partners.js'), [['partners','partners']]],
  contract: [() => import('./sections/contracts.js'), [['contract','contract'],['contracts','contracts']]],
  invoicecard: [() => import('./sections/invoice-workspace.js'), [['invoicecard','invoiceCard']]],
  importaction: [() => import('./sections/request-import-actions.js'), [['importaction','importActionCard']]],
  invoicebasket: [() => import('./sections/invoice-basket-view.js'), [['invoicebasket','invoiceBasket']]],
  invoice: [() => import('./sections/invoice.js'), [['invoice','invoice'],['pasteorder','pasteOrder']]],
  reqstep: [() => import('./sections/request-step.js'), [['reqstep','reqStep']]],
  dicts: [() => import('./sections/dicts.js'), [['dict','dict'],['@mountDicts','mountDicts']]],
  history: [() => import('./sections/history.js'), [['history','history']]],
  products: [() => import('./sections/products.js'), [['products','products']]],
  modules: [() => import('./sections/modules.js'), [['modules','modules'], ['modulecomp','moduleComp']]],
  parts: [() => import('./sections/parts.js'), [['parts','parts'], ['partblank','partBlank']]],
  passports: [() => import('./sections/passports.js'), [['passports','passports']]],
  docs: [() => import('./sections/docs.js'), [['doctpl','doctpl'],['passarchive','passarchive'],['orderpass','orderpass'],['@mountDocs','mountDocs']]],
  kp: [() => import('./sections/kp.js'), [['kp','kp'],['catalogimport','catalogImport'],['fromorders','fromOrders'],['frompassports','fromPassports']]],
  catalog: [() => import('./sections/request-catalog-screen.js'), [['catalog','requestCatalogScreen']]],
  suppliercatalog: [() => import('./sections/supplier-catalog.js'), [['suppliercatalog','supplierCatalog'],['pricelist','priceList']]],
  composition: [() => import('./sections/composition.js'), [['composition','composition']]],
  bulkedit: [() => import('./sections/bulk-edit.js'), [['bulkedit','bulkEdit']]],
  stockop: [() => import('./sections/stock-ops.js'), [['stockop','stockOp']]],
  offerpack: [() => import('./sections/offer-pack.js'), [['offerpack','offerPack']]],
  offerfunnel: [() => import('./sections/offers/funnel/index.js'), [['offerfunnel','offerFunnel']]],
  offerproject: [() => import('./sections/offers/project.js'), [['offerproject','offerProject']]],
  orderbulk: [() => import('./sections/order-bulk.js'), [['orderbulk','orderBulk']]],
  requestcart: [() => import('./sections/request-cart.js'), [['requestcart','requestCart']]],
  techsheet: [() => import('./sections/tech-sheet.js'), [['techsheet','techSheet']]],
  stockissue: [() => import('./sections/stock-issue.js'), [['stockissue','stockIssue']]],
  passfunnel: [() => import('./sections/passports/funnel/index.js'), [['passfunnel','passFunnel']]],
  resedit: [() => import('./sections/reservation-edit.js'), [['resedit','resEdit']]],
  specimport: [() => import('./ui/spec-import.js'), [['specimport','specImport']]],
  compsug: [() => import('./ui/composition-suggest.js'), [['compsug','compSuggest']]],
  ptext: [() => import('./sections/passport-texts.js'), [['ptext','ptext'],['ptextview','ptextview']]],
  ptnode: [() => import('./sections/passport-tree.js'), [['ptnode','ptnode']]],
  stockzone: [() => import('./sections/stock-zones.js'), [['stockzone','stockzone']]],
  money: [() => import('./sections/money.js'), [['@mountMoney','mountMoney'],['finstart','finStart']]],
  moneyclassification: [() => import('./sections/money-classification.js'), [['moneyclassification','moneyClassification']]],
  expenses: [() => import('./sections/expenses.js'), [['expense','expense'],['expenses','expenses']]],
  payroll: [() => import('./sections/payroll.js'), [['@mountPayroll','mountPayroll'],['payout','payout']]],
  staff: [() => import('./sections/staff.js'), [['@mountStaff','mountStaff'],['staffcard','staffCard'],['zonecard','zoneCard']]],
  kit: [() => import('./sections/kit.js'), [['kit','kit']]],
  trash: [() => import('./sections/trash.js'), [['@mountTrash','mountTrash']]],
  fill: [() => import('./sections/fill.js'), [['@mountFill','mountFill']]],
  search: [() => import('./sections/search.js'), [['@mountSearch','mountSearch']]],
  invoiceTab: [() => import('./sections/invoices-tab.js'), [['@mountInvoicesTab','mountInvoicesTab']]],
  reqtabs: [() => import('./sections/requests-tabs.js'), [['@mountRequests','mountRequests']]],
  'stock-mobile': [() => import('./sections/stock-mobile.js'), [['stock-mobile','stockMobile']]],
};
// имя раздела (адрес / ?of=) -> ключ загрузчика, если они различаются
const LOADER_OF = { salesorder: 'salesorders', orderedit: 'salesorders', worklaunch: 'work', workplan: 'work', wsstep: 'workschedule', pasteorder: 'invoice', dict: 'dicts', dicts: 'dicts', doctpl: 'docs', passarchive: 'docs', orderpass: 'docs', catalogimport: 'kp', fromorders: 'kp', frompassports: 'kp', ptextview: 'ptext', staffcard: 'staff', zonecard: 'staff', contracts: 'contract', expense: 'expenses', incpay: 'orders', incprice: 'orders', payout: 'payroll', finstart: 'money', reqreceive: 'requests', pricelist: 'suppliercatalog', modulecomp: 'modules', partblank: 'parts' };
const loading = {};
/** Загрузить модуль раздела (один раз; при сбое промис сбрасывается — повтор по «Повторить»). */
function loadSec(key) {
  const def = LAZY[key];
  if (!def) return Promise.resolve();
  return (loading[key] ??= def[0]().then((m) => {
    // старый файл из кэша рядом с новым main.js: без этой проверки — «FN.… is not a function» и бесконечная перерисовка
    if (def[1].some(([, exp]) => m[exp] === undefined)) throw new Error('Приложение обновилось. Обновите страницу (F5).');
    for (const [name, exp] of def[1]) { if (name[0] === '@') FN[name.slice(1)] = m[exp]; else SECTIONS[name] = m[exp]; }
  }).catch((e) => { delete loading[key]; throw e; })); // старая копия + переехавшие файлы — сами на новую версию
}
// Для реестров запрашиваем таблицу одновременно с разделом. Иначе браузер
// обнаружит её лишь через два уровня импортов, а render повторит поиск модулей.
const LIST_ROUTES = new Set(['requests', 'parts', 'modules', 'products', 'offers', 'customercontracts', 'salesorders']);
/** Какие модули ещё нужны экрану: сам раздел + раздел панели справа (?of=). */
function needed(section, params) {
  const keys = new Set();
  const add = (n) => { const k = LOADER_OF[n] || n; if (LAZY[k]) keys.add(k); };
  add(section); add(params?.of);
  if (LIST_ROUTES.has(section) || SECTIONS[section]?.list) keys.add('listUi');
  if (params?.new || params?.open) keys.add('cardUi');
  if (section === 'stock' && woodScreen(session, params?.view)) keys.add('woodgrid');
  if (section === 'requests') { keys.add('reqtabs'); if (params?.tab === 'invoices') keys.add('invoiceTab'); }
  if (section === 'money' && params?.tab === 'debts') keys.add('orders'); // «Долги» — список из orders.js
  return [...keys].filter((k) => LAZY[k][1].some(([n]) => (n[0] === '@' ? !FN[n.slice(1)] : !SECTIONS[n])));
}
const NAV = [['desk', 'Рабочий стол', 'board'], ['home', 'Сегодня', 'home'], ['requests', 'Заявки', 'requests'], ['stock', 'Остатки', 'stock'], ['catalog', 'Каталог номенклатуры', 'partners'], ['contracts', 'Договоры поставщиков', 'orders'], ['customercontracts', 'Договоры заказчиков', 'orders'], ['salesorders', 'Заказы', 'orders'], ['matching', 'Сопоставление', 'orders'], ['design', 'Проектирование', 'board'], ['work', 'В работе', 'ops'], ['workschedule', 'Гант', 'ops'], ['products', 'Продукция', 'stock'], ['modules', 'Модули', 'gallery'], ['parts', 'Детали', 'table'], ['offers', 'КП', 'orders'], ['docs', 'Документация', 'orders'], ['partners', 'Контрагенты', 'partners'], ['money', 'Доходы и расходы', 'money'], ['expenses', 'Прочие расходы', 'money'], ['payroll', 'ФОТ', 'partners'], ['staff', 'Сотрудники', 'partners'], ['stock-mobile', 'Склад · мобильный', 'stock']];
/** Стартовый экран: роль «Ассистент кладовщика» — сразу своя страница. */
const defaultSection = () => session.onlyStockMobile ? 'stock-mobile' : isStockRole() && allowed('stock') ? 'stock' : 'home';
// ЦВ-1: раздел данных → цвет (--sec-*)
const SEC_OF = { requests: 'supply', catalog: 'supply', suppliercatalog: 'supply', contracts: 'supply', stock: 'stock', movements: 'stock', customercontracts: 'orders', salesorders: 'orders', matching: 'orders', design: 'orders', work: 'orders', workschedule: 'orders', docs: 'products', products: 'products', modules: 'products', parts: 'products', offers: 'orders', orders: 'money', money: 'money', expenses: 'money' };
// Группа меню по разделу — для хлебных крошек (те же группы, что в боковом меню)
/** Куда ведёт группа в крошках: первый раздел по цепочке. */
const GROUP_FIRST = { 'Производство': 'offers', 'Продукция': 'products', 'Склад': 'stock', 'Снабжение': 'requests', 'Деньги': 'money', 'Управление': 'staff' };
const GROUP_OF = { customercontracts: 'Производство', salesorders: 'Производство', matching: 'Производство', design: 'Производство', work: 'Производство', workschedule: 'Производство', products: 'Продукция', modules: 'Продукция', parts: 'Продукция', offers: 'Производство', docs: 'Продукция', stock: 'Склад', 'stock-mobile': 'Склад', requests: 'Снабжение', catalog: 'Снабжение', suppliercatalog: 'Снабжение', contracts: 'Снабжение', orders: 'Деньги', money: 'Деньги', expenses: 'Деньги', payroll: 'Деньги', staff: 'Управление' };
const NAV_IDS = new Set(NAV.map(([id]) => id));
const allowed = (route, screen, params) => canOpen(session, route, screen, params) && (!['payroll', 'payout'].includes(route) || FEATURES.payroll);
const root = $('#root');

// ---------- Вход ----------
/** Роли склада: свой экран (таблица как Excel) и фон — котики у «Труборез», собачки у «Лазер лист». */
const isPipeRole = () => stockView(session.user) === 'pipe';
const isSheetRole = () => stockView(session.user) === 'sheet';
const isStockRole = () => Boolean(stockView(session.user));
/** Фон и подпись меню склада: после входа, «Смотреть как» и обновления /me — иначе котики не появляются. */
const stockTheme = () => { if (isPipeRole()) startRain('cats'); else if (isSheetRole()) startRain('dogs'); else stopRain(); };
const stockNavLabel = () => (isPipeRole() ? 'Трубы' : isSheetRole() ? 'Листы' : stockView(session.user) === 'wood' ? 'Деревообработка' : 'Остатки');

function showLogin(message) {
  // Несколько фоновых запросов могут сообщить об одной завершившейся сессии.
  if (root.querySelector('form.login-card')) return;
  stopRain();
  stopLiveSync();
  let last = ''; try { last = localStorage.getItem('dca_last_user') || ''; } catch { /* приватный режим */ }
  closeCard();
  unmountList();
  const err = h('div', { class: 'form-error', hidden: !message }, message || '');
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, value: last });
  const pass = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const remember = h('input', { type: 'checkbox', name: 'remember', checked: true });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Войти');
  const heading = h('h1', null, 'Вход');
  const form = h('form', { class: 'login-card' },
    h('img', { src: 'icon.svg', alt: '' }), heading, h('div', { class: 'muted' }, 'Введите логин и пароль сотрудника.'),
    err, h('label', { class: 'field' }, h('span', null, 'Логин'), user), h('label', { class: 'field' }, h('span', null, 'Пароль'), pass),
    h('label', { class: 'check' }, remember, ' Запомнить меня'), btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true; btn.textContent = 'Вход…'; err.hidden = true;
    try { await login(user.value.trim(), pass.value, remember.checked); showApp(); serverPrefs(session.user?.uiPrefs); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Войти'; pass.select(); }
  });
  root.replaceChildren(h('div', { class: 'login' },
    h('div', { class: 'login-art' }, h('img', { src: 'icon.svg', alt: '', style: { width: '48px', height: '48px' } }),
      h('h2', null, 'Рабочее место — ', h('span', { class: 'gold' }, 'заявки, склад и учёт'), ' в одном окне'),
      h('p', null, 'Все данные — в единой базе компании: заявки снабжения, остатки и движения склада.')),
    h('div', { class: 'login-side' }, form)));
  (last && message ? pass : user).focus(); // сессия завершилась: логин подставлен, фокус на пароле
}
events.onAuthLost = () => { session.clear(); showLogin('Сессия завершена — войдите снова'); };
events.onSessionChanged = () => location.reload();

// ---------- «Обновить приложение» (2026-10-22): у установленного приложения нет кнопки браузера «обновить» ----------
// 2026-10-24: пункта «Обновить приложение» нет — новая версия приходит в колокольчик; внизу меню — тихий номер «v1.245»
function appVersion() {
  const el = h('div', { class: 'side-ver-foot' });
  versionLabel(el);
  return el;
}

// ---------- «Установить на телефон» (TASKS МП.2–МП.3) ----------
// Android Chrome отдаёт событие установки — кнопка сразу ставит приложение; иначе (iPhone, другой браузер) — короткая инструкция.
// Уже установленное (открыто как приложение) кнопку не показывает.
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
/** Пункт «Установить на телефон»: null, если уже установлено. */
function installItem() {
  if (isInstalled()) return null;
  return { label: 'Установить на телефон', icon: 'phone', onSelect: async () => {
    if (installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => null); installEvt = null; return; }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    modal({ title: 'Установить на телефон', okText: 'Понятно', cancelText: 'Закрыть', body: h('div', null,
      h('p', null, 'Приложение ставится прямо из браузера — значок появится на экране телефона, открывается как обычное приложение и работает без связи (изменения уйдут, когда связь появится).'),
      ios
        ? h('ol', null, h('li', null, 'Откройте этот адрес в Safari.'), h('li', null, 'Нажмите «Поделиться» (квадрат со стрелкой).'), h('li', null, 'Выберите «На экран „Домой“».'))
        : h('ol', null, h('li', null, 'Откройте этот адрес в Chrome на телефоне и войдите.'), h('li', null, 'Нажмите ⋮ (три точки справа сверху).'), h('li', null, 'Выберите «Установить приложение» или «Добавить на главный экран».')),
      h('p', { class: 'hint' }, 'Адрес: ' + location.origin + location.pathname)) });
  } };
}

// ---------- Каркас: меню слева, сверху поиск ----------
let navLinks = {};
let netBar;
let shellEl;
function shell() {
  const link = (id, label, ico) => h('a', { class: 'side-link' + (SEC_OF[id] ? ' sec-' + SEC_OF[id] : ''), href: '#' + id, title: label,
    onclick: event => {
      shellEl.classList.remove('nav-open');
      if (id === 'catalog' && mounted?.section === 'catalog' && event.button === 0 &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) mounted.list.showStorefront?.();
    } },
    icon(ico), h('span', { class: 'lbl' }, label), h('span', { class: 'cnt', hidden: true }));
  // SK-8b: только разделы, отмеченные у роли (нет отметок — все, как раньше)
  navLinks = Object.fromEntries(NAV.filter(([id]) => allowed(id)).map(([id, label, ico]) => [id, link(id, id === 'stock' ? stockNavLabel() : label, ico)]));
  const group = (title, ...links) => (links.some(Boolean) ? [h('div', { class: 'side-group' }, title), ...links] : null);
  let gsb;
  // Ищет сразу при вводе (от 2 знаков, пауза 0,4 с); в истории — один шаг «Поиск», а не каждая буква. Enter — сразу.
  // ПО.1: стёрли строку — назад на экран, с которого начали искать (без новой записи истории); 1 знак — не ищем
  let searchFrom = null;
  const runSearch = (raw) => {
    const q = String(raw ?? '').trim();
    if (!q) { if (current().section === 'search') { const [sec, qs = ''] = (searchFrom || '#home').replace(/^#/, '').split('?'); go(sec || 'home', Object.fromEntries(new URLSearchParams(qs)), { replace: true }); } searchFrom = null; return; }
    if (q.length < 2) return;
    if (current().section !== 'search') searchFrom = location.hash || '#home';
    go('search', { q }, { replace: current().section === 'search' });
  };
  // общий поиск (ПО.3): от 2 знаков (1 — подсказка), пауза 0,4 с, крестик / Esc — очистить и вернуться
  gsb = searchBox({ placeholder: 'Найти заявку, счёт, товар, поставщика…', label: 'Поиск по всему', delay: 400, minLength: 2, className: 'gs-box', onSearch: runSearch, onEnter: (q) => { if (q.length >= 2) gsb.input.blur(); } });
  const gs = gsb.input;
  document.addEventListener('keydown', (e) => {
    if (allowed('search') && e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) { e.preventDefault(); gs.focus(); }
  });
  const sidebar = h('aside', { class: 'sidebar', 'aria-label': 'Меню' },
    h('a', { class: 'brand', href: '#' + defaultSection(), 'aria-label': 'Рабочее место — на главную' }, h('img', { src: 'icon.svg', alt: '' }), h('span', null, 'Рабочее место', h('small', null, 'единая база'))),
    navLinks.desk, navLinks.home,
    // порядок разделов — пользователь 2026-10-28: Производство, Продукция, Склад, Снабжение, Деньги
    // «Сопоставление» не в меню (C016/C017): вход из Заказов и бейджа «не сопоставлено»; #matching и права в NAV оставляем
    group('Производство', navLinks.offers, navLinks.customercontracts, navLinks.salesorders, navLinks.design, navLinks.work), // Гант — один: «В работе → Гант» (C053); #workschedule — для старых ссылок
    group('Продукция', navLinks.products, navLinks.modules, navLinks.parts, session.canEdit ? navLinks.docs : null),
    group('Склад', navLinks.stock, navLinks['stock-mobile'], ...(navLinks.stock && (session.isAdmin || !isStockRole()) ? [canViewStock(session, 'pipe') ? link('stock?view=pipe', 'Экран «Труборез»', 'stock') : null, canViewStock(session, 'sheet') ? link('stock?view=sheet', 'Экран «Лазер лист»', 'stock') : null, session.isAdmin ? link('stock?view=wood', 'Деревообработка', 'stock') : null] : [])),
    group('Снабжение', navLinks.requests, navLinks.catalog, navLinks.contracts),
    session.canMoney ? group('Деньги', navLinks.money, navLinks.expenses, FEATURES.payroll && session.canMoney && session.canPayroll ? navLinks.payroll : null) : null,
    group('Управление', navLinks.staff),
    h('div', { class: 'side-foot' }, settingsButton(), appVersion()));
  netBar = h('div', { class: 'net-off', role: 'status', hidden: true }, 'Нет связи с сервером — изменения сейчас не сохранятся. Проверьте интернет.');
  // ‹ › (НВ.3): неактивны, когда некуда; подсказка — куда ведут («Назад: Склад»)
  const backBtn = h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Назад', onclick: () => window.history.back() }, '‹');
  const fwdBtn = h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Вперёд', onclick: () => window.history.forward() }, '›');
  onNav((i) => {
    backBtn.disabled = !i.canBack; fwdBtn.disabled = !i.canForward;
    backBtn.title = i.canBack ? `Назад: ${screenTitle(i.backUrl)} (Alt+←)` : 'Назад — это первый экран';
    fwdBtn.title = i.canForward ? `Вперёд: ${screenTitle(i.forwardUrl)} (Alt+→)` : 'Вперёд — некуда';
  });
  const viewBar = viewAsBar();
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'btn btn-ghost btn-icon burger', type: 'button', 'aria-label': 'Меню', onclick: () => shellEl.classList.toggle('nav-open') }, icon('menu')),
    // назад / вперёд — всегда в одном месте (история браузера: раздел, фильтр, открытая карточка)
    h('div', { class: 'histnav' },
      backBtn, fwdBtn),
    allowed('search') ? h('div', { class: 'gsearch' }, gsb.el, h('kbd', null, '/')) : null,
    allowed('chat') ? chatButton() : null,
    h('div', { class: 'topbar-actions' },
      recentCardsButton(id => (NAV_IDS.has(id) || Object.hasOwn(OWNER, id)) && allowed(id)),
      bellButton(),
      avatarButton()));
  const main = h('main', { class: 'page', id: 'page' });
  makeResizable(sidebar, { prefKey: 'sidebarW', edge: 'right', label: 'Ширина меню' }); // ШП
  shellEl = h('div', { class: 'shell' }, sidebar, h('div', { class: 'side-back', onclick: () => shellEl.classList.remove('nav-open') }),
    h('div', { class: 'main' }, topbar, viewBar, crumbsEl, netBar, main));
  root.replaceChildren(shellEl);
  refreshCounts();
  return { main, gs, gsb };
}
const roleName = (r) => ({ admin: 'администратор', director: 'руководитель', manager: 'менеджер', user: 'просмотр' })[r] || (r ? 'другая роль' : '');

/** Полоса просмотра роли. Скрыта, когда смотрим как обычно. Кнопка сбрасывает выбор локально. */
function viewAsBar() {
  if (!viewAsActive(session.realUser)) return null;
  const label = session.user?.roleLabel || 'роль';
  return h('div', { class: 'view-as', role: 'status' },
    h('span', null, 'Сейчас как: ', h('b', null, label), ' · только просмотр'),
    button({ label: 'Вернуть свою роль', size: 'S', kind: 'secondary', onClick: () => setViewAs(null) }));
}

/** Меню заново — как после смены разделов роли. Карточка откроется снова, если адрес её держит. */
function rebuildShell() {
  if (!ui) return;
  startPrefs(session.realUser, { resumePending: false });
  stockTheme(); // «Смотреть как Труборез» / смена роли — котики и таблица труб, не обычные «Остатки»
  closeCard();
  unmountList();
  ui = shell();
  render(current());
}
// SW-6: запись ждёт сервер (переключение, обрыв) — полоса другим текстом: запрос не потерян, повторится сам
const NET_OFF = 'Нет связи с сервером — изменения сейчас не сохранятся. Проверьте интернет.';
const NET_WAIT = 'Нет соединения с сервером. Подождите, повторяем запрос.';
let writeWaiting = false, netUp = true;
const paintNet = () => { if (!netBar) return; netBar.textContent = writeWaiting ? NET_WAIT : NET_OFF; netBar.classList.toggle('wait', writeWaiting); netBar.hidden = !writeWaiting && netUp; };
events.onNet = (ok) => { netUp = ok; paintNet(); };
events.onWait = (on, restored) => { writeWaiting = on; paintNet(); if (!on && restored) toast('Соединение восстановлено'); };

const logout = () => { session.clear(); showLogin(); };

/** Низ меню: один пункт «Настройки» → всплывающее меню вверх (DESIGN §4 «Всплывающее меню»). */
function settingsButton() {
  const btn = h('button', { class: 'side-link side-settings', type: 'button', title: 'Настройки', 'aria-label': 'Настройки', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: () => {
      if (isOpenFor(btn)) { closePopMenu(); return; }
      shellEl.classList.remove('nav-open');
      const seesHistory = allowed('history');
      const nav = (id) => ({ label: id === 'dicts' ? 'Справочники' : id === 'trash' ? 'Корзина' : 'История', icon: id, href: '#' + id });
      openPopMenu({ anchor: btn, side: 'up', cls: 'pm-settings', groups: [
        isStockRole() ? null : { title: 'Данные', items: [nav('dicts'), nav('trash'), seesHistory ? nav('history') : null].filter(Boolean) },
        session.role === 'admin' ? {
          title: 'Система', items: [{ label: 'Администрирование', icon: 'admin', href: PREFIX + '/admin/' }],
        } : null,
        { title: 'Приложение', items: [installItem()] },
        { sep: true, items: [{ label: 'Выйти', icon: 'logout', danger: true, onSelect: logout }] },
      ] });
    } }, icon('settings'), h('span', { class: 'lbl' }, 'Настройки'));
  return btn;
}

const historyButton = () => h('a', { class: 'btn btn-ghost btn-icon', href: '#history', title: 'История', 'aria-label': 'История' }, icon('history'));

/** Аватар в шапке → «Мой профиль», карта сайта, тема и выход. */
function avatarButton() {
  const btn = iconButton({ icon: null, label: 'Профиль', menu: true,
    onClick: () => {
      if (isOpenFor(btn)) { closePopMenu(); return; }
      openPopMenu({ anchor: btn, side: 'down', cls: 'pm-user',
        head: h('div', { class: 'pm-who' }, h('b', null, session.name || ''), h('span', null, session.user?.roleLabel || roleName(session.user?.role))),
        groups: [
          { items: [{ label: 'Мой профиль', icon: 'admin', onSelect: () => go(current().section, { ...current().params, of: 'profile', open: 'me' }) },
            { label: 'Карта сайта', icon: 'help', onSelect: () => { window.location.hash = '#atlas'; } },
            { label: 'Тема: ' + (window.dcTheme?.name() || 'как в системе'), icon: 'theme', onSelect: () => window.dcTheme?.cycle() }] },
          { sep: true, items: [{ label: 'Выйти', icon: 'logout', danger: true, onSelect: logout }] }] });
    } });
  const paint = () => {
    btn.title = session.name || 'Профиль'; btn.setAttribute('aria-label', 'Профиль: ' + (session.name || ''));
    btn.replaceChildren(avatarNode(session.user || {}, 32));
  };
  paint();
  window.addEventListener('dc:profile', () => { if (btn.isConnected) paint(); });
  return btn;
}

/** Счётчики в меню: активные заявки и позиции склада ниже минимума. */
let noCounters = false;
async function refreshCounts(only) {
  if (stockView(session.user) === 'wood') return; // Счётчики всего склада не описывают эту зону.
  const set = (id, n) => { const c = navLinks[id]?.querySelector('.cnt'); if (c) { c.textContent = String(n); c.hidden = !n; } };
  // SK-8d: только по разделам, открытым роли (закрытые сервер отдаёт 403); каждый запрос — сам по себе, сбой одного не гасит другие
  const get = (id, path, query) => (session.sees(id) && (!only || only.has(id)) ? api(path, { query: { limit: 1, ...query } }).catch(() => null) : Promise.resolve(null));
  // SPEED-2: один лёгкий запрос; сервер без /me/counters (404) — прежние шесть
  if (!noCounters) {
    try {
      const c = await api('/me/counters');
      const put = (id, key, n) => { if ((!only || only.has(id)) && n != null) set(id, n); };
      put('requests', 'requests', c.requests); put('stock', 'stockLow', c.stockLow); put('money', 'awaiting', c.awaiting);
      put('salesorders', 'salesorders', c.salesorders); put('design', 'design', c.design); put('work', 'work', c.work);
      return;
    } catch (e) { if (e?.status === 404) noCounters = true; /* иное — пробуем по-старому */ }
  }
  try {
    const [r, s, o, so, dz, wk] = await Promise.all([get('requests', '/supply/requests', {status: 'ordered', orderedBoard: 1}), get('stock', '/stock/items', { held: '1' }), get('money', '/incomes'), get('salesorders', '/production-orders'), get('design', '/design-tasks'), get('work', '/work-tasks')]);
    if (o) set('money', o.counts?.awaiting || 0); // «ждём оплату» — на пункте «Платёжный календарь»
    if (so) set('salesorders', so.counts?.active || 0); // заказы производства, не договоры
    if (dz) set('design', (dz.counts?.queue || 0) + (dz.counts?.work || 0));
    if (wk) set('work', (wk.counts?.waiting || 0) + (wk.counts?.work || 0));
    if (r) { const c = r.counts || {}; set('requests', (c.requested || 0) + (c.in_progress || 0) + (c.ordered || 0) + (c.paid || 0)); }
    if (s) set('stock', s.counts?.low || 0);
  } catch { /* счётчики не критичны */ }
}

// ---------- Разделы ----------
let ui = null;            // { main, gs }
let mounted = null;       // { key, section, list }
let card = null;          // { key, handle }
let closedCardFocus = null;

function closeCard() { if (card) { card.handle.close(); card = null; } }
function unmountList() { mounted?.list?.destroy?.(); mounted = null; }
/** Экран пересоздаётся только при смене раздела (и поиска по всему — у него свой запрос); остальное — update(). */
const screenKey = (section, params) => (section === 'passports' ? 'docs' : section) + (section === 'search' ? '?' + (params.q || '') : '') + (section === 'stock' && params.view ? ':' + params.view : '');

/** Параметры адреса, которые принадлежат правой панели (остальное — экрану слева). */
const keepsWorkOrderFilter = (section, params) => !params.new && (section === 'work' && !params.of
  || section === 'design' && (!params.of || ['designorder', 'designsettings'].includes(params.of)));
const CARD_PARAMS = ['productTab', 'open', 'new', 'of', 'fill', 'title', 'unit', 'categoryName', 'op', 'materialId', 'rid', 'orderId', 'productionNo', 'lid', 'dstatus', 'lineId', 'draftLines', 'article', 'supplierName', 'supplierId', 'priceHint', 'productUrl', 'workerZone', 'workerKind', 'arrival'];
/**
 * Работа в правой панели не меняет экран слева (решение владельца 2026-11-15): панель открыта, ссылка из неё ведёт
 * к записи другого раздела (#stock?open=…) — экран остаётся, запись открывается справа как of=stock. Выход — ✕ или меню слева.
 */
function keepScreen(section, params) {
  const here = mounted?.section;
  if (!card || !here || section === here || params.of || !(params.open || params.new)) return false;
  if (['passports', 'q='].some((x) => section.startsWith(x)) || !allowed(section)) return false; // у них свой переадрес
  // параметры экрана — из адреса открытой панели (там же поиск и фильтры списка слева)
  const q = (card.hash || '').split('?')[1] || '';
  const base = Object.fromEntries(new URLSearchParams(q));
  const screen = Object.fromEntries(Object.entries(base).filter(([k]) => !CARD_PARAMS.includes(k)));
  const forCard = Object.fromEntries(Object.entries(params).filter(([k]) => CARD_PARAMS.includes(k))); // tab, q ссылки — не для экрана слева
  go(here, { ...screen, ...forCard, of: section }, { replace: true });
  return true;
}

function render(c) {
  // Отложенный lazy callback не обходит незавершённый guard программного перехода.
  if (card?.handle?.isDirty?.() && routeKey(c) !== routeKey(acceptedRoute)) return;
  const { section, params } = c;
  if (!section) { go(defaultSection(), {}, { replace: true }); return; }
  if (section === 'design' && (params.designOrder || params.status === 'all')) {
    go(section, { ...params, orderId: params.orderId || params.designOrder, designOrder: undefined,
      status: params.status === 'all' ? undefined : params.status }, { replace: true });
    return;
  }
  // QR-наклейка: ссылка …/db/app/#q=<код>. Мобильный склад — сразу «Принять / Выдать»; остальные — карточка позиции или изделия
  if (section.startsWith('q=')) {
    const code = decodeURIComponent(section.slice(2));
    if (session.onlyStockMobile || mounted?.section === 'stock-mobile') go('stock-mobile', { q: code }, { replace: true });
    else import('./sections/qr.js').then((m) => m.routeCode(code, defaultSection()));
    return;
  }
  if (!allowed(section) || (section === 'stock' && !canViewStock(session, params.view))) {
    toast('Этот раздел для вашей роли закрыт.');
    go(defaultSection(), {}, { replace: true }); return;
  }
  const isWood = section === 'stock' && woodScreen(session, params.view);
  if ((section === 'stock' && !allowsStockPanel(session, params)) || (isWood && !allowsWoodPanel(session, params)) || (params.of === 'wooditem' && !isWood)) {
    const screen = Object.fromEntries(Object.entries(params).filter(([key]) => !CARD_PARAMS.includes(key)));
    go(section, screen, { replace: true }); return;
  }
  if (params.of && !allowed(params.of, section, params)) {
    toast('Эта карточка для вашей роли закрыта.');
    const screen = Object.fromEntries(Object.entries(params).filter(([key]) => !CARD_PARAMS.includes(key)));
    go(section, screen, { replace: true }); return;
  }
  const catalogMaterial = (params.of || section) === 'suppliercatalog' && /^m:[a-f0-9]{24}$/i.test(params.open || '') ? params.open.slice(2) : null;
  if (catalogMaterial && canFollow(session, '#stock?open=' + catalogMaterial)) {
    go(section, { ...params, of: 'stock', open: catalogMaterial }, { replace: true });
    return;
  }
  if (keepScreen(section, params)) return;
  // старый раздел «Позиции и оплаты» (#orders) ушёл из меню: список — «Деньги → Долги», карточка позиции — справа (of=orders)
  if (section === 'orders') { const { open, new: isNew, ...rest } = params; go('money', { ...rest, tab: 'debts', ...(open || isNew ? { of: 'orders', ...(open ? { open } : { new: isNew }) } : {}) }, { replace: true }); return; }
  // разделы грузятся при первом открытии: пока модуль едет — прежний экран на месте, потом тот же render
  if (section === 'requests' && params.tab === 'invoices' && params.open && !params.of) { patch({ of: 'invoicecard' }); return; }
  const miss = needed(section, params);
  if (miss.length) {
    const shell = ui, generation = routeSeq, key = routeKey(c);
    const isCurrent = () => shell === ui && shell.main.isConnected && generation === routeSeq && key === routeKey(current());
    trackLoad(Promise.all(miss.map(loadSec))).then(() => {
      if (isCurrent()) render(c);
    }, (e) => {
      if (!isCurrent() || recoverStale(e)) return;
      reportError(e, { kind: 'unhandled', action: 'загрузить раздел' });
      ui.main.replaceChildren(failBlock(e, () => { mounted = null; render(current()); }, { cls: 'panel state', text: 'Раздел не открылся' }));
      mounted = null;
    });
    return;
  }
  // старый раздел «Операции» (SK-4b): адреса #ops?mode=… открывают «Склад» с нужной панелью справа
  // старый адрес #passports (ссылки из изделия, заказа, истории): «Архив паспортов» в «Документации», карточка — только просмотр и печать
  if (section === 'passports') { go('docs', { tab: 'archive', ...(params.open ? { of: 'passarchive', open: params.open } : {}) }, { replace: true }); return; }
  if (section === 'ops') { go('stock', { of: 'stockop', new: '1', op: { in: 'in', reserve: 'reserve', count: 'count' }[params.mode] || 'out' }, { replace: true }); return; }
  for (const [id, a] of Object.entries(navLinks)) a.classList.toggle('active', id === (section === 'movements' ? 'stock' : section === 'suppliercatalog' ? 'catalog' : section));
  if (SEC_OF[OWNER[section] || section]) document.body.dataset.sec = SEC_OF[OWNER[section] || section]; else delete document.body.dataset.sec;
  ui.gsb.set(section === 'search' ? params.q || '' : '', section !== 'search');
  // «Склад (телефон)» — чистый мобильный экран без шапки/меню сайта (DESIGN-MOBILE §1)
  shellEl?.classList.toggle('k-kiosk', section === 'stock-mobile' || session.onlyStockMobile);

  const key = screenKey(section, params);
  if (!mounted || mounted.key !== key) { const own = OWNER[section] || section; const group = GROUP_OF[own] || ''; const first = group === 'Производство' && !allowed('offers') ? ['customercontracts', 'salesorders', 'design', 'work'].find(id => allowed(id)) : GROUP_FIRST[group]; setCrumbs({ group, groupHref: first && first !== own && allowed(first) ? '#' + first : '', title: titleOf(own) || '', href: '#' + own }); }
  const sec = SECTIONS[section];
  if (!mounted || mounted.key !== key) {
    unmountList();
    let list = null;
    const stockAccess = section === 'stock' ? stockScreenAccess(session, params.view) : null;
    // ОШ2: раздел упал при отрисовке — в сборщик и «Не открылось · Повторить» на его месте, а не пустой экран
    try {
    if (isWood) list = FN.mountWoodGrid();
    else if (stockAccess?.view === 'pipe') list = FN.mountPipeGrid({ readOnly: stockAccess.readOnly });
    else if (stockAccess?.view === 'sheet') list = FN.mountSheetGrid({ readOnly: stockAccess.readOnly });
    else if (section === 'docs') list = FN.mountDocs(params, { onChanged: () => refreshCounts() });
    else if (section === 'requests') list = FN.mountRequests(params, (p) => FN.mountList(sec, p, {
      onOpen: (row) => openRecord(section, row.id),
      onCreate: () => go(section, { ...current().params, new: '1', open: undefined }, { replace: true }),
      quick: sec.quick ? sec.quick(() => { mounted?.list?.reload?.(); refreshCounts(); }) : null,
      onChanged: () => { /* счётчики и список обновит dc:changed после записи */ },
    }), (p) => FN.mountInvoicesTab(p));
    else if (sec?.mount) {
      const el = h('div', { class: 'panel' });
      const handle = sec.mount(el, { params, setTitle: (t) => { if (ui.heading) ui.heading.textContent = t; } });
      list = { ...(handle || {}), el }; // mount может вернуть { update(params), destroy() }
    } else if (sec?.list) { // «Сопоставление»: sec — только правая панель, экран — mountMatchingQueue ниже
      list = FN.mountList(sec, params, {
        onOpen: (row) => openRecord(section, row.id),
        onCreate: () => go(section, { ...current().params, new: '1', open: undefined }, { replace: true }),
        quick: sec.quick ? sec.quick(() => { mounted?.list?.reload?.(); refreshCounts(); }) : null,
        onChanged: () => { /* счётчики и список обновит dc:changed после записи */ },
      });
    } else if (section === 'home') list = mountHome({ open: (of, id) => go('home', { ...current().params, of, open: id }, { replace: true }), refreshCounts });
    else if (section === 'desk') list = FN.mountDesk();
    else if (section === 'money') list = FN.mountMoney(params);
    else if (section === 'payroll' && FEATURES.payroll && session.canMoney && session.canPayroll) list = FN.mountPayroll();
    else if (section === 'staff') list = FN.mountStaff(params);
    else if (section === 'trash') list = FN.mountTrash();
    else if (section === 'dicts') list = FN.mountDicts(params);
    else if (section === 'fill') list = FN.mountFill(params);
    else if (section === 'search') list = FN.mountSearch(params);
    else if (section === 'matching') { go('salesorders', {}, { replace: true }); return; } // C017: очередь — в шапке «Заказов»
    else { go(defaultSection(), {}, { replace: true }); return; }
    } catch (e) {
      reportError(e, { kind: 'unhandled', action: 'открыть раздел' });
      ui.main.replaceChildren(failBlock(e, () => { mounted = null; render(current()); }, { cls: 'panel state', text: 'Раздел не открылся' }));
      mounted = null;
      return;
    }
    ui.main.replaceChildren(list.el);
    mounted = { key, section, list };
    document.title = screenTitle('#' + section) + ' · Рабочее место';
    window.scrollTo(0, 0);
  } else {
    mounted.list.update?.(params);
  }
  syncCard(section, params);
  const templateFor = params.templateFor || params.bookFor;
  if (section === 'products' && templateFor) {
    import('./sections/passports/book-entry.js').then((m) => m.openProductBookLink(templateFor)).catch((e) => console.error('Открытие книжки', e));
  }
}

/** Открыть запись: в адрес (для «Назад» и ссылки) шагом «карточка»; соседняя запись в открытой карточке — без нового шага. */
function openRecord(section, id) {
  // параметры прежней панели (of=orders и т. п.) не переносим: иначе № заказа уходит в панель позиции — «Некорректный id дохода» (15.11)
  const { params } = current();
  const screen = Object.fromEntries(Object.entries(params).filter(([k]) => !CARD_PARAMS.includes(k)
    || (k === 'orderId' && keepsWorkOrderFilter(section, params))));
  const cardSection = SECTIONS[section]?.list?.registry?.cardSection;
  if (cardSection) screen.of = cardSection;
  go(section, { ...screen, open: id }, { replace: !!current().params.open, kind: 'card' });
}

/** Название экрана по адресу — для подсказок ‹ › и заголовка вкладки. */
const titleOf = (n) => (n === 'stock' ? stockNavLabel() : null) || SECTIONS[n]?.title || NAMES[n] || NAV.find(([id]) => id === n)?.[1];
const NAMES = { chat: 'Чат', home: 'Сегодня', docs: 'Документация', payroll: 'ФОТ', dicts: 'Справочники', staff: 'Сотрудники', fill: 'Требуют заполнения', money: 'Деньги', trash: 'Корзина', search: 'Поиск' };
function screenTitle(url) {
  const [sec, qs = ''] = String(url || '').replace(/^#\/?/, '').split('?');
  const name = titleOf(sec) || 'Сегодня';
  return /(^|&)(open|new)=/.test(qs) ? `${name} (карточка)` : name;
}

/**
 * Защита ввода (НВ.4): «Назад» / «Вперёд» / ссылка при открытом окне — сначала закрывается окно (как жест «назад» на Android);
 * при несохранённой форме в карточке — одно подтверждение «Выйти без сохранения?». Нет — остаёмся, ввод цел.
 */
let approvedRoute = '';
const routeKey = (route) => JSON.stringify(route);
async function guardRoute(next) {
  const dlg = document.querySelector('.modal-back');
  if (dlg) {
    if (!dlg.classList.contains('bk-back') || document.querySelector('.modal-back:not(.bk-back)')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    return false;
  }
  if (mounted?.section !== next.section && mounted?.list?.canLeave && !(await mounted.list.canLeave())) return false;
  if (card?.handle?.isDirty?.()) {
    const ofName = next.params.of || (next.section === 'home' ? undefined : next.section);
    const want = next.params.new ? 'new' : next.params.open ? 'open:' + next.params.open : null;
    const stays = want && cardKey(ofName, want, next.params) === card.key;
    if (!stays) return card.handle.canLeave ? card.handle.canLeave() : confirmDlg('Выйти без сохранения?', 'Изменения в форме не сохранены.', { okText: 'Выйти' });
  }
  return true;
}
setGuard(async (next) => { const ok = await guardRoute(next); if (ok) approvedRoute = routeKey(next); return ok; });

/** Возвращаем фокус после перерисовки адреса на прежнем экране. */
function restoreCardFocus({ screen, opener, offerId }) {
  const route = location.hash, generation = routeSeq;
  requestAnimationFrame(() => {
    if (card || mounted !== screen || routeSeq !== generation || location.hash !== route || document.activeElement !== document.body
        || document.querySelector('.modal-back, aside.drawer[role="dialog"]:not([hidden])')) return;
    if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true });
    if (opener && !opener.isConnected) screen?.list?.focusAfterRemoval?.(opener);
    // Если таблица перерисована, ищем кнопку по ID КП, а не по номеру строки.
    if (offerId && document.activeElement === document.body) screen.list.registryButton?.(offerId)?.focus({ preventScroll: true });
    if (document.activeElement === document.body) {
      ui.main.tabIndex = -1;
      ui.main.focus({ preventScroll: true });
    }
  });
}

/** Карточка: open=<id> или new=1; of=<раздел записи>, если запись другого раздела (на «Сегодня», заявка из склада). */
const cardKey = (ofName, want, params) => ofName + want + (ofName === 'stock' && params.new?.startsWith('copy:') ? '@' + params.new : '') + (params.fill ? '~' + params.fill : '') + (['stockop', 'resedit', 'specimport', 'compsug'].includes(ofName) ? '@' + (params.op || '') + (params.materialId || '') + (params.rid || '') + (params.orderId || '') + (params.lid || '') : '')
  + (ofName === 'stockop' && params.arrival != null ? '@arrival:' + params.arrival : '')
  + (ofName === 'stockop' && params.workerZone ? '@' + params.workerZone + ':' + (params.workerKind || '') : '')
  + (ofName === 'invoicecard' && params.draftLines === '1' ? '@draftLines' : '');
function syncCard(section, params) {
  const ofName = params.of || (section === 'home' ? undefined : section);
  const sec = SECTIONS[ofName];
  const invTab = section === 'requests' && params.tab === 'invoices' && !params.of; // open= там — id счёта, не карточка заявки
  const want = sec && !invTab && (params.new ? 'new' : params.open ? 'open:' + params.open : null);
  const previousFocus = card?.returnFocus ?? closedCardFocus;
  closedCardFocus = null;
  if (!want) {
    closeCard();
    trail = [];
    if (previousFocus?.screen === mounted) restoreCardFocus(previousFocus);
    return;
  }
  const key = cardKey(ofName, want, params);
  if (card?.key === key) { card.hash = location.hash; return; }
  // Та же панель, другая запись (стрелки, клик по соседней строке) — меняем содержимое, без закрытия
  if (card && card.of === ofName && (ofName !== 'invoicecard' || card.key.endsWith('@draftLines') === (params.draftLines === '1')) && !params.fill && want.startsWith('open:') && card.key.includes('open:') && !card.key.includes('~') && !card.handle.editing) {
    card.key = key;
    card.handle.load(params.open);
    return;
  }
  const opener = document.activeElement;
  const returnFocus = previousFocus?.screen === mounted ? previousFocus
    : { screen: mounted, opener: mounted?.list.el.contains(opener) ? opener : null,
      offerId: section === 'offers' && ofName === section ? params.open : null };
  trailStep(key);
  closeCard();
  const clear = Object.fromEntries(CARD_PARAMS.map((k) => [k, undefined]));
  if (keepsWorkOrderFilter(section, params)) delete clear.orderId;
  const ctx = {
    close: ({ removed = false } = {}) => {
      closedCardFocus = removed ? { ...returnFocus, opener: null, offerId: null } : returnFocus;
      card = null;
      closeStep(clear); // открыта шагом — «назад», иначе убрать open= без нового шага (НВ.2)
    },
    viewed: recentRecorder(ofName),
    changed: () => onDataChanged(), // тот же debounce, что у dc:changed: запись + это событие = одно обновление
    opened: (id) => { card.key = ofName + 'open:' + id; patch({ ...clear, of: ofName !== section ? ofName : undefined, open: id }); },
  };
  if (params.new) {
    if (!canEditSection(sec) || !sec.form) { patch({ new: undefined }); return; }
    // initial() может быть async (паспорта: поставщик по умолчанию с сервера) — карточка дождётся
    const initial = Promise.resolve(sec.form.initial ? sec.form.initial() : {}).then((b) => {
      const x = { ...b };
      for (const k of ['title', 'unit', 'categoryName', 'orderNo', 'productionNo', 'customer', 'companyName', 'orderId', 'article', 'supplierName', 'priceHint', 'productUrl', 'salesOrderRef', 'qty', 'supplierId', 'materialId']) if (params[k]) x[k] = params[k];
      if (section === 'stock' && ofName === 'stock' && params.fromCatalog) delete x.article;
      return x;
    });
    card = { key, of: ofName, returnFocus, handle: FN.openCard(sec, { mode: 'create', initial }, ctx) };
  } else {
    // выбрано «в отдельном окне» для раздела — карточка уходит туда, основное окно не перекрывается (2026-11-10)
    if (sec.popout !== false && sec.id && !params.fill && popoutWanted(sec.id) && popout(sec.id, { remember: false })) { ctx.close(); return; }
    card = { key, of: ofName, returnFocus, handle: FN.openCard(sec, { id: params.open, fill: params.fill }, ctx) };
  }
  card.hash = location.hash;
  card.el = [...document.querySelectorAll('aside.drawer')].at(-1); // своя панель карточки, не вложенная
  drawTrail();
}

/**
 * След панелей (C120, проба 2026-11-15): из заказа открыли позицию — заказ не теряется.
 * Храним только адрес и заголовок прежних панелей (до 5), не живые панели: при возврате панель грузится заново.
 * Возврат — корешки-строки над шапкой панели (решение владельца 15.11: сверху, первая — откуда начали).
 */
let trail = [];
function trailStep(key) {
  const at = trail.findIndex((t) => t.key === key);
  if (at >= 0) { trail = trail.slice(0, at); return; } // вернулись к одной из прежних — верхние убираем
  if (!card) return;
  const title = card.el?.querySelector('.drawer-head h2')?.textContent.trim() || 'Назад';
  // тот же объект, открытый по другому адресу (список — № 11-26, контрагент — внутренний id): тот же раздел и заголовок
  const same = trail.findIndex((t) => t.key === card.key || (t.of === card.of && t.title === title));
  if (same >= 0) trail = trail.slice(0, same);
  trail = [...trail, { key: card.key, of: card.of, hash: card.hash, title }].slice(-5);
}
function drawTrail() {
  const d = card?.el;
  if (!d?.isConnected) return;
  d.querySelector('.drawer-stack')?.remove();
  // заголовок грузится позже: пришли к уже открытому объекту другим путём — верхние корешки убираем (дубли, 15.11)
  const h2 = d.querySelector('.drawer-head h2');
  const cur = h2?.textContent.trim();
  const same = cur ? trail.findIndex((t) => t.of === card.of && t.title === cur) : -1;
  if (same >= 0) trail = trail.slice(0, same);
  if (h2 && !h2.dataset.trailWatch) { h2.dataset.trailWatch = '1'; new MutationObserver(() => { if (d.isConnected && card?.el === d) drawTrail(); }).observe(h2, { childList: true, characterData: true, subtree: true }); }
  d.querySelector('.drawer-up')?.classList.toggle('trail-on', trail.length > 0); // свой «← Заказ …» раздела не дублирует след
  if (!trail.length) return;
  // корешки сверху: первая панель, с которой начали, — верхняя строка; клик — вернуться туда
  d.querySelector('.drawer-head')?.before(mark(h('nav', { class: 'drawer-stack', 'aria-label': 'Откуда пришли' },
    ...trail.map((t) => h('button', { type: 'button', class: 'drawer-spine', title: 'Вернуться: ' + t.title, 'aria-label': 'Вернуться: ' + t.title, onclick: () => { location.hash = t.hash; } }, h('span', { 'aria-hidden': 'true' }, '‹'), h('b', null, t.title)))), 'trail'));
}

async function showApp() {
  startPrefs(session.realUser); // ШП: ширины панелей этого пользователя из браузера — до первой отрисовки
  stockTheme();
  startLiveSync({ busy: isBusy, onChange: onVersions });
  ui = shell();
  mounted = null; card = null;
  render(current());
  // Свежие данные о пользователе (роль могла измениться)
  // SK-8b: изменились разделы роли — перестроить меню и проверить текущий экран
  refreshMe();
}

/** Свежие данные о себе: разделы роли — перестроить меню, аватар и имя — перерисовать шапку (иначе после смены на другом ПК нужен второй F5). */
function refreshMe() {
  return api('/auth/me').then(async (me) => {
    if (!(me?.id || me?.username)) return;
    const access = () => JSON.stringify([session.realUser?.id, session.realUser?.organizationId, session.role, session.user?.role, session.user?.isOwner,
      session.user?.sections, session.user?.stockViews, session.user?.requestCartCreate, session.canMoney, stockView(session.user), session.user?.roleLabel]);
    const was = access();
    const previous = session.realUser;
    const face = (u) => `${u?.avatar ?? ''}|${u?.displayName ?? ''}`;
    const wasFace = face(session.realUser);
    session.user = { ...session.realUser, ...me };
    serverPrefs(me.uiPrefs); // ШП: с сервера перекрывают локальные (с другого ПК)
    let rebuilt = false;
    if (getViewAs() && !session.canViewAs) rebuilt = setViewAs(null) !== false && !getViewAs();
    else if (getViewAs() && session.canViewAs) {
      try { rebuilt = await syncViewAsRoles(api); } catch { /* снимок прежний, меню по нему */ }
      if (!rebuilt && (previous?.id !== session.realUser?.id || previous?.organizationId !== session.realUser?.organizationId)) {
        resetRequestScope(); rebuildShell(); rebuilt = true;
      }
    } else if (access() !== was) { resetRequestScope(); rebuildShell(); rebuilt = true; }
    if (!rebuilt && face(session.realUser) !== wasFace) window.dispatchEvent(new CustomEvent('dc:profile'));
  }).catch(() => {});
}
// Программный go/patch также обязан пройти guard до closeCard() (native hash уже проверен router).
let acceptedRoute = current();
let routeSeq = 0;
onChange(async (c) => {
  if (!ui || !session.refresh) return;
  const my = ++routeSeq;
  const approved = approvedRoute === routeKey(c); approvedRoute = '';
  if (!approved && !(await guardRoute(c))) {
    if (my !== routeSeq) return;
    approvedRoute = routeKey(acceptedRoute);
    go(acceptedRoute.section, acceptedRoute.params, { replace: true });
    return;
  }
  if (my !== routeSeq) return;
  acceptedRoute = c;
  render(c);
});
// «Отменить» во всплывающем сообщении и другие изменения вне списка — обновить текущий экран и счётчики меню
// Единый механизм «данные изменились»: core/api.js шлёт dc:changed после каждой успешной записи (POST/PATCH/PUT/DELETE),
// старое data-changed — то же самое вручную. Debounce 300 мс склеивает пачку записей в одно обновление:
// список, плитки/«Уточнить» слева (list.reload), счётчики меню, «Сегодня» и кэш справочников.
let changedTimer = 0;
let countsTimer = 0;
let lastRow = null;       // запись из ответа последней одиночной записи (PATCH) — для точечного обновления доски
let rowsMixed = false;    // за окно склейки было больше одной записи — обновляем всё
const countsOf = new Set();
const LOOKUP_PATH = /^\/(partners|dicts|materials|supply\/catalog|supply\/lookups)(\/|$|\?)/;
const COUNT_SECTION = [[/^\/supply\/(requests|invoices|imports)/, 'requests'], [/^\/stock/, 'stock'], [/^\/incomes/, 'money'], [/^\/(salesorders|production-orders)/, 'salesorders'], [/^\/design-tasks/, 'design'], [/^\/work-tasks/, 'work']];
function onDataChanged(e) {
  const d = e?.detail;
  const path = d?.path || '';
  const workerRequest = d?.method === 'POST' && /^\/stock\/items\/[^/]+\/request$/.test(path);
  if (!path || LOOKUP_PATH.test(path)) lookups.reset(); // справочники сбрасываем только при записи в них
  // счётчики меню — только затронутых разделов и не чаще раза в 2 с
  const hit = workerRequest ? (d.result?.id && !d.result.queued && session.sees('requests') ? ['requests'] : [])
    : path ? COUNT_SECTION.filter(([re]) => re.test(path)).map(([, id]) => id) : [];
  if (!path) ['requests', 'stock', 'money', 'salesorders', 'design', 'work'].forEach((id) => countsOf.add(id)); else hit.forEach((id) => countsOf.add(id));
  if (countsOf.size && !countsTimer) countsTimer = setTimeout(() => { countsTimer = 0; const ids = new Set(countsOf); countsOf.clear(); refreshCounts(ids); }, 2000);
  if (workerRequest && mounted?.section === 'stock') return; // Адресные ожидания уже обновляет рабочая подстрока.
  const one = d?.method === 'PATCH' && d.result && d.result.id && !d.result.items ? d.result : null;
  if (changedTimer) rowsMixed = true;
  lastRow = one;
  clearTimeout(changedTimer);
  changedTimer = setTimeout(() => {
    changedTimer = 0;
    const row = !rowsMixed ? lastRow : null;
    rowsMixed = false; lastRow = null;
    mounted?.list?.reload?.(row);
  }, 300);
}
/** Человек вводит данные или тащит карточку — обновление подождёт (СМ.9). */
const isBusy = () => isDragging() || !!document.querySelector('.modal-back') || !!card?.handle?.isDirty?.() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
/** Какие разделы данных показывает экран. */
const SHOWS = { requests: ['requests', 'stock'], stock: ['stock'], movements: ['stock'], customercontracts: ['salesorders'], salesorders: ['salesorders', 'money'], orders: ['money'], money: ['money', 'requests'], design: ['design', 'salesorders'], work: ['work', 'salesorders'], products: ['products'], modules: ['products'], parts: ['stock'], docs: ['passports', 'products'], offers: ['products'] };
/** Изменились данные у других: экран — если он их показывает, числа в меню — всегда. */
function onVersions(keys) {
  quietLoadFor(); // чужая правка обновляет экран фоном, без полоски загрузки
  if (keys.has('stock')) resetHeldStock();
  if (keys.has('users')) { refreshMe(); keys.delete('users'); if (!keys.size) return; }
  const section = current().section, shows = SHOWS[section];
  const workerRequests = section === 'stock' && keys.has('requests') && mounted?.list?.el?.classList.contains('pg-worker');
  if (workerRequests || !shows || shows.some((k) => keys.has(k))) { onDataChanged(); return; }
  refreshCounts(new Set([...keys].filter((k) => k !== 'passports' && k !== 'products')));
}
document.addEventListener('dc:view-as', () => rebuildShell());
window.addEventListener('data-changed', onDataChanged);
document.addEventListener('dc:changed', onDataChanged);
window.addEventListener('online', () => events.onNet(true));
window.addEventListener('offline', () => events.onNet(false));

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* без офлайн-оболочки */ });
watchUpdates(); // новая выкладка — уведомление «Вышла новая версия · Обновить»
if (session.refresh) showApp(); else showLogin();
