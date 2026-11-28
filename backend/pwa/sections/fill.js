import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { failBlock } from '../ui/kit/busy.js';
import { qty, parseNum } from '../core/format.js';
import { go, patch } from '../core/router.js';
import { opThumb } from '../ui/op-row.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { empty, button } from '../ui/kit/basics.js';
import { requestInvoiceOperation } from './invoice-workspace-state.js';
import { withReason } from './admin-override.js';

/**
 * «Требуют заполнения» по категориям (TASKS ТЗ.3–ТЗ.4). Данные — `/api/fill-audit`: группа = что не заполнено,
 * зачем это нужно и какое поле. Клик по строке — карточка справа сразу в правке с подсвеченным полем
 * (of=<раздел>&open=<id>&fill=<поле>, см. ui/card.js markFill). Заполнили и сохранили — строка уходит из списка.
 * #fill показывает все группы, ?g=<ключ> раскрывает одну, ?only=<ключ> открывает отдельную очередь.
 */
function openRow(g, x) {
  if (x.invoiceId) {
    if (g.key === 'invoicePaymentDate') requestInvoiceOperation(x.invoiceId, 'payment');
    patch({ of: 'invoicecard', open: x.invoiceId, fill: undefined, new: undefined });
    return;
  }
  patch({ of: g.section, open: x.id, fill: g.field, new: undefined });
}
async function loadFill(limit, only) {
  if (only) return api('/fill-audit', { query: { limit, only } });
  const [audit, finance, contracts, offers] = await Promise.all([api('/fill-audit', { query: { limit } }), session.canMoney ? api('/finance/needs-fill') : null, session.sees('salesorders') ? api('/salesorders', { query: { needsReview: '1', limit: Math.min(limit, 100) } }) : null, session.sees('offers') ? api('/offers', { query: { needsReview: '1', limit: Math.min(limit, 100) } }) : null]);
  const pending = finance?.needsPaymentDate;
  if (pending?.total) { audit.groups.push({ key: 'invoicePaymentDate', area: 'Деньги', title: 'Заполнить даты подтверждённых оплат', why: 'Оплата подтверждена; до уточнения даты она не попадает в отчёты и не считается долгом', count: pending.total, section: 'invoicecard', items: pending.items.slice(0, limit) }); audit.total += pending.total; }
  for (const [key, data, title, target] of [['contractLegalReview', contracts, 'Уточнить сведения договоров', 'salesorder'], ['offerLegalReview', offers, 'Уточнить сведения КП', 'offers']]) {
    if (!data?.total) continue;
    audit.groups.push({ key, area: 'Договоры и КП', title, why: 'Неизвестные сведения сохранены пустыми. Откройте документ и заполните пометки менеджеру.', count: data.total, section: target, items: (data.items || []).map((x) => ({ id: x.id, title: [x.orderNo || x.number, x.customer].filter(Boolean).join(' · '), sub: `Открытых уточнений: ${x.legalSummary?.openIssueCount ?? 'нужно проверить'}` })) });
    audit.total += data.total;
  }
  return audit;
}

/**
 * Быстрый ввод прямо в строке (группы с `quick`): у заявки без связи со счётом — №, дата, сумма; у позиции заказа — цена → PATCH `quickPath`.
 * Сохранили — строка уходит, число группы уменьшается; полная карточка — кнопка «Открыть».
 */
