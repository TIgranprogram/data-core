import { api, apiBlob, captureRequestSession } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { button, confirmDlg, errText, hint, segmented, stack, toast } from '../../ui/kit/index.js';
import { isTopBodyLayer, mountBodyLayer } from '../../ui/kit/body-layer.js';
import { offerPaper } from './editor-paper.js';
import { allowed } from './project-entry.js';
import { applyTemplateBody, previewBody, templateBody } from './project-model.js';
import { seriesExample, templateEndpoint, templateFields } from './project-template.js';

const same = (left, right) => JSON.stringify(templateBody(left)) === JSON.stringify(templateBody(right));
const btn = (label, onClick, kind) => button({ label, onClick, kind, size: 'S' });
let nextRequest = 0;

export function savedTemplate(project, firm, name, ctx) {
  if (project.issued || !firm.template || !allowed()) return null;
  const opener = btn('Настроить оформление', () => {
    if (opener.isConnected && !document.querySelector('.offer-editor')) openDesign(project, firm, name, ctx, opener);
  });
  return opener;
}

function openDesign(project, firm, name, ctx, opener) {
  const { companyId } = firm;
  const scope = captureRequestSession('POST');
  scope.check();
  const url = '/offers/projects/' + project.id;
  const defaults = templateEndpoint(companyId);
  const title = 'Оформление КП · ' + name;
  const approved = project.companies.some(f => f.approved);
  let draft = templateBody(firm.template), common, saving = false, blocked = false;
  let timer, pending, requested, drawing, shown, page = 1, pages = 0, mode = 'width';
  const status = h('span', { class: 'bk-stat', role: 'status' });
  const errors = h('div', { role: 'alert' });
  const fields = h('div', { class: 'bk-panel' });
  const help = stack();
  const apply = btn('Применить к этому КП', () => { void save(false); }, 'primary');
  const future = btn('Сохранить как шаблон фирмы', () => { void save(true); });
  const cancel = btn('Отмена', () => { if (!saving) close(); });
  const retry = btn('Обновить просмотр', () => refresh(true));
  const previous = btn('Назад', () => draw(page - 1));
  const next = btn('Далее', () => draw(page + 1));
  const pageNumber = h('span', { class: 'num', 'aria-live': 'polite' });
  const zoom = segmented({ label: 'Масштаб листа', fit: true, value: mode,
    items: [{ key: 'fit', label: 'Лист целиком' }, { key: 'width', label: 'По ширине' }, { key: 'large', label: 'Увеличить' }],
    onChange: value => { mode = value; draw(page); } });
  const paper = offerPaper(failed, () => {
    if (!active() || !drawing || drawing !== requested) return;
    shown = drawing;
    status.textContent = 'Образец для проверки';
    enable();
  });
  const side = h('aside', { class: 'bk-side is-wide', 'aria-label': title }, errors, fields, help);
  const dialog = h('div', { class: 'modal wide bk', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: -1 },
    h('header', { class: 'bk-foot' }, h('div', null, h('h2', null, title), hint(project.title)),
      h('div', null, h('div', { class: 'bk-acts' }, apply, future, cancel),
        hint('Макет и серия действуют для новых КП до смены шаблона. Условия и реквизиты — только для КП из ТЗ.'))),
    h('div', { class: 'bk-main' }, paper.stage, side),
    h('footer', { class: 'bk-foot' }, h('div', { class: 'bk-ed-row' }, previous, pageNumber, next, zoom.el), status, retry));
  const root = h('div', { class: 'modal-back bk-back offer-editor' },
    h('link', { rel: 'stylesheet', href: new URL('../../ui/kit/offer-editor.css', import.meta.url).href }), dialog);
  const active = () => root.isConnected && opener.isConnected && !scope.signal.aborted;
  function enable() {
    const ready = shown && shown === requested && !saving && !blocked;
    apply.disabled = !ready || same(shown.template, firm.template);
    future.hidden = !common?.canSave;
    future.disabled = !ready || !common?.canSave || same(shown.template, common.template);
    cancel.disabled = side.inert = saving;
    previous.disabled = !ready || page <= 1;
    next.disabled = !ready || page >= pages;
    pageNumber.textContent = pages ? page + ' из ' + pages : '';
  }
  function draw(number) {
    if (!pages) return;
    page = Math.max(1, Math.min(number, pages));
    enable();
    return paper.draw(page, mode);
  }
  function failed(error) {
    shown = null;
    status.dataset.tone = 'err';
    status.textContent = errText(error);
    retry.hidden = false;
    enable();
  }
  function refresh(force = false) {
    let body;
    try { body = previewBody(project, companyId, draft); }
    catch (e) {
      requested = null;
      clearTimeout(timer);
      pending?.abort();
      failed(e);
      retry.hidden = true;
      return;
    }
    if (!force && requested && same(body.template, requested.template)) return;
    clearTimeout(timer);
    pending?.abort();
    requested = body;
    retry.hidden = true;
    status.dataset.tone = '';
    status.textContent = pages ? 'Обновляем PDF. Пока виден предыдущий вариант.' : 'Готовим PDF…';
    enable();
    timer = setTimeout(() => preview(body), Math.max(force ? 0 : 450, nextRequest - Date.now()));
  }
  async function preview(body) {
    if (!active() || body !== requested) return;
    const controller = new AbortController();
    pending = controller;
    nextRequest = Date.now() + 2100; // До 30 запросов в минуту, включая быстрый переход между фирмами.
    try {
      const file = await apiBlob(url + '/preview-pdf', { method: 'POST', body, signal: controller.signal });
      if (!active() || body !== requested) return;
      const count = await paper.load(file.blob, controller.signal);
      if (!active() || body !== requested) return;
      pages = count;
      drawing = body;
      await draw(page);
    } catch (e) {
      if (active() && body === requested) failed(e);
    }
  }

  function edit(source) {
    draft = templateBody(source);
    fields.replaceChildren(h('h3', null, 'Оформление'),
      hint('Сервер присвоит номер при выпуске КП. Просмотр и повторная печать не расходуют номера.'),
      ...templateFields(draft, () => refresh(), true));
    refresh(true);
  }
  async function loadDefaults() {
    try {
      common = await api(defaults);
      if (!active()) return;
      const revert = btn('Взять шаблон фирмы', async () => {
        if (await confirmDlg('Взять шаблон «' + name + '»?', 'Заменить текущие настройки в редакторе? Черновик останется без изменений до применения.', { okText: 'Взять шаблон' }) && active()) edit(common.template);
      });
      help.replaceChildren(revert);
      if (!common.canSave) help.prepend(hint('Изменить общий шаблон может представитель фирмы с правом согласования.'));
      enable();
    } catch (e) {
      help.replaceChildren(hint(errText(e), 'danger'), btn('Загрузить шаблон повторно', loadDefaults));
    }
  }
  async function save(asDefault) {
    if (!active() || saving || blocked || !shown || shown !== requested || !allowed() ||
        (asDefault ? !common?.canSave || future.disabled : apply.disabled)) return;
    const snapshot = shown;
    saving = true;
    enable();
    errors.replaceChildren();
    try {
      if (asDefault && !await confirmDlg('Обновить шаблон «' + name + '»?',
        seriesExample(snapshot.template.layout) + ' Макет и серия действуют для новых КП этой фирмы. Условия и реквизиты применятся только к новым КП из ТЗ. Текущий черновик не изменится.',
        { okText: 'Сохранить шаблон' })) return;
      if (!asDefault && approved && !await confirmDlg('Изменить КП «' + name + '»?',
        'Цены всех фирм потребуется согласовать заново. Шаблон фирмы останется прежним.', { okText: 'Применить' })) return;
      await ctx.run(async () => {
        if (!active() || snapshot !== shown || shown !== requested || !allowed()) return;
        scope.check();
        if (asDefault) {
          common = await api(defaults, { method: 'PUT', body: { version: common.version, template: snapshot.template } });
          if (active()) toast('Шаблон «' + name + '» сохранён для новых КП. Текущий черновик без изменений.');
        } else {
          const body = applyTemplateBody(project, companyId, snapshot.template);
          const fresh = await api(url, { method: 'PATCH', body });
          if (!active()) return;
          close();
          await ctx.setRow(fresh);
          toast('Оформление «' + name + '» применено к этому КП');
        }
      });
    } catch (e) {
      blocked = e.status === 409 || e.writeOutcomeUnknown === true;
      errors.replaceChildren(hint(errText(e), 'danger'));
      if (blocked) errors.append(btn('Открыть свежую версию', () => { close(); return ctx.reload(); }));
      side.scrollTop = 0;
    } finally { saving = false; enable(); }
  }

  function close() {
    clearTimeout(timer);
    pending?.abort();
    paper.close();
    observer.disconnect();
    document.removeEventListener('keydown', keydown, true);
    scope.signal.removeEventListener('abort', close);
    root.remove();
    if (opener.isConnected && !scope.signal.aborted) opener.focus({ preventScroll: true });
  }
  function keydown(event) {
    if (!isTopBodyLayer(root)) return;
    if (event.key === 'Escape' && !root.querySelector('[aria-expanded="true"]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!saving) close();
    }
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll('button,input,textarea,select,[tabindex]')].filter(el =>
      el.tabIndex >= 0 && !el.disabled && !el.closest('[inert]') && el.getClientRects().length);
    if (stops.includes(document.activeElement) && document.activeElement !== stops.at(event.shiftKey ? 0 : -1)) return;
    event.preventDefault();
    (stops.at(event.shiftKey ? -1 : 0) || dialog).focus();
  }
  const observer = new MutationObserver(() => { if (!active()) close(); });
  mountBodyLayer(root);
  observer.observe(document.body, { childList: true, subtree: true });
  scope.signal.addEventListener('abort', close, { once: true });
  document.addEventListener('keydown', keydown, true);
  edit(firm.template);
  void loadDefaults();
  cancel.focus();
}
