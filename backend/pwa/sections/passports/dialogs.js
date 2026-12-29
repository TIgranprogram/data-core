import { api, apiBlob, apiFile } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { busyBtn } from '../../ui/kit/busy.js';
import { attachCombo, button, hint, select } from '../../ui/kit/index.js';
import { toast, toastError } from '../../ui/kit/toast.js';
import { confirmDlg, modal } from '../../ui/kit/dialog.js';
import { FORMATS, printQuery } from './print-options.js';
import { openPdfPreview } from '../../ui/kit/pdf-preview.js';
import { toggle } from '../../ui/kit/guide.js';
import { icon } from '../../ui/icons.js';
import { LATER_CATS, V2_CATS, heading, imgsOf, isRequired, kinds, numberOf, statusOf } from './common.js';
import { chooseStandaloneFirm } from './create-book-draft.js';
import { productsAll } from './models.js';

/** Окна карточки паспорта: выпуск, аннулирование, номер, PDF / печать, категория, привязка к изделию. */
/** НМ: «Выпустить» — номер, талон и номер изделия из счётчика (сервер, одна транзакция); повторное нажатие — тот же номер. */
export async function issueAction(row, ctx) {
  if (!(await confirmDlg('Выпустить паспорт?', 'Паспорт получит номер и гарантийный талон, текст будет заморожен. После выпуска номер не меняется; правки — «Новой редакцией».', { okText: 'Выпустить' }))) return;
  const r = await api(`/passports/${row.id}/issue`, { method: 'POST',
    ...(row.presentationVersion === 1 ? { body: { presentationVersion: 1, variant: row.variant } } : {}) });
  toast(`Выпущен паспорт № ${r.passportNumber}`); ctx.changed(); ctx.setRow(await api(`/passports/${row.id}`));
}
/** НМ: аннулирование выпущенного — причина обязательна (окно: одно поле). */
export async function annulDialog(row, ctx) {
  const ta = h('textarea', { rows: 3, 'aria-label': 'Причина', placeholder: 'Например: дубль паспорта № …' });
  const res = await modal({ title: `Аннулировать паспорт № ${row.passportNumber}?`, okText: 'Аннулировать', danger: true,
    body: h('div', null, h('p', null, 'Номер останется занятым и повторно не выдаётся. Паспорт останется в списке со статусом «Аннулирован».'), h('label', { class: 'field wide' }, h('span', null, 'Причина *'), ta)),
    onOk: async () => { if (!ta.value.trim()) throw new Error('Укажите причину'); return api(`/passports/${row.id}/annul`, { method: 'POST', body: { reason: ta.value.trim() } }); } });
  if (res) { toast('Паспорт аннулирован'); ctx.changed(); ctx.setRow(await api(`/passports/${row.id}`)); }
}
/** НМ-8: номер выпущенного — только администратор, с проверкой занятости; следующий выпуск всё равно получит max + 1. */
export async function numberDialog(row, ctx) {
  const inp = h('input', { type: 'text', inputmode: 'numeric', value: row.passportNumber || '', 'aria-label': 'Номер паспорта' });
  const res = await modal({ title: 'Изменить номер паспорта', okText: 'Сохранить',
    body: h('div', null, h('p', { class: 'hint' }, 'Только для исправления ошибки. Занятый номер не примется.'), h('label', { class: 'field wide' }, h('span', null, 'Номер'), inp)),
    onOk: async () => { const v = inp.value.trim(); if (!/^\d+$/.test(v)) throw new Error('Номер — число'); return api(`/passports/${row.id}`, { method: 'PATCH', body: { passportNumber: v, confirmNumbers: true } }); } });
  if (res) { toast('Номер изменён'); ctx.changed(); ctx.setRow(await api(`/passports/${row.id}`)); }
}
/** ПИ.5: привязать старый паспорт к изделию — выбор из «Продукции» (окно: одно поле). */
export async function linkDialog(r, ctx) {
  const all = await productsAll();
  const input = h('input', { type: 'text', 'aria-label': 'Изделие', placeholder: 'Название или артикул', value: r.name || '' });
  const ids = new Map();
  const field = h('label', { class: 'field wide' }, h('span', null, 'Изделие из «Продукции»'), input);
  attachCombo(input, { options: () => all.map((p) => { const l = `${p.sku ? p.sku + ' ' : ''}${p.name}`; ids.set(l, p.id); return { label: l, value: p.id, sub: [p.type, p.group].filter(Boolean).join(' › ') }; }) });
  const res = await modal({
    title: 'Привязать к изделию', okText: 'Привязать',
    body: h('div', null, field,
      h('p', { class: 'hint' }, 'Паспорт будет брать данные из изделия; номера, дата и текст не меняются. Нужного нет — «Создать изделие из паспорта».')),
    onOk: async () => {
      const id = ids.get(input.value.trim());
      if (!id) throw new Error('Выберите изделие из списка');
      return api(`/passports/${r.id}`, { method: 'PATCH', body: { productId: id } });
    },
  });
  if (res) { toast('Паспорт привязан к изделию'); ctx.setRow(await api(`/passports/${r.id}`)); }
}
/** Скачать PDF: «Готовлю…» висит, пока сервер собирает файл (на сервере с одним ядром — секунды), потом «Скачан». */
export async function download(r, query, what) {
  const done = toast(`Готовлю ${what}… это может занять до минуты`, { ms: 180000 });
  try {
    const name = await apiFile(`/passports/${r.id}/pdf`, {
      query: { ...query, ...(r.presentationVersion === 1 ? {} : { readOnly: 1 }) },
      fallback: `Паспорт_${numberOf(r) || 'черновик'}.pdf`,
    });
    done();
    toast(`Скачан: ${name}`);
  }
  catch (e) { done(); throw e; }
}

