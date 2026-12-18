import { warnCard } from '../../ui/kit/screens/blocks.js';
import { api, session } from '../../core/api.js';
import { money } from '../../core/format.js';
import { button, fieldRow, hint, link, readonlyGroup, section, stack, tagPick, textInput } from '../../ui/kit/index.js';
import { estimatedPrice, lineBody, percentage, projectReview, totalOf } from './project-model.js';
import { projectTemplate } from './project-template.js';

export function firmName(project, id) {
  return project.firms?.find(f => f.id === id)?.name || project.companies.find(f => f.companyId === id)?.name || 'Недоступная фирма';
}

export function totals(project, lines, companies) {
  const format = (pct) => {
    const total = totalOf(lines, pct);
    return total === null ? 'Нет цен' : money(total);
  };
  return readonlyGroup({
    title: lines.some(l => l.basePrice == null) ? 'Суммы по известным ценам'
      : lines.some(estimatedPrice) ? 'Ориентировочные суммы КП' : 'Суммы КП',
    rows: [
      ['После наценок строк', format(0)],
      ...companies.map(f => [firmName(project, f.companyId) + ' · ' + String(f.markupPct).replace('.', ',') + ' %',
        f.total != null ? money(f.total) : format(f.markupPct)]),
    ],
  });
}