const QUICK = { invoiceNo: ['№ счёта', 'text'], invoiceDate: ['Дата счёта', 'date'], priceHint: ['Сумма, ₽', 'text'], unitPrice: ['Цена за ед., ₽', 'text'] };
const NUMERIC = new Set(['priceHint', 'unitPrice']);
function quickRow(g, x, done) {
  const v = x.values || {};
  const inputs = Object.fromEntries(g.quick.map((k) => [k, h('input', { type: QUICK[k][1], value: v[k] ?? '', placeholder: QUICK[k][0], 'aria-label': QUICK[k][0], ...(NUMERIC.has(k) ? { inputmode: 'decimal' } : {}), onkeydown: (e) => { if (e.key === 'Enter') save(); } })]));
  const btn = button({ label: 'Сохранить', kind: 'primary', size: 'S', onClick: () => save() });
  async function save() {
    const body = {};
    Object.values(inputs).forEach((i) => i.classList.remove('err'));
    for (const k of g.quick) {
      const raw = inputs[k].value.trim();
      if (raw === String(v[k] ?? '')) continue;
      if (NUMERIC.has(k)) { const n = parseNum(raw); if (raw && !(n > 0)) { toast('Сумма и цена — число больше нуля', { error: true }); inputs[k].classList.add('err'); inputs[k].focus(); return; } body[k] = raw ? n : null; } else body[k] = raw || null;
    }
    if (!Object.keys(body).length) { toast(g.quick.includes('unitPrice') ? 'Впишите цену' : 'Впишите № счёта, дату или сумму'); inputs[g.quick[0]].focus(); return; }
    btn.disabled = true;
    // администратор правит закрытую строку счёта — сервер просит причину (REASON_REQUIRED): спросить окном и повторить (ИИ-тестировщик 2026-11-10)
    try {
      const r = await withReason((reason) => api(`${g.quickPath || '/supply/requests'}/${x.id}`, { method: 'PATCH', body: reason ? { ...body, reason } : body }), 'Изменить заявку по счёту');
      if (r === null) { btn.disabled = false; return; }
      toast('Сохранено'); done();
    }
    catch (e) { toastError(e, 'сохранить'); btn.disabled = false; }
  }
  return h('li', { class: 'q-row fill-qrow' + (x.thumb ? ' has-pic' : '') },
    opThumb(x.thumb),
    h('div', { class: 'q-main' }, h('div', { class: 'q-title' }, x.title), x.sub ? h('div', { class: 'q-sub' }, x.sub) : null,
      // по счёту была приёмка: менеджеру — причина вместо полей, администратору — поля и причина правки (withReason)
      x.lock ? h('div', { class: 'muted' }, x.lock) : null,
      x.lock && !session.isAdmin ? null : h('div', { class: 'fill-quick' }, ...g.quick.map((k) => inputs[k]), btn)),
    h('div', { class: 'q-side' }, button({ label: 'Открыть', kind: 'ghost', size: 'S', onClick: () => openRow(g, x) })));
}

function fillRow(g, x, onSaved) {
  if (!x.invoiceId && g.quick?.length) return quickRow(g, x, () => onSaved(g, x));
  const linkedInvoice = x.invoiceId && g.key !== 'invoicePaymentDate';
  const open = () => openRow(g, x);
  const activation = linkedInvoice ? {} : { tabindex: '0', onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } };
  return h('li', { class: 'q-row' + (x.thumb ? ' has-pic' : ''), ...activation },
    opThumb(x.thumb),
    h('div', { class: 'q-main' }, h('div', { class: 'q-title' }, x.title), x.sub ? h('div', { class: 'q-sub' }, x.sub) : null,
      x.lock ? h('div', { class: 'muted' }, x.lock) : null),
    h('div', { class: 'q-side' }, linkedInvoice
      ? button({ label: 'Открыть счёт', kind: 'ghost', size: 'S', onClick: open })
      : h('span', { class: 'btn btn-sm' }, 'Заполнить')));
}

