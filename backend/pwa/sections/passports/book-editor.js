/**
 * C134/C141: паспорт «как в PDF» — эталон правки. Поле правится на листе (inline); справа — ИИ и подсказка.
 * Жизненный цикл: одно открытое поле; перерисовка сохраняет черновик; запись — под замком паспорта.
 */
import { api, captureRequestSession } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { toast, toastError } from '../../ui/kit/toast.js';
import { confirmDlg } from '../../ui/kit/dialog.js';
import { button } from '../../ui/kit/index.js';
import { busyBtn } from '../../ui/kit/busy.js';
import { srcLegend } from '../../ui/kit/src.js';
import { canEdit, canWorkPassport, ourCompanies } from './common.js';
import { passportAction } from './field-edit.js';
import { aiCheckBlock, pageText, exclusive, sidePanel } from './book-shared.js';
import { bindBookScroll, renderBookDocument } from './book-document.js';
import { mountBookChoices } from './book-choices.js';
import { mountBookFocus } from './book-focus.js';
import { imageStrip } from './book-images.js';
import { ilogicBlock } from './book-ilogic.js';
import { SRC_LABEL } from './card-blocks.js';
import { bindBookInlineEvents, bookEscapeHandler, clearBookSide } from './book-inline-events.js';
import { openBookModules } from './book-modules.js';
import { loadBookTemplate, saveBookTemplate, templateDocument } from './book-template.js';
import { issueBookInstance } from './book-issue.js';
import { bookNameOpener } from './book-name.js';
import { convertBook } from './book-convert.js';
import { paintBookHead, canEditBookInstance, bookEditMessage } from './book-head.js';
import { editBookTemplateText, openBookCategory, openBookSetting, openDescriptionSetup, openSimpleDescription, openBookInstanceInstallation } from './book-template-edit.js';
import { openCompositionInBook, openMaterialsInBook } from './book-side-edit.js';
import { bookSettingOpener, bookFocusSettingOpener, paintBookSetup } from './book-setup.js';
import { bookMeasurementKeys, bookOrderContext, bookOrderMeasurementBlock } from './book-measurements.js';
import { mountBookFieldEditor } from './book-field-editor.js';
import { openExerciseInstructions } from './book-exercise-edit.js';

const hhmm = () => new Date().toTimeString().slice(0, 5);