/** Выбранный вариант паспорта: 'short' (Упрощённый) | 'full' (Полный); общий для предпросмотра, PDF и проверки. */
export const passportVariant = { value: 'short' };
export const VARIANT_HINT = 'Полный — с зоной размещения и доп. рисунками, если заполнены';

/** Книжка v1: обычные страницы при просмотре, буклет скачивается отдельным действием. */
export function openBookSample(productId, variant, reviewOrgId) {
  return openPdfPreview({
    title: reviewOrgId ? 'Паспорт для согласования без номера' : 'Образец паспорта без номера',
    load: () => apiBlob('/passports/preview', {
      method: 'POST', body: { productId, presentationVersion: 1, variant, mode: 'pages', pack: 'passport',
        ...(reviewOrgId ? { reviewOrgId, bw: true } : {}) },
      fallback: reviewOrgId ? 'Паспорт_для_согласования.pdf' : 'Образец_паспорта.pdf',
    }),
  });
}

export async function openReviewSample(productId, isCurrent) {
  const reviewOrgId = await chooseStandaloneFirm({ review: true, isCurrent });
  if (!reviewOrgId || !isCurrent()) return;
  return openBookSample(productId, 'full', reviewOrgId);
}

/** Предпросмотр паспорта изделия: POST /passports/preview (PDF с «ЧЕРНОВИК», ничего не пишет). pack — C055: passport|tech|combined. */
export async function previewPassport(productId, { pack, variant = passportVariant.value, mode = 'pages', presentationVersion } = {}) {
  const done = toast('Готовлю предпросмотр… это может занять до минуты', { ms: 180000 });
  try {
    await apiFile('/passports/preview', {
      method: 'POST',
      body: { productId, mode, variant, ...(pack ? { pack } : {}), ...(presentationVersion ? { presentationVersion } : {}) },
      fallback: pack === 'combined' ? 'Паспорт_и_техописание.pdf' : pack === 'tech' ? 'Техническое_описание.pdf' : 'Предпросмотр_паспорта.pdf',
    });
    done();
  } catch (e) { done(); toastError(e); }
}

