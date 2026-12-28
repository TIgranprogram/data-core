import { h } from '../../core/dom.js';
import { current } from '../../core/router.js';
import { session } from '../../core/api.js';
import { actions, badge, button, buildForm, segmented, hint } from '../../ui/kit/index.js';
import { loadOfferParties, partyOptions, bindCustomer } from '../offer-memory.js';
import { ourCompanies } from './registry-actions.js';
import { newLines } from './new-lines.js';
import { newFirms } from './new-firms.js';
import { newTemplates } from './new-templates.js';

// Оба режима используют штатный цикл формы карточки, включая защиту несохранённого ввода.
export async function buildOffer(base, fields) {
  if (base.id || current().params.new !== '1' || !session.canMoney || base.items?.length) {
    return buildForm(await fields(base.id ? base : null), base);
  }
  const [companies, parties] = await Promise.all([ourCompanies(), loadOfferParties()]);
  if (!companies.length) throw new Error('Нет доступных фирм. Проверьте подключение и настройку наших компаний.');
  const source = { ...parties, extra: [], partyId: '', options: partyOptions(parties.parties, parties.recent) };
  const header = buildForm([
    { key: 'title', label: 'Название КП', max: 200 },
    { key: 'customer', label: 'Заказчик', type: 'combo', options: () => source.options, max: 300, required: true,
      mount: fa => bindCustomer(fa, source, () => {}) },
    { key: 'objectName', label: 'Объект', max: 500 },
    { key: 'date', label: 'Дата', type: 'date', required: true },
    { key: 'validUntil', label: 'Действительно до', type: 'date', required: true },
  ], base);
  const conditions = buildForm([{ key: 'terms', label: 'Условия КП', type: 'textarea', wide: true }], base);
  conditions.el.hidden = !base.terms;
  const toggle = button({ label: 'Условия', onClick: () => {
    conditions.el.hidden = !conditions.el.hidden;
    toggle.setAttribute('aria-expanded', String(!conditions.el.hidden));
    if (!conditions.el.hidden) conditions.focus();
  } });
  toggle.setAttribute('aria-expanded', String(!conditions.el.hidden));
  header.el.append(toggle);
  const items = [];
  const notice = hint('Для нескольких фирм НДС и бланки определяются шаблоном каждой фирмы.');
  const refresh = () => {
    firms.refresh(items);
    notice.hidden = firms.picked().length < 2;
  };
  const firms = newFirms(companies, () => { notice.hidden = firms.picked().length < 2; });
  const lines = newLines(items, refresh);
  refresh();
  const content = h('div', { 'data-offer-content': '' }, header.el, conditions.el, firms.el, notice, lines);
  const templates = h('div', { hidden: true });
  const picker = h('div', { hidden: true });
  const pending = h('div', { role: 'status', hidden: true });
  let setSave, workspace;
  const toItems = () => { tabs.set('items'); show('items'); tabs.buttons[0].focus(); };
  const review = () => {
    tabs.set('templates');
    show('templates');
    workspace.review();
  };
  function sync() {
    const names = workspace?.pending() || [];
    tabs.el.inert = !!workspace?.busy();
    pending.hidden = !names.length;
    pending.replaceChildren(...(names.length ? [content.hidden
      ? badge('Не сохранено · ' + names.join(', '), 'warn')
      : hint('Перед созданием КП сохраните или отмените правки шаблонов · ' + names.join(', '), 'warn')] : []));
    if (content.hidden) setSave(!workspace.busy(), 'К составу КП', toItems);
    else setSave(true, 'Создать', names.length ? review : undefined);
  }
  const show = key => {
    content.hidden = key !== 'items';
    picker.hidden = templates.hidden = !content.hidden;
    if (content.hidden && !workspace) {
      workspace = newTemplates(companies, firms.picked()[0]?.companyId, sync);
      picker.append(workspace.selector);
      templates.append(workspace.el);
    }
    sync();
  };
  const tabs = segmented({ label: 'Новое КП', fit: true, onChange: show,
    items: [{ key: 'items', label: 'Состав КП' }, { key: 'templates', label: 'Шаблоны фирм' }] });
  const initial = JSON.stringify(firms.picked());
  const el = h('div', { 'data-offer-new': '' }, actions(tabs.el, picker, pending), content, templates);
  el.addEventListener('keydown', e => {
    if (content.hidden && e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      if (!workspace.busy()) toItems();
    }
  });
  return {
    ...header,
    bindSave: bind => { setSave = bind; },
    el,
    busy: () => !!workspace?.busy(),
    dirty: () => !!workspace?.pending().length || header.dirty() || conditions.dirty() || items.length > 0 || initial !== JSON.stringify(firms.picked()),
    lockWhileSaving: true,
    read() {
      if (workspace?.pending().length) { review(); return { errors: true }; }
      show('items');
      tabs.set('items');
      const result = header.read();
      if (result.errors) return result;
      if (!items.length) throw new Error('Добавьте хотя бы одну позицию');
      if (!firms.picked().length) throw new Error('Выберите фирму');
      const body = { ...result.values, terms: conditions.get('terms'), items: items.map(item => ({ ...item })) };
      if (source.partyId) body.counterpartyId = source.partyId;
      return { values: { body, submitOffer: firms.submit } };
    },
  };
}
