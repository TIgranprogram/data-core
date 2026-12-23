import { availableQty, createIssueWriter } from './stock-issue-write.js';
import { api } from '../core/api.js';
import { zoneQuery } from '../core/zone.js';
import { h } from '../core/dom.js';
import { busyBtn } from '../ui/kit/busy.js';
import { parseNum, plural, qty } from '../core/format.js';
import { current, patch } from '../core/router.js';
import { catalogueStockQuery, heldStockQuery, loadStockPages, stockList } from '../core/stock-list.js';
import { button, enhanceSelect, iconButton, row, select } from '../ui/kit/index.js';
import { stockFacetQuery } from '../core/facets.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { errText } from '../ui/kit/errors.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { offerAfterIssue } from '../ui/composition-suggest.js';
import { lineCode, targetPicker } from '../ui/kit/target-picker.js';
import { receiveField } from './item-orders.js';
import { pipeInHelper } from './metal.js';
import { arrivalsBlock } from './ops.js';
import { weighButton } from './ops-weight.js';
import { buildFromReserve, buildUnreserve } from './stock-ops-res.js';
import { rememberPick, stockPick } from './stock-ops-pick.js';
import { reservationsPanel } from './reservations.js';
import { workerReceiveScope } from './stock-worker-scope.js';

/*
 * Действия склада в правой панели (SK-4b, SK-9): «Принять», «Выдать», «Забронировать», «Списать», «Пересчитать»; по одной позиции из её карточки — ещё
 * «Выдать из брони» и «Снять бронь» (stock-ops-res.js).
 * Одна панель на все пять: выбрать одну позицию или несколько — одной пачкой (POST /stock/batch), «Отменить» во всплывашке
 * отменяет пачку целиком. Склад целиком не грузится при открытии: варианты позиций — по первому нажатию в поле «Позиция»,
 * заказы и сотрудники — при открытии панели «Выдать» / «Забронировать». Панель открывается адресом ?of=stockop&new=1&op=<вид>&materialId=<id>.
 */
const OPS = {
  in: { title: 'Принять на склад', verb: 'Принять на склад', done: 'Принято', note: 'От кого / основание', hint: 'Приехала машина — выберите счёт в «Ждём поставку». Без заявки — найдите позицию ниже.' },
  out: { title: 'Выдать со склада', verb: 'Выдать', done: 'Выдано', note: 'Примечание', hint: 'Впишите количество и выберите, кому или под какую позицию выдано' },
  reserve: { title: 'Забронировать', verb: 'Забронировать', done: 'Забронировано', note: 'Для чего бронь (если без заказа)', hint: 'Сначала позиции склада и количество. Затем — под какой заказ (или впишите конструкцию, если заказа ещё нет). Остаток не меняется, «свободно» уменьшается.' },
  writeoff: { title: 'Списать', verb: 'Списать', done: 'Списано', note: 'Комментарий (необязательно)', hint: 'Брак, потеря, порча: выберите причину. Заказ и сотрудник не указываются.' },
  fromres: { title: 'Выдать из брони', verb: 'Выдать', done: 'Выдано' },
  unreserve: { title: 'Снять бронь', verb: 'Снять бронь', done: 'Снято' },
  count: { title: 'Пересчитать', verb: 'Сохранить пересчёт', done: 'Пересчёт сохранён', note: 'Примечание', hint: 'Впишите, сколько лежит всего (с забронированным). Пустое поле — не пересчитано.' },
};
export { openStockIssue } from './stock-issue.js'; // кнопка «Выдать материалы» на экране склада
export const STOCK_OPS = Object.keys(OPS);
export const opTitle = (op) => OPS[op]?.title || 'Действие со складом';
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

/** Открыть панель действия: op — in | out | reserve | writeoff | count, materialId — сразу с этой позицией. */
export function openStockOp(op, materialId, workerContext, arrival) {
  // из карточки / строки позиции — шагом: закрыли панель, вернулись к позиции
  patch({ of: 'stockop', new: '1', op: OPS[op] ? op : 'in', materialId: materialId || undefined, open: undefined,
    arrival, workerZone: workerContext?.zoneId, workerKind: workerContext?.kind }, { replace: !materialId });
}