function groupBlock(g, open, onToggle, onSaved) {
  const head = h('button', { type: 'button', class: 'fill-head', 'aria-expanded': String(open), onclick: onToggle },
    h('span', { class: 'fill-chev', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
    h('span', { class: 'fill-t' }, h('b', null, g.title), h('span', { class: 'muted' }, g.why)),
    h('span', { class: 'q-n' }, qty(g.count)));
  const body = open ? h('ul', { class: 'q-list' }, ...g.items.map((x) => fillRow(g, x, onSaved)),
  g.count > g.items.length ? h('li', { class: 'q-empty' }, `Показаны первые ${g.items.length} из ${qty(g.count)}. Заполните эти — список обновится.`) : null) : null;
  return h('section', { class: 'panel fill-group' + (open ? ' open' : '') }, head, body);
}

export function mountFill(params) {
  let data = null;
  let only = params.only || '';
  let openKey = only || params.g || '';
  let loadId = 0;
  const allGroups = h('a', { class: 'btn', href: '#fill', hidden: !only }, 'Все группы');
  const loading = () => h('div', { class: 'panel state' }, 'Проверяю, что не заполнено…');
  const box = h('div', { class: 'fill-list' }, loading());
  const el = h('div', { class: 'fill-page' },
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Требуют заполнения'),
      h('div', { class: 'sub hint' }, 'Без этих данных неточно считаются деньги и аналитика. Кнопка «Заполнить» откроет карточку на нужном поле. Реквизиты связанного счёта заполняются в его карточке.')), allGroups),
    box);
  function render() {
    if (!data.groups.length) {
      box.replaceChildren(empty(only ? { title: 'В выбранной группе нет записей' } : { title: 'Всё заполнено — аналитика и деньги считаются полностью 👍', hint: 'Здесь появятся записи, где не указан счёт, статья или контрагент.' }));
      return;
    }
    const areas = [...new Set(data.groups.map((g) => g.area))];
    box.replaceChildren(...areas.flatMap((a) => [h('h3', { class: 'fill-area' }, a),
      ...data.groups.filter((g) => g.area === a).map((g) => groupBlock(g, openKey === g.key, () => {
        openKey = openKey === g.key ? '' : g.key;
        if (!only) patch({ g: openKey || undefined });
        render();
      }, saved))]));
  }
  // строка сохранена — убрать её сразу, не дожидаясь перечитывания (другие поля строки могли остаться пустыми — тогда она вернётся)
  function saved(g, x) {
    if (data?.groups.includes(g)) {
      g.items = g.items.filter((i) => i !== x); g.count = Math.max(0, g.count - 1); data.total = Math.max(0, data.total - 1);
      if (!g.count) data.groups = data.groups.filter((i) => i !== g);
      render();
    }
    reload();
  }
  async function reload() {
    const id = ++loadId;
    try {
      const result = await loadFill(50, only);
      if (id === loadId) { data = result; render(); }
    } catch (e) {
      if (id === loadId) box.replaceChildren(failBlock(e, () => reload(), { cls: 'panel state' }));
    }
  }
  function update(p) {
    const nextOnly = p.only || '';
    if (nextOnly !== only) {
      only = nextOnly;
      openKey = only || p.g || '';
      allGroups.hidden = !only;
      data = null;
      box.replaceChildren(loading());
      reload();
    } else if (!only && (p.g || '') !== openKey) { openKey = p.g || ''; if (data) render(); }
  }
  reload();
  return { el, reload, update };
}

/** Блок для «Сегодня»: самые большие группы с числами — «чем заняться сегодня»; клик — к заполнению. */
export function fillToday() {
  const list = h('ul', { class: 'q-list' }, h('li', { class: 'q-empty' }, h('span', { class: 'skel', style: { width: '50%' } })));
  const n = h('span', { class: 'q-n', hidden: true });
  const el = h('section', { class: 'panel queue', id: 'q-fill' },
    h('header', { class: 'q-head' }, h('div', null, h('h3', null, 'Требуют заполнения ', n), h('div', { class: 'q-hint' }, 'Чем заняться: дозаполнить — и деньги с аналитикой посчитаются верно')),
      h('a', { href: '#fill', class: 'q-link' }, 'Все →')), list);
  const load = () => loadFill(1).then((r) => {
    n.hidden = !r.total; n.textContent = qty(r.total);
    if (!r.groups.length) { list.replaceChildren(h('li', { class: 'q-empty' }, 'Всё заполнено 👍')); return; }
    const top = [...r.groups].sort((a, b) => b.count - a.count).slice(0, 5);
    list.replaceChildren(...top.map((g) => h('li', { class: 'q-row', tabindex: '0', onclick: () => go('fill', { g: g.key }) },
      h('div', { class: 'q-main' }, h('div', { class: 'q-title' }, g.title), h('div', { class: 'q-sub' }, [g.area, g.why].join(' · '))),
      h('div', { class: 'q-side' }, h('span', { class: 'num' }, qty(g.count))))),
    r.groups.length > top.length ? h('li', { class: 'q-empty' }, `ещё групп: ${r.groups.length - top.length} — «Все →»`) : '');
  }).catch((e) => list.replaceChildren(failBlock(e, null, { tag: 'li', cls: 'q-empty' })));
  return { el, load };
}