export async function projectForm(project, ctx, positions) {
  const scope = session.user?.organizationId;
  const { items } = await api('/offers/companies');
  project.firms = items.filter(f => !scope || f.id === scope);
  const lines = project.lines.map(line => ({ ...line, markupPct: line.markupPct ?? 0 }));
  const customer = textInput({ label: 'Заказчик', value: project.customer, max: 300 });
  const selected = project.companies.map(f => f.companyId);
  const firms = project.firms.filter(f => f.hasBlank || selected.includes(f.id));
  const options = firms.map(f => ({ value: f.id, label: f.name }));
  for (const id of selected) if (!options.some(o => o.value === id)) options.push({ value: id, label: firmName(project, id) });
  const tags = tagPick({ label: 'Наши фирмы', options, value: selected });
  const percentages = new Map(project.companies.map(f => [f.companyId, f.markupPct]));
  const inputs = stack(), result = stack(), templates = new Map();
  const currentIds = () => JSON.parse(tags.value);
  function companies() {
    const ids = currentIds();
    if (ids.length > 10) throw new Error('В одном пакете может быть до 10 фирм.');
    return ids.map(companyId => {
      const name = firmName(project, companyId);
      const markupPct = percentage(percentages.get(companyId) ?? 0, 'Наценка для ' + name);
      return { companyId, markupPct };
    });
  }
  const advice = stack();
  const layoutStatus = stack();
  layoutStatus.setAttribute('role', 'status');
  function layouts() {
    layoutStatus.replaceChildren();
    const editors = currentIds().map(id => templates.get(id));
    const selected = editors.map(item => item.layout);
    if (selected.includes(undefined) || new Set(selected).size === Math.min(3, editors.length)) {
      advice.replaceChildren();
      return;
    }
    const arrange = button({ label: 'Расставить разные макеты', size: 'S', onClick: () => {
      // Не заменяем условия недопустимым или устаревшим снимком формы.
      for (const editor of editors) {
        try { editor.read(); } catch (e) { editor.reveal(e.message); return; }
      }
      const free = ['classic', 'compact', 'photo'].filter(layout => !selected.includes(layout));
      const returnFocus = document.activeElement === arrange;
      const changed = [];
      editors.forEach((editor, index) => {
        if (!free.length || selected.indexOf(editor.layout) === index) return;
        editor.setLayout(free.shift());
        changed.push(editor);
      });
      advice.dispatchEvent(new Event('change', { bubbles: true }));
      layouts();
      if (returnFocus) changed[0]?.panel.querySelector('summary')?.focus();
      layoutStatus.replaceChildren(hint('Макеты PDF изменены в черновике. Обновлено шаблонов — ' + changed.length + '.'));
    } });
    advice.replaceChildren(hint('Макеты PDF повторяются. Доступны три варианта. Изменятся только повторяющиеся макеты в черновике. Условия и цвета сохранятся.'), arrange);
  }
  let table;
  function render() {
    try {
      result.replaceChildren(totals(project, lines.map(lineBody), companies()));
    } catch (e) { result.replaceChildren(hint(e.message, 'danger')); }
  }
  function showFirms() {
    const ids = currentIds();
    for (const [index, id] of ids.entries()) if (!templates.has(id)) {
      const saved = project.companies.find(f => f.companyId === id);
      templates.set(id, projectTemplate(id, firmName(project, id), saved?.template, layouts, index));
    }
    inputs.replaceChildren(fieldRow(...ids.map(id => textInput({
      label: 'Наценка для ' + firmName(project, id) + ', %', value: percentages.get(id) ?? 0, inputmode: 'decimal',
      onInput: v => { percentages.set(id, v); render(); table?.refresh(); },
    }).el)), ...ids.map(id => templates.get(id).panel));
    layouts();
    render();
    table?.refresh();
  }
  tags.el.addEventListener('change', showFirms);
  showFirms();
  const absent = project.firms.filter(f => !f.hasBlank).map(f => f.name);
  const parties = section({ title: 'Заказчик и фирмы', open: !project.focusKey, tone: 'who', body: stack(
    customer.el, options.length ? tags.el : null,
    hint('Наценка фирмы применяется после наценки строки. Цена за единицу округляется до копеек на каждом шаге.'),
    advice, layoutStatus, inputs,
    !options.length || absent.length ? hint('Нет бланка КП' + (absent.length ? ' · ' + absent.join(', ') : ''), 'warn') : null,
    !options.length || absent.length ? link({ label: 'Бланки в «Контрагентах»', href: '#partners', target: '_blank' }) : null,
  ) });
  table = positions(project, ctx, { lines, update: render, companies });
  const target = lines.findIndex(l => l.sourceKey === project.focusKey);
  const hasApprovals = project.companies.some(f => f.approved);
  const warning = hint('После изменения проекта цены всех фирм нужно согласовать заново.', 'warn');
  const notice = stack(warning);
  const el = stack(hasApprovals ? notice : null, parties, result, table.el);
  if (hasApprovals) {
    const resetNotice = () => { if (notice.childElementCount > 1) notice.replaceChildren(warning); };
    el.addEventListener('input', resetNotice);
    el.addEventListener('change', resetNotice);
  }
  if (target >= 0) table.reveal(target);
  const snapshot = () => JSON.stringify([customer.value, currentIds().map(id => [id, percentages.get(id) ?? 0, templates.get(id).snapshot()]), lines]);
  const start = snapshot();
  return {
    el, lockWhileSaving: true, dirty: () => snapshot() !== start, focus: () => { if (target < 0) customer.focus(); },
    onError(e) {
      if (e.status !== 409) return false;
      this.conflicted = true;
      const conflict = warnCard({ title: 'Проект изменился. Правки остались в форме.', tone: 'warn',
        sub: 'Прежде чем вносить изменения заново, сохраните нужные значения отдельно.',
        actions: [{ label: 'Открыть свежую версию', run: ctx.reload }] });
      el.prepend(conflict);
      conflict.scrollIntoView({ block: 'nearest' });
      return true;
    },
    read() {
      const body = { version: project.version, customer: customer.value.trim(), lines: [] };
      try { body.companies = companies(); }
      catch (e) {
        parties.open = true;
        result.replaceChildren(hint(e.message, 'danger'));
        result.scrollIntoView({ block: 'center' });
        return { errors: { companies: e.message } };
      }
      for (const company of body.companies) {
        const editor = templates.get(company.companyId);
        try { company.template = editor.read(); }
        catch (e) {
          parties.open = true;
          editor.reveal(e.message);
          return { errors: { companies: e.message } };
        }
      }
      for (const [i, line] of lines.entries()) {
        try { body.lines.push(lineBody(line)); }
        catch (e) { table.reveal(i, e.message); return { errors: { lines: e.message } }; }
      }
      if (hasApprovals && projectReview(project, body).matches(project)) {
        const message = 'Изменений нет. Согласования сохранены. Нажмите «Отмена», чтобы вернуться к проекту.';
        notice.replaceChildren(warning, hint(message));
        notice.scrollIntoView({ block: 'nearest' });
        return { errors: { project: message } };
      }
      return { values: body };
    },
  };
}