/** Открыть окно паспорта. onClose(row, changed) — после закрытия. */
export async function openBookEditor(passport, { template = null, position, onClose, isCurrent = () => true } = {}) {
  const measurementSession = captureRequestSession();
  let row;
  try { row = template ? templateDocument(template) : await api('/passports/' + (passport?.id || passport), { query: { readOnly: 1 } }); }
  catch (e) { toastError(e); return false; }
  if (!isCurrent()) return false;
  const measurementOrder = bookOrderContext(row, position);
  const measurementCheck = (!!template ? canWorkPassport() : canEditBookInstance(row, canWorkPassport()))
    && (measurementOrder.orderId || measurementOrder.incomeId || measurementOrder.conflict);
  const measurementBlock = measurementCheck ? 'Проверяем возможность записи для этой позиции.' : '';
  const S = { r: row, template, measurementOrder, measurementBlock, changed: false, cur: null, fit: true };
  const can = () => !!S.template ? canWorkPassport() : canEditBookInstance(S.r, canWorkPassport());
  const pid = () => S.r.id;
  const lock = (fn) => exclusive(S.template ? `template/${S.template.productId}` : pid(), passportAction, fn);
  const setTemplate = (next) => { S.r = templateDocument(next); S.template = next; };
  const refreshRow = async () => {
    if (S.template) setTemplate(await loadBookTemplate(S.template.productId, S.template.variant));
    else S.r = await api('/passports/' + pid());
  };
  let actionBusy = false;
  let draftId = null;

  const stat = h('span', { class: 'bk-stat', 'aria-live': 'polite' }, bookEditMessage(S.r, can()));
  const tocPagesList = h('div', { class: 'bk-toc-pages-list', 'aria-label': 'Страницы' });
  const tocPages = h('section', { class: 'bk-panel bk-toc-pages' },
    h('header', { class: 'bk-panel-h' }, h('h3', { class: 'bk-toc-h' }, 'Страницы')),
    tocPagesList);
  const tocFocus = h('section', { class: 'bk-panel bk-toc-focus' });
  const tocMeta = h('section', { class: 'bk-panel bk-toc-meta' });
  const tocSetup = h('section', { class: 'bk-panel' });
  const toc = h('nav', { class: 'bk-toc', 'aria-label': 'Страницы и выбор для текстов' }, tocPages, tocFocus, tocMeta);
  const pages = h('div', { class: 'bk-pages bk-fit' });
  const scroller = h('div', { class: 'bk-scroll' }, pages);
  const sideEmpty = () => sidePanel('Подсказки',
    h('p', { class: 'hint bk-toc-hint' }, can()
      ? 'Выберите поле на листе или пункт слева.'
      : 'Паспорт открыт только для чтения.'),
    S.template?.variant === 'short' && can() ? h('div', { class: 'bk-ed-row' },
      button({ label: 'Краткое описание', size: 'S', onClick: openDescription }),
      button({ label: 'Модули изделия', size: 'S', onClick: openModules })) : null,
    S.template?.variant === 'full' && can() ? h('div', { class: 'bk-ed-row' },
      button({ label: 'Части и материалы', size: 'S', onClick: () => openProductSide(openMaterialsInBook) }),
      button({ label: 'Состав изделия', size: 'S', onClick: () => openProductSide(openCompositionInBook) })) : null);
  const slot = h('div', { class: 'bk-side-slot' }, sideEmpty());
  const head = h('div', { class: 'bk-head' });
  const tools = h('div', { class: 'bk-side-tools' },
    aiCheckBlock(() => ({ pages: [...pages.querySelectorAll('.bk-page')].map(pageText) })),
    ilogicBlock());
  const side = h('aside', { class: 'bk-side', 'aria-label': 'Подсказки и ИИ' }, slot, tools);
  const back = h('div', { class: 'modal-back bk-back' }, h('div', { class: 'modal wide bk', role: 'dialog', 'aria-modal': 'true' },
    head, h('div', { class: 'bk-main' }, toc, scroller, side), h('div', { class: 'bk-foot' }, srcLegend(SRC_LABEL), stat)));
  const setStat = (t, tone) => { stat.textContent = t; stat.dataset.tone = tone || ''; };
  let focusApi = null;
  let choicesApi = null;
  let tocPagesLive = [];

  const markTocCurrent = bindBookScroll(scroller, tocPagesList, () => tocPagesLive);

  async function requestClose() {
    if (actionBusy || S.cur?.busy() || choicesApi?.busy() || !await leaveSide()) return;
    if (S.cur?.dirty() && !(await confirmDlg('Закрыть без сохранения?', 'В открытом поле есть несохранённая правка. Она пропадёт.', { okText: 'Закрыть без сохранения', danger: true }))) return;
    document.removeEventListener('keydown', onKey, true);
    back.remove();
    onClose?.(S.r, S.changed);
  }
  const onKey = bookEscapeHandler(S, slot);

  let edits = []; // открывалки по порядку на странице — для Tab
  const patchPassport = (body) => { if (S.template) throw new Error('Откройте экземпляр, чтобы изменить его реквизиты.'); return api('/passports/' + pid(), { method: 'PATCH', body }); };
  const patchTemplate = async (changes, baseline, options) => {
    setTemplate(await saveBookTemplate(S.template, changes, baseline, options));
    S.changed = true;
  };
  const ctx = { S, measurementSession, isCurrent: () => back.isConnected && isCurrent(), get can() { return can(); }, firms: null, patchPassport, patchTemplate, refreshRow,
    exclusive: lock, rerender: () => render(), editable, imageStrip: (...a) => imageStrip(ctx, ...a), compTree: null };
  function ensureComposition() {
    ctx.compTree = { loading: false, lines: Array.isArray(S.r.compositionSheet) ? S.r.compositionSheet : [] };
  }
  function editable(view, spec) {
    if (!can() || spec.readonly || (S.template && !spec.templateEdit && !spec.open && !spec.measurement)) return view;
    const idx = edits.length;
    view.classList.add('bk-edit');
    view.tabIndex = 0;
    view.setAttribute('role', 'button');
    view.title = spec.measurement ? spec.scope : 'Нажмите, чтобы править' + (view.title ? ' · ' + view.title : '');
    if (spec.measurement) view.setAttribute('aria-label', [spec.label, spec.caption || spec.text || 'Не заполнено', spec.scope].join('. '));
    bindBookInlineEvents(view, () => {
      if (actionBusy) return;
      if (spec.open) { openSide(() => spec.open(view)); return; }
      if (S.template && !spec.measurement) { openSide(() => editBookTemplateText(slot, spec, { done: sideDone })); return; }
      openEditor(idx);
    });
    edits.push({ view, spec });
    return view;
  }

  const clearSide = () => clearBookSide(slot, side, choicesApi);
  async function leaveSide() {
    if (slot._bkLeave && !await slot._bkLeave()) return false;
    clearSide();
    return true;
  }
  function releaseSlot(then) {
    if (!slot._bkLeave) { clearSide(); then(); return; }
    void leaveSide().then((ok) => { if (ok) then(); });
  }
  function openSide(run) {
    if (actionBusy || S.cur?.busy()) return;
    if (S.cur?.dirty()) { warnOpenEdit(); return; }
    releaseSlot(() => {
      S.cur?.cancel();
      slot.replaceChildren(sideEmpty());
      run();
    });
  }
  function sideDone({ saved } = {}) {
    clearSide();
    slot.replaceChildren(sideEmpty());
    if (saved) {
      S.changed = true;
      setStat('Сохранено в ' + hhmm(), 'ok');
      renderNow();
      choicesApi?.refresh();
    }
  }
  function editTemplateSide(open, { description = false, followDictionary = false, followPurpose = false, focusLabel } = {}) {
    const trigger = document.activeElement;
    openSide(() => {
      choicesApi?.hideSimple(description);
      const token = Symbol();
      slot._bkOpening = token;
      slot.replaceChildren(sidePanel('Подготовка правки', h('p', { class: 'hint' }, 'Загружаю…')));
      Promise.resolve(open(slot, S.template, {
        save: (changes, baseline) => lock(() => patchTemplate(changes, baseline)),
        done: (result) => {
          sideDone(result);
          if (followPurpose && result?.saved) { editSetting('purpose'); return; }
          if (followDictionary && result?.saved && !S.template.simpleDescriptionSource) { openDictionaryDescription(); return; }
          if (focusLabel) [...slot.querySelectorAll('button')].find((item) => item.textContent.trim() === focusLabel)?.focus({ preventScroll: true });
          if (description) (trigger?.isConnected && trigger !== document.body ? trigger : slot.querySelector('button'))?.focus();
        },
        openDictionary: openDictionaryDescription,
        openParts: openDescription,
        openManual: (initialText) => editTemplateSide((slot, template, options) => openBookSetting(slot, template, { ...options, key: 'purpose', initialText })),
        isCurrent: () => back.isConnected && slot._bkOpening === token,
      })).catch((e) => { if (slot._bkOpening === token) { sideDone(); toastError(e); } });
    });
  }
  function openModules() { editTemplateSide(openBookModules, { focusLabel: 'Модули изделия' }); }
  ctx.openModules = openModules;
  function openDescription() { editTemplateSide(openSimpleDescription, { description: true }); }
  function openDictionaryDescription() { editTemplateSide(openDescriptionSetup, { description: true, followDictionary: true }); }
  ctx.openSimple = openDescription;
  ctx.openExercise = () => { if (S.template && can()) editTemplateSide((slot, tpl, opts) => openExerciseInstructions(slot, tpl, { ...opts, isCurrent: () => isCurrent() && opts.isCurrent() })); };
  const editSetting = bookSettingOpener(S, editTemplateSide, openDescription);
  const focusMeasurement = (key) => {
    const keys = [...bookMeasurementKeys(key)].sort((a, b) => Number(!!S.r[a]) - Number(!!S.r[b]));
    const idx = keys.map((candidate) => edits.findIndex(({ spec }) => spec.measurement === candidate)).find((i) => i >= 0);
    if (idx !== undefined) { openEditor(idx); return true; }
    pages.querySelector(`[data-measurement="${keys[0]}"]`)?.scrollIntoView({ block: 'center' });
    return true;
  };
  function openProductSide(open) {
    openSide(() => open(slot, S.r.productId, { onDone: async ({ saved } = {}) => {
      if (saved) {
        try { await refreshRow(); } catch (e) { toastError(e, 'обновить шаблон'); }
      }
      if (back.isConnected) sideDone({ saved });
    } }));
  }

  /** initial — текст, который надо вернуть в поле после перерисовки (несохранённая правка не теряется). */
  const openEditor = (idx, initial, nameEdit) => releaseSlot(() => openEditorNow(idx, initial, nameEdit));
  function warnOpenEdit() {
    const text = 'Изменения в открытом поле ещё не сохранены. Нажмите кнопку сохранения под полем или «Отмена».';
    S.cur?.warn?.(text);
    toast(text, { tone: 'warn', ms: 12000 });
    S.cur?.focus();
  }
  const openEditorNow = mountBookFieldEditor({ S, edits: () => edits, actionBusy: () => actionBusy,
    position, slot, sideEmpty, lock, setStat, refreshRow, refreshFocus: () => focusApi?.refresh(), render, warnOpenEdit });
  function render(openNext) {
    releaseSlot(() => renderNow(openNext));
  }
  function renderNow(openNext) {
    // внешняя перерисовка (картинки) не теряет несохранённый текст: поле откроется заново с тем же текстом
    const keepEd = typeof openNext !== 'number' && S.cur?.dirty() ? { idx: S.cur.idx, measurement: edits[S.cur.idx]?.spec.measurement, value: S.cur.value(), nameEdit: S.cur.nameEdit } : null;
    if (typeof openNext !== 'number' && !keepEd && S.pendingMeasurementBlock !== undefined) {
      S.measurementBlock = S.pendingMeasurementBlock;
      delete S.pendingMeasurementBlock;
    }
    S.cur = null; edits = []; slot.replaceChildren(sideEmpty());
    ensureComposition();
    tools.hidden = !can();
    if (!can()) setStat(bookEditMessage(S.r, false));
    if (S.template?.variant === 'short' && can()) toc.prepend(tocSetup, tocMeta, tocFocus, tocPages);
    else toc.prepend(tocPages, tocFocus);
    paintBookSetup(tocSetup, S.template, { can: can(), open: editSetting });
    tocPagesLive = renderBookDocument({ ctx, pages, scroller, tocPagesList, markTocCurrent });
    markTocCurrent(0);
    paintHead();
    focusApi?.refresh();
    if (typeof openNext === 'number' && edits[openNext]) openEditor(openNext);
    else if (keepEd) {
      const idx = keepEd.measurement ? edits.findIndex(({ spec }) => spec.measurement === keepEd.measurement) : keepEd.idx;
      if (edits[idx]) openEditor(idx, keepEd.value, keepEd.nameEdit);
    }
  }

  async function runHeadAction(buttonEl, message, task) {
    if (actionBusy || S.cur?.busy() || choicesApi?.busy()) return;
    if (S.cur?.dirty()) { warnOpenEdit(); return; }
    actionBusy = true;
    const end = busyBtn(buttonEl, message);
    try {
      if (!await leaveSide()) return;
      slot.replaceChildren(sideEmpty());
      await task();
    } catch (e) { toastError(e); }
    finally { actionBusy = false; end(); paintHead(); }
  }

  function updateBook() { choicesApi?.refresh(); renderNow(); }
  async function showInstance(instance) {
    S.r = await api('/passports/' + instance.id, { query: { readOnly: 1 } });
    S.template = null;
    draftId = null;
    S.changed = true;
    updateBook();
  }
  const openName = bookNameOpener(S, { slot, position, instanceId: () => draftId || position?.passportId,
    isCurrent: () => back.isConnected && isCurrent(), show: showInstance, closeForm: sideDone, edit: (initial, selection) => {
      const i = edits.findIndex(({ spec }) => spec.fieldKey === 'name');
      if (i >= 0) openEditor(i, initial, selection);
    } });
  ctx.openTemplateName = (view) => runHeadAction(view, null, openName);
  async function switchTemplate(productId, variant) {
    setTemplate(await loadBookTemplate(productId, variant));
    updateBook();
  }
  async function editDraftTemplate() {
    const row = S.r;
    const next = await loadBookTemplate(row.productId, row.variant);
    draftId = row.id;
    setTemplate(next);
    updateBook();
  }
  async function returnToDraft() {
    const next = await api('/passports/' + draftId);
    S.template = null;
    draftId = null;
    S.r = next;
    updateBook();
  }
  async function changeInstanceVariant(variant) {
    await lock(() => patchPassport({ presentationVersion: 1, variant }));
    await refreshRow();
    S.changed = true;
    updateBook();
  }
  /** C141: старый образец → новый вид; после перевода паспорт открывается на правку. */
  const convertToNewFormat = (row) => convertBook(row, { ask: confirmDlg, lock, post: api, notify: toast,
    after: async () => { await refreshRow(); S.changed = true; updateBook(); } });
  const zoom = (fit) => {
    if (actionBusy) return;
    S.fit = fit;
    pages.classList.toggle('bk-fit', fit);
    pages.classList.toggle('bk-100', !fit);
    paintHead();
  };
  const paintHead = () => paintBookHead(head, {
    S, position, can, zoom, run: runHeadAction, switchTemplate, changeInstanceVariant, showInstance,
    openTemplate: editDraftTemplate, returnToInstance: draftId ? returnToDraft : null, openName,
    issueInstance: (row) => lock(() => issueBookInstance(row)), isMounted: () => back.isConnected, requestClose,
    convertToNewFormat, canConvert: canEdit(),
  });

  if (!S.template && can()) {
    try { ctx.firms = (await ourCompanies()).map((o) => [o.id, o.name]); } catch { ctx.firms = null; }
  }
  if (!isCurrent()) return false;
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  render();
  if (measurementCheck) void bookOrderMeasurementBlock(measurementOrder, measurementSession).then((block) => {
    if (!ctx.isCurrent()) return;
    S.pendingMeasurementBlock = block;
    if (!S.cur && !slot._bkLeave && !slot._bkOpening) render();
  });
  const onLeftChanged = () => { if (!slot._bkLeave) render(); else focusApi?.refresh(); };
  choicesApi = mountBookChoices(tocMeta, { S, get can() { return can(); }, lock, patchPassport, patchTemplate, refreshRow, onChanged: onLeftChanged,
    openCategory: () => editTemplateSide(openBookCategory), openPurpose: () => editSetting('purpose') });
  focusApi = mountBookFocus(tocFocus, {
    S, get can() { return can(); }, pagesEl: pages,
    sideSlot: slot,
    openSide, focusMeasurement,
    openSetting: bookFocusSettingOpener({ S, runHeadAction, editDraftTemplate, openDescription, openModules, editSetting, openInstanceInstallation: () => openSide(() => openBookInstanceInstallation(slot, S.r, { done: sideDone, isCurrent: () => back.isConnected, save: async (change) => { await lock(() => patchPassport(change)); await refreshRow(); } })) }),
    openChoices: (root) => choicesApi?.focus(root),
    sideHome: () => { releaseSlot(() => slot.replaceChildren(sideEmpty())); },
    onChanged: async () => {
      try { await refreshRow(); }
      catch (e) { toastError(e, 'обновить паспорт'); return; }
      choicesApi?.refresh(); render();
    },
  });
}