/** C055 Э2: один PDF «паспорт + техописание» — выпущенный паспорт или предпросмотр модели. */
export async function downloadCombined(productRow, getPassport) {
  const id = productRow.passports?.items?.[0]?.id;
  if (id && getPassport) {
    const r = await getPassport(id);
    await download(r, { pack: 'combined', mode: 'pages', variant: passportVariant.value }, 'паспорт + техописание');
    return;
  }
  await previewPassport(productRow.id, { pack: 'combined' });
}

/**
 * Скачать / распечатать паспорт (замечание пользователя 2026-10-22): сначала — печать и подпись (галочки), потом вид
 * (значками: A5, буклет A4, стенд A3), ч/б — у паспорта нового образца. Окно не закрывается, пока PDF готовится.
 */
export async function printDialog(r) {
  if (r.id && r.printSource !== 'file' && !r.printFile?.hasFile && statusOf(r) !== 'draft' && !Array.isArray(r.requiredImages)) {
    try { r = await api(`/passports/${r.id}`, { query: { readOnly: 1 } }); }
    catch (err) { toastError(err); return; }
  }
  if (r.printSource === 'file' || r.printFile?.hasFile) {
    const name = r.printFile?.name || r.printFile?.originalName;
    await modal({
      title: `${heading(r)} — файл`, okText: 'Скачать',
      body: h('p', null, `Печать отдаст прикреплённый файл${name ? ' «' + name + '»' : ''}. Номер паспорта не меняется.`),
      onOk: async () => { await download(r, {}, 'файл'); return true; },
    });
    return;
  }
  const hasCat = !!r.passportCategory; // текст по справочникам сервер соберёт сам, если его ещё нет
  const missingImages = statusOf(r) === 'draft' ? [] : kinds(r)
    .filter(([kind]) => isRequired(r, kind) && !imgsOf(r, kind).some((i) => i.url)
      && !(r.standardImages || []).some((i) => i.kind === kind && i.url))
    .map(([, label]) => label);
  // предупреждение сразу с действием (владелец 14.11): закрыть окно и открыть правку паспорта на рисунках
  const goFix = button({ label: 'Загрузить рисунки', size: 'S', kind: 'primary', onClick: (e) => {
    e.currentTarget.closest('.modal')?.querySelector('.modal-foot button[type=button]')?.click();
    setTimeout(() => [...document.querySelectorAll('.drawer button')].find((b) => b.textContent.trim() === 'Изменить')?.click(), 50);
  } });
  const imageWarning = h('div', null, hint(`Не хватает рисунков: ${missingImages.join(', ')}. Номер паспорта не изменится.`, 'warn'), goFix);
  const variant = r.presentationVersion === 1 ? undefined : passportVariant.value;
  const po = printOptions({
    org: r.supplierOrg, mode: 'print',
    onMode: (m) => { imageWarning.hidden = m === 'stand' || !missingImages.length; },
    extraBottom: h('div', null, imageWarning,
      hasCat ? null : h('p', { class: 'form-error' }, 'У паспорта не выбран тип — PDF собирается по нему. «Выбрать тип паспорта» в действиях карточки.')),
  });
  const body = po.el;
  await modal({
    title: `${heading(r)} — PDF`, okText: 'Скачать PDF', wide: true, body,
    onOk: async (form) => {
      if (!hasCat) throw new Error('Сначала выберите тип паспорта');
      const ok = form.querySelector('[type=submit]');
      const free = busyBtn(ok, 'Готовлю PDF…');
      try {
        const v = po.value();
        if (v.mode === 'stand') { await download(r, { mode: 'stand', variant }, 'лист для стенда'); return true; }
        await download(r, printQuery({ variant, ...v }), v.mode === 'print' ? 'буклет A4' : 'PDF');
        return true;
      } finally { free(); }
    },
  });
}