async function build() {
  const P = current().params;
  const workerScope = workerReceiveScope(P);
  const op = OPS[P.op] ? P.op : 'in';
  if (workerScope && op !== 'in') throw new Error('Контекст рабочего склада предназначен для приёмки.');
  if (workerScope) await workerScope.validateZone();
  const cfg = OPS[op];
  if (op === 'fromres') return buildFromReserve(P.materialId);
  if (op === 'unreserve') return buildUnreserve(P.materialId);
  const writeIssue = createIssueWriter();
  const clientUid = uid(); // одна на панель: повторное «Принять» после сбоя связи не задвоит движение
  let lines = []; // [{ it, qty, note }]
  let touched = false;
  // черновик набранных строк переживает перезагрузку страницы (как было в «Операциях»)
  const KEY = 'dc-ops-' + op + (workerScope ? ':' + workerScope.kind + ':' + workerScope.zoneId : '');
  const readDraft = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || []; } catch { return []; } };
  const saveDraft = () => { try { localStorage.setItem(KEY, JSON.stringify(lines.map((l) => ({ id: l.it.id, qty: l.qty, ...(l.note ? { note: l.note } : {}) })))); } catch { /* приватный режим */ } };
  const clearDraft = () => { try { localStorage.removeItem(KEY); } catch { /* приватный режим */ } };
  // строка; для прихода позиции, которая уже заказана, — выбор заявки, которую закрыть (ЗП.4)
  const newLine = (it, q, nt) => {
    const line = { it, qty: q ?? (op === 'count' ? '' : '1'), note: nt || '' };
    // заявка одна — закрываем её и берём её количество, иначе приход 1 шт. оставил бы заявку открытой
    line.recv = op === 'in' ? receiveField(it, (req) => { if (q == null) { line.qty = String(req.qty); saveDraft(); render(); } }) : null;
    if (line.recv) line.recv.el.style.gridColumn = '1 / -1';
    return line;
  };
  // П-1 п. 6: «от кого» для прихода — прошлое примечание этой позиции серым в поле, ручное главнее (C032)
  const NOTE_KEY = (id) => 'dc-ops-note-' + id;
  const lastNote = (id) => { try { return localStorage.getItem(NOTE_KEY(id)) || ''; } catch { return ''; } };
  const noteAsBefore = () => {
    if (op !== 'in') return;
    const base = 'например: принёс поставщик';
    if (lines.length !== 1) { note.placeholder = base; return; }
    const past = lastNote(lines[0].it.id);
    note.placeholder = past ? `${past} — как в прошлый раз` : base;
  };
  let resCache = null; // брони — один запрос, только когда понадобились (пересчёт ниже брони)
  const ordersOf = async (materialId) => { resCache ??= api('/stock/reservations', { query: zoneQuery() }).then((r) => r.items || []).catch(() => []); return (await resCache).filter((g) => g.lines.some((l) => l.materialId === materialId)).map((g) => (g.salesOrder && !String(g.name).includes(g.salesOrder) ? `${g.name} (заказ ${g.salesOrder})` : g.name)); };
  let all = null; // склад целиком — грузит блок шагов по первому действию (stock-ops-pick.js)

  // ---------- Выбор позиции: шаги «Недавно → Категория → Позиция» + поиск по всему складу (C032, П-1) ----------
  // «Дальше: …» — внутри kit.funnel (pick.setNext), единый вид П-1
  const pickIn = h('input', { placeholder: 'Название или размер', 'aria-label': 'Найти позицию' }); // ищет по всему складу, шаги его не сужают
  const pick = stockPick({ op, input: pickIn, add: (it) => add(it), onCat: () => updNext(), workerScope });
  const pickLabel = h('span', null, 'Добавить позицию');
  const pickBox = h('div', { class: 'field wide' }, pickLabel, pick.el, h('div', { class: 'sop-pick-in' }, pickIn));
  /** П-1 п. 7: «Дальше: …» — что сделать сейчас, по состоянию пачки и шагов. */
  const updNext = () => {
    const t = !lines.length
      ? (pick.hasCats() && !pick.catChosen() ? 'выберите категорию' : 'выберите позицию — «Недавно» или поиском')
      : lines.some((l) => !(parseNum(l.qty) > 0)) ? 'укажите количество' : `нажмите «${cfg.verb}»`;
    pick.setNext(t);
  };

  // ---------- Строки ----------
  const linesBox = h('div', { class: 'ops-lines sop-lines' });
  const count = h('span', { class: 'muted small' });
  async function add(it) {
    if (workerScope && !await workerScope.accepts(it)) { toastError(new Error('Материал не относится к этому рабочему складу.')); return; }
    touched = true;
    const ex = lines.find((l) => l.it.id === it.id);
    if (ex) { if (op !== 'count') ex.qty = String((parseNum(ex.qty) || 0) + 1); } else lines.push(newLine(it));
    rememberPick(op, it); // «Недавно» — что этот пользователь брал в этой операции (C032, П-1 п. 5)
    pick.refreshRecent();
    saveDraft();
    render();
    requestAnimationFrame(() => linesBox.querySelector(`[data-id="${it.id}"] input`)?.select());
  }
  function render() {
    count.textContent = lines.length ? `Позиций: ${lines.length}` : '';
    pickLabel.textContent = lines.length ? 'Добавить ещё позицию' : 'Добавить позицию';
    updNext();
    noteAsBefore();
    if (!lines.length) { linesBox.replaceChildren(h('div', { class: 'ops-empty muted sop-empty' }, op === 'reserve' ? 'Позиций пока нет — выберите категорию и название выше.' : 'Позиций пока нет — выберите категорию и позицию ниже.')); return; }
    linesBox.replaceChildren(...lines.map((l) => {
      const it = l.it;
      const inp = h('input', { inputmode: 'decimal', value: l.qty, placeholder: op === 'count' ? 'факт' : '0', 'aria-label': 'Количество' });
      const diff = h('span', { class: 'k-diff num' });
      const warn = h('div', { class: 'k-note neg', role: 'note', hidden: true });
      const showDiff = () => {
        const n = parseNum(inp.value);
        if (op === 'count') {
          const d = n === undefined || Number.isNaN(n) ? null : Math.round((n - it.quantity) * 1000) / 1000;
          const below = d !== null && n < (it.reservedQty || 0);
          diff.textContent = d === null ? 'не пересчитано' : d === 0 ? `сходится: ${qty(it.quantity)}` : `было ${qty(it.quantity)} → станет ${qty(n)} (${d > 0 ? '+' : '−'}${qty(Math.abs(d))}), свободно станет ${qty(n - (it.reservedQty || 0))}`;
          diff.className = 'k-diff num wide ' + (d === null ? 'muted' : below ? 'neg' : d === 0 ? 'pos' : '');
          warn.hidden = !below;
          if (below) ordersOf(it.id).then((names) => { warn.textContent = `Меньше, чем в брони (${qty(it.reservedQty)}): ${names.length ? names.join('; ') : 'бронь есть'}. Сначала снимите или выдайте бронь — иначе при сохранении будет вопрос.`; });
        } else if (op === 'reserve') {
          const free = availableQty(it); const ok = !(n > free);
          diff.textContent = n ? (ok ? 'хватает' : `не хватает ${qty(n - free)} (свободно ${qty(free)})`) : '';
          diff.className = 'k-diff num ' + (ok ? 'pos' : 'neg');
        } else if (op === 'writeoff') {
          const free = it.free ?? it.quantity;
          diff.textContent = n > it.quantity ? `на складе только ${qty(it.quantity)}` : n > free ? `в брони ${qty(it.reservedQty)} — спишется и забронированное` : '';
          diff.className = 'k-diff num neg';
        } else if (op === 'out') {
          const free = availableQty(it);
          diff.textContent = n > free ? `свободно только ${qty(free)}` : '';
          diff.className = 'k-diff num neg';
        } else diff.textContent = '';
      };
      inp.addEventListener('input', () => { l.qty = inp.value; touched = true; saveDraft(); showDiff(); });
      inp.addEventListener('focus', () => inp.select());
      const step = (d) => { inp.value = String(Math.max(0, (parseNum(inp.value) || 0) + d)); inp.dispatchEvent(new Event('input')); };
      const ph = op === 'in' ? pipeInHelper(it, inp) : null; // труба: «10 хлыстов по 6 м» = 60 м
      if (ph) { ph.addEventListener('input', () => inp.dispatchEvent(new Event('input'))); }
      showDiff();
      const info = op === 'count' ? `по учёту ${qty(it.quantity)} ${it.unit || ''}` : `на складе ${qty(it.quantity)} ${it.unit || ''}${it.reservedQty ? `, в брони ${qty(it.reservedQty)}` : ''}`;
      return row({ data: it.id, title: it.name, meta: info,
        qty: [
          op !== 'count' ? iconButton({ icon: '−', label: 'Меньше', size: 'S', onClick: () => step(-1) }) : null,
          inp,
          op !== 'count' ? iconButton({ icon: '+', label: 'Больше', size: 'S', onClick: () => step(1) }) : null,
          h('span', { class: 'muted small' }, it.unit || ''),
          weighButton(it, op, (q, nt) => { l.note = nt; inp.value = String(q); inp.dispatchEvent(new Event('input')); })],
        diff,
        action: iconButton({ icon: '×', label: 'Убрать из списка', size: 'S', onClick: () => { lines = lines.filter((x) => x !== l); touched = true; saveDraft(); render(); } }),
        warn,
        below: [l.recv?.el, ph] });
    }));
  }

  // ---------- Общие поля ----------
  const note = h('input', { maxlength: 300, placeholder: op === 'in' ? 'например: принёс поставщик' : op === 'count' ? 'пересчёт' : op === 'reserve' ? 'например: Ставрополь трибуна' : '' });
  note.addEventListener('input', () => { touched = true; });
  const noteLabel = h('span', null, cfg.note);
  const noteBox = h('label', { class: 'field wide' }, noteLabel, note);
  // бронь: заказ выбирается только в targetPicker — withOrders на «Для чего» давал второй список заказов (дубль)
  const reasonSel = op === 'writeoff' ? select({ label: 'Причина списания', options: [['', '— выберите причину —']] }) : null;
  if (reasonSel) {
    api('/dicts/writeOffReasons').then((r) => { for (const x of r.items || []) reasonSel.append(h('option', { value: x.name }, x.name)); enhanceSelect(reasonSel); })
      .catch(() => { reasonSel.firstChild.textContent = '— список не загрузился, закройте и откройте панель —'; });
  }
  const doc = h('input', { maxlength: 200, placeholder: 'накладная, счёт' });
  const issueTo = op === 'out' ? targetPicker({ mode: 'out' }) : null; // заказы и позиции — при выборе, не при открытии панели
  // возврат со сборки (только «Принять»): переключатель → выбор позиции заказа, с которой вернули
  const retTp = op === 'in' ? targetPicker({ mode: 'return' }) : null;
  const retOn = op === 'in' ? h('input', { type: 'checkbox', id: 'sop-ret' }) : null;
  const retBox = retTp ? h('div', { class: 'tp-ret', hidden: true }, retTp.el) : null;
  if (retOn) retOn.addEventListener('change', () => { retBox.hidden = !retOn.checked; touched = true; });
  const syncReserveWhy = () => {
    if (op !== 'reserve' || !resTp) return;
    const hasOrder = !!resTp.orderId();
    noteBox.hidden = hasOrder; // заказ выбран — имя брони из заказа/позиции, поле «Для чего» не нужно
    if (hasOrder) note.value = '';
  };
  const resTp = op === 'reserve' ? targetPicker({ mode: 'reserve', onChange: () => { touched = true; syncReserveWhy(); } }) : null;
  syncReserveWhy();

  // из строки позиции — только она: блок счетов и старый черновик здесь не нужны, иначе позиция скрыта под ними
  const arrivals = op === 'in' && !P.materialId && !workerScope ? arrivalsBlock(() => { window.dispatchEvent(new CustomEvent('data-changed')); }, P.arrival) : null;
  arrivals?.load();
  const resPanel = op === 'reserve' ? reservationsPanel({ onChange: () => {} }) : null;
  resPanel?.load();

  // пересчёт: все позиции текущего фильтра списка (поиск, состояние, категория, признаки) — в строки разом
  const takeAllBtn = op === 'count' ? button({ label: 'Взять всё из списка в пересчёт', size: 'S', title: 'Берёт все позиции, которые сейчас видны в списке с учётом поиска и фильтров', onClick: async (e) => {
    const control = e.currentTarget;
    const free = busyBtn(control, 'Загружаю…');
    try {
      const { zoneId } = zoneQuery();
      const q = { sort: 'name', ...(P.held === '1' ? heldStockQuery(zoneId) : catalogueStockQuery(zoneId)) };
      if (P.q) q.search = P.q;
      if (P.ft) Object.assign(q, stockFacetQuery(P.ft));
      if (P.status) q.status = P.status;
      if (P.categoryId) q.categoryId = P.categoryId;
      if (P.availability) q.availability = P.availability;
      const found = await loadStockPages(q);
      if (!control.isConnected || zoneQuery().zoneId !== zoneId) return;
      const have = new Set(lines.map((l) => l.it.id));
      for (const it of found) if (!have.has(it.id)) {
        have.add(it.id);
        lines.push(newLine(it));
      }
      touched = true; saveDraft(); render();
      toast(`В пересчёте позиций: ${lines.length}`);
    } catch (err) { toastError(err, 'взять позиции в пересчёт'); } finally { free(); }
  } }) : null;

  const whyHead = op === 'reserve' ? h('div', { class: 'section-title' }, 'Под что бронируем') : null;
  // бронь: сначала выбор позиций склада, потом «под что»; у остальных — строки, затем добавить
  const pickGrid = h('div', { class: 'form-grid' }, pickBox);
  const whatBlock = op === 'reserve'
    ? [h('div', { class: 'sop-head' }, h('div', { class: 'section-title' }, 'Что бронируем'), count), pickGrid, linesBox]
    : [h('div', { class: 'sop-head' }, h('div', { class: 'section-title' }, 'Что ' + (op === 'in' ? 'принимаем' : op === 'out' ? 'выдаём' : op === 'count' ? 'пересчитываем' : 'списываем')), count), takeAllBtn, linesBox, pickGrid];

  // «Принять без счёта» — ручной ввод; скрыт когда есть список счетов
  const manualSection = h('div', { class: 'sop-manual', hidden: !!arrivals },
    ...whatBlock,
    whyHead,
    h('div', { class: 'form-grid sop-foot' },
      issueTo?.el,
      retOn ? h('div', { class: 'field wide' }, h('label', { class: 'check' }, retOn, h('span', null, 'Возврат под позицию (вернули со сборки)')), retBox) : null,
      resTp?.el,
      reasonSel ? h('label', { class: 'field wide' }, h('span', null, 'Причина списания *'), reasonSel) : null,
      noteBox,
      op === 'in' ? h('label', { class: 'field wide' }, h('span', null, 'Документ'), doc) : null));
  // кнопка разворота — только для «Принять» с блоком счетов
  const toggleManual = arrivals ? button({ label: '+ Принять без счёта', kind: 'ghost', size: 'S', onClick: (e) => { manualSection.hidden = !manualSection.hidden; e.currentTarget.textContent = manualSection.hidden ? '+ Принять без счёта' : '− Скрыть'; } }) : null;
  const el = h('div', { class: 'sop' },
    workerScope ? h('p', { class: 'hint', 'data-worker-receive': workerScope.kind }, 'Приёмка: ' + (workerScope.kind === 'pipe' ? 'только трубы' : 'только листовой металл') + ' выбранной складской зоны.') : null,
    workerScope ? null : h('p', { class: 'hint' }, cfg.hint),
    arrivals?.el,
    toggleManual,
    manualSection,
    resPanel?.el);

  // позиция из карточки / строки списка: сразу в списке
  if (P.materialId) api('/stock/items/' + P.materialId).then(async (it) => {
    if (workerScope && !await workerScope.accepts(it)) throw new Error('Материал не относится к этому рабочему складу.');
    if (it?.id) { lines = [newLine(it)]; render(); }
  }).catch((e) => toastError(e, 'открыть позицию'));
  render();
  const draft = P.materialId ? [] : readDraft();
  if (draft.length) (workerScope ? workerScope.items() : stockList()).then((all2) => { for (const d of draft) { const it = all2.find((x) => x.id === d.id); if (it && !lines.some((l) => l.it.id === it.id)) lines.push(newLine(it, d.qty, d.note)); } render(); }).catch(() => {});

  // пересчёт: expected — остаток, который видел человек (изменился на сервере — 409, не перетираем чужое)
  const ready = () => lines.map((l) => ({ materialId: l.it.id, qty: parseNum(l.qty), ...(l.note ? { note: l.note } : {}), ...(op === 'count' && Number.isFinite(l.it.quantity) ? { expected: l.it.quantity } : {}) }))
    .filter((l) => l.qty !== undefined && !Number.isNaN(l.qty) && (op === 'count' ? l.qty >= 0 : l.qty > 0));

  // В списке qty — текущая бронь. Сервер дополнительно учитывает бронь своего заказа.
  async function confirmForeign(ls) {
    const over = ls.filter((x) => { const it = lines.find((l) => l.it.id === x.materialId)?.it; return it && x.qty > availableQty(it); });
    if (!over.length) return true;
    let groups = [];
    try { groups = (await api('/stock/reservations', { query: zoneQuery() })).items || []; } catch { return true; } // список броней не открылся — сервер сам не даст выдать лишнее
    const mine = issueTo.orderId();
    const rows = [];
    for (const x of over) {
      const it = lines.find((l) => l.it.id === x.materialId).it;
      for (const g of groups) {
        for (const l of g.lines) {
          if (l.materialId !== x.materialId || (mine && (l.salesOrderId || g.salesOrderId) === mine)) continue;
          rows.push(`${it.name}: бронь «${g.name}»${g.salesOrder ? ' (заказ ' + g.salesOrder + ')' : ''} — ${qty(l.qty)} ${it.unit || ''}`);
        }
      }
    }
    if (!rows.length) return true;
    return confirmDlg('Проверить свободный остаток', 'Материал в чужой брони недоступен. При выдаче сервер учтёт бронь выбранного заказа.\n' + rows.join('\n'), { okText: 'Проверить и выдать' });
  }

  async function save() {
    if (workerScope) for (const line of lines) if (!await workerScope.accepts(line.it)) throw new Error('Материал не относится к этому рабочему складу. Обновите список.');
    if (op === 'in' && arrivals && manualSection.hidden) throw new Error('Счёт принимается кнопкой «Принять…» в его строке. Без счёта — откройте «+ Принять без счёта»');
    const ls = ready();
    if (!ls.length) throw new Error(op === 'count' ? 'Впишите, сколько лежит, хотя бы у одной позиции' : 'Добавьте позицию и впишите количество больше нуля');
    const text = note.value.trim();
    if (op === 'reserve') {
      const why = resTp.check(); if (why) throw new Error(why);
      if (!resTp.orderId() && !text) throw new Error('Выберите заказ выше — или впишите, для чего бронь (если заказа ещё нет)');
    }
    if (op === 'writeoff' && !reasonSel.value) throw new Error('Выберите причину списания');
    if (op === 'writeoff') {
      const over = ls.map((x) => ({ x, it: lines.find((l) => l.it.id === x.materialId)?.it })).find(({ x, it }) => it && x.qty > it.quantity);
      if (over) throw new Error(`«${over.it.name}»: нельзя списать больше, чем на складе (${qty(over.it.quantity)} ${over.it.unit || ''})`);
    }
    if (op === 'count') { // сильное изменение остатка — спросить один раз (ФИ.3)
      const big = ls.map((x) => ({ x, it: lines.find((l) => l.it.id === x.materialId)?.it })).filter(({ x, it }) => it && it.quantity > 0 && (x.qty === 0 || Math.abs(x.qty - it.quantity) / it.quantity > 0.5));
      if (big.length && !(await confirmDlg('Остаток изменится сильно', big.map(({ x, it }) => `${it.name}: ${qty(it.quantity)} → ${qty(x.qty)} ${it.unit || ''}`).join('\n') + '\n\nЧисла верны? Сохранить пересчёт?', { okText: 'Да, сохранить', danger: true }))) throw new Error('Пересчёт не сохранён: проверьте числа');
    }
    if (op === 'out') { const why = issueTo.check(); if (why) throw new Error(why); }
    const isReturn = op === 'in' && retOn.checked;
    if (isReturn) { const why = retTp.check(); if (why) throw new Error(why); }
    if (op === 'out' && !(await confirmForeign(ls))) throw new Error('Выдача не проведена: без подтверждения материал из чужой брони не выдаётся');
    const names = new Map(lines.map((l) => [l.it.id, l.it]));
    const changed = () => window.dispatchEvent(new CustomEvent('data-changed'));
    if (op === 'reserve') {
      const to = resTp.value(); const ln = resTp.line();
      // имя группы: сначала заказ/позиция; свободный текст — только без заказа (не перебивает выбранную позицию)
      const groupName = resTp.orderId()
        ? (ln ? `${lineCode(ln)} ${ln.title}`.trim() : resTp.orderLabel())
        : text;
      const r = await writeIssue('reserve', { groupName, lines: ls, ...to });
      toast(`Забронировано под «${groupName}»: ${r.lines.length} ${plural(r.lines.length, 'позиция', 'позиции', 'позиций')}`, { undo: async () => { await api(`/stock/reservations/group/${r.batchId}/release`, { method: 'POST' }); changed(); toast('Бронь снята'); } });
      clearDraft(); changed();
      if (r.short?.length) {
        const sh = r.short.map((s) => ({ ...s, it: names.get(s.materialId) }));
        const list = sh.map((s) => `${s.it?.name || 'позиция'}: не хватает ${qty(s.need - s.reserved)} ${s.it?.unit || ''}`).join('\n');
        if (await confirmDlg('Не хватило на складе', `${list}\n\nЗаказать недостающее — создать заявки?`, { okText: 'Заказать недостающее' })) {
          for (const s of sh) await api('/supply/requests', { method: 'POST', body: { title: s.it?.name, qty: s.need - s.reserved, unit: s.it?.unit || 'шт', categoryName: s.it?.categoryName || '', statusLabel: 'Заказать', notes: `Не хватило для брони «${groupName}»`, clientUid: `short-${r.batchId}-${s.materialId}` } });
          toast(`Заявки на недостающее: ${sh.length}`); changed();
        }
      }
      return r;
    }
    // приход по заявке: позиции с выбранной заявкой принимаются через заявку (она закрывается), остальное — пачкой
    let rest = ls;
    if (op === 'in' && !isReturn) { // возврат со сборки не закрывает заявки на поставку
      const withReq = lines.filter((l) => l.recv?.value() && ls.some((x) => x.materialId === l.it.id));
      for (const l of withReq) {
        const req = l.recv.value(); const n = ls.find((x) => x.materialId === l.it.id).qty;
        await api(`/supply/requests/${req.id}/receive`, { method: 'POST', body: { qty: n, partial: n < req.qty } });
        lines = lines.filter((x) => x !== l); // уже принято — повтор после сбоя не задвоит
      }
      if (withReq.length) { saveDraft(); render(); changed(); toast(`Принято по заявкам: ${withReq.length}`); }
      rest = ls.filter((x) => !withReq.some((l) => l.it.id === x.materialId));
      if (!rest.length) { clearDraft(); return { lines: withReq.length }; }
    }
    const body = { type: op === 'writeoff' ? 'out' : op, lines: rest, note: text || undefined, ...(op !== 'out' ? { clientUid } : {}) };
    if (op === 'in' && text) for (const l of lines) { try { localStorage.setItem(NOTE_KEY(l.it.id), text); } catch { /* приватный режим */ } } // «от кого» в следующий раз — подсказкой (C032)
    if (op === 'writeoff') { body.writeOff = true; body.reason = reasonSel.value; }
    if (op === 'in') body.documentRef = doc.value.trim() || undefined;
    if (isReturn) Object.assign(body, retTp.value(), { isReturn: true });
    if (op === 'out') Object.assign(body, issueTo.value());
    // пересчёт ниже брони — сервер просит подтверждения (409), «Да» — повтор с force
    const r = op === 'out' ? await writeIssue(op, body) : await api('/stock/batch', { method: 'POST', body }).catch(async (e) => {
      if (!(op === 'count' && e.status === 409 && /брон/i.test(e.message) && (await confirmDlg('Меньше, чем в брони', errText(e), { okText: 'Да, сохранить', danger: true })))) throw e;
      return api('/stock/batch', { method: 'POST', body: { ...body, force: true } });
    });
    clearDraft();
    if (op === 'out' && body.salesOrderLineId) offerAfterIssue(body.salesOrderLineId); // изделие у позиции — предложить пополнить состав (SK-7b)
    const extra = op === 'count' ? ` · изменилось ${r.moved}` : '';
    const total = r.lines ?? rest.length;
    toast(`${cfg.done}: ${total} ${plural(total, 'позиция', 'позиции', 'позиций')}${extra}`, {
      undo: async () => { await api(`/stock/batch/${r.batchId}/cancel`, { method: 'POST' }); changed(); toast('Операция отменена'); },
    });
    return r;
  }

  return {
    el,
    dirty: () => touched || !!issueTo?.dirty() || !!retTp?.dirty() || !!resTp?.dirty(),
    focus: () => pickIn.focus(),
    read: () => ({ values: { save } }),
  };
}

export const stockOp = {
  id: 'stockop', title: 'Склад',
  get newTitle() { return opTitle(current().params.op); },
  card: { heading: () => 'Склад' },
  get: async () => ({}),
  form: { build, toBody: (v) => v, create: (v) => v.save(), get saveLabel() { return OPS[current().params.op]?.verb || 'Провести'; }, closeAfterCreate: true },
};