/** Паспорт без категории → выбрать категорию (подсказка — по старому типу); сервер соберёт текст по справочникам. */
export const OLD_TO_V2 = { 'уличный тренажёр': 'TRN', 'воркаут': 'WRK', 'спортивное оборудование': 'WRK', 'благоустройство': 'BLG', 'маф': 'BLG' };
export async function convertDialog(r, ctx) {
  const cats = V2_CATS.filter((c) => c.value && !LATER_CATS.includes(c.value));
  const sel = select({ label: 'Тип паспорта', options: [['', '— выберите —'], ...cats.map((c) => [c.value, c.label])] });
  sel.value = OLD_TO_V2[String(r.category || '').trim().toLowerCase()] || '';
  const res = await modal({
    title: 'Тип паспорта', okText: 'Сохранить',
    body: h('div', null,
      h('p', null, 'Текст соберётся по справочникам для этого типа. Номера, даты, заказчик и картинки не меняются.'),
      h('label', { class: 'field wide' }, h('span', null, 'Тип паспорта', r.category ? h('span', { class: 'muted' }, ` (была: ${r.category})`) : null), sel),
      h('p', { class: 'hint' }, 'Потом проверьте блок «Проверка» в карточке — чего не хватает для полного текста.')),
    onOk: async () => {
      if (!sel.value) throw new Error('Выберите тип паспорта');
      return api(`/passports/${r.id}`, { method: 'PATCH', body: { passportCategory: sel.value } });
    },
  });
  if (res) { toast('Тип паспорта выбран, текст паспорта собран'); ctx.setRow(await api(`/passports/${r.id}`)); }
}

/** Окно настроек печати (C104): плитки формата + «Печать / Подпись» + «Чёрно-белый». Для одного паспорта и для заказа (order-passport-plan.js). */
const check = (label, on, note) => {
  const el = toggle({ label: label + (note ? ` (${note})` : ''), checked: on });
  return { cb: el.querySelector('input'), el };
};

/**
 * Блок настроек. org — фирма ({hasSeal, hasSignature}) или null (не выбрана).
 * formats — список плиток; onMode(mode) — реакция на смену формата.
 * Возвращает {el, value(): {mode, seal, sign, bw}, setMode(m)}.
 */
export function printOptions({ org, formats = FORMATS, mode = 'print', onMode, extraTop = null, extraBottom = null } = {}) {
  const seal = check('Печать', !!org?.hasSeal, !org ? 'поставщик не выбран' : org.hasSeal ? '' : 'не загружена');
  const sign = check('Подпись', !!org?.hasSignature, !org ? '' : org.hasSignature ? '' : 'не загружена');
  const mono = check('Чёрно-белый', false);
  let cur = mode;
  const stampBox = h('div', { class: 'pf-checks' }, seal.el, sign.el);
  const tiles = formats.map((f) => h('button', { type: 'button', class: 'pf-opt', role: 'radio', 'data-mode': f.mode, onclick: () => setMode(f.mode) },
    icon(f.icon, 'pf-ico'), h('b', null, f.title), h('small', null, f.sub)));
  function setMode(m) {
    cur = m;
    tiles.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
    stampBox.hidden = m === 'stand';
    if (onMode) onMode(m);
  }
  const el = h('div', { class: 'pf' },
    extraTop,
    h('div', { class: 'section-title' }, 'Печать и подпись'), stampBox,
    h('div', { class: 'section-title' }, 'Вид'), h('div', { class: 'pf-opts', role: 'radiogroup', 'aria-label': 'Вид PDF' }, tiles),
    h('div', { class: 'pf-checks' }, mono.el),
    extraBottom);
  setMode(cur);
  return { el, setMode, value: () => ({ mode: cur, seal: seal.cb.checked, sign: sign.cb.checked, bw: mono.cb.checked }) };
}
