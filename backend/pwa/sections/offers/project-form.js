import { warnCard } from '../../ui/kit/screens/blocks.js';
import { api, session } from '../../core/api.js';
import { money } from '../../core/format.js';
import { fieldRow, hint, link, readonlyGroup, section, stack, tagPick, textInput } from '../../ui/kit/index.js';
import { lineSection } from './project-line.js';
import { lineBody, percentage, totalOf } from './project-model.js';

export function firmName(project, id) {
  return project.firms?.find(f => f.id === id)?.name || project.companies.find(f => f.companyId === id)?.name || 'Недоступная фирма';
}

export function totals(project, lines, companies) {
  const format = (pct) => {
    const total = totalOf(lines, pct);
    return total === null ? 'Нет цен' : money(total);
  };
  return readonlyGroup({
    title: lines.every(l => l.basePrice != null) ? 'Суммы КП' : 'Суммы по известным ценам',
    rows: [
      ['После наценок строк', format(0)],
      ...companies.map(f => [firmName(project, f.companyId) + ' · ' + f.markupPct + ' %', format(f.markupPct)]),
    ],
  });
}

export async function projectForm(project, ctx) {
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
  const inputs = stack(), result = stack();
  const currentIds = () => JSON.parse(tags.value);
  function companies() {
    const ids = currentIds();
    if (ids.length > 10) throw new Error('В одном пакете может быть до 10 фирм.');
    return ids.map(companyId => ({
      companyId, markupPct: percentage(percentages.get(companyId) ?? 0, 'Наценка для ' + firmName(project, companyId)),
    }));
  }
  function render() {
    try {
      result.replaceChildren(totals(project, lines.map(lineBody), companies()));
    } catch (e) { result.replaceChildren(hint(e.message, 'danger')); }
  }
  function showFirms() {
    inputs.replaceChildren(fieldRow(...currentIds().map(id => textInput({
      label: 'Наценка для ' + firmName(project, id) + ', %', value: percentages.get(id) ?? 0, inputmode: 'decimal',
      onInput: v => { percentages.set(id, v); render(); },
    }).el)));
    render();
  }
  tags.el.addEventListener('change', showFirms);
  showFirms();
  const absent = project.firms.filter(f => !f.hasBlank).map(f => f.name);
  const parties = section({ title: 'Заказчик и фирмы', open: !project.focusKey, tone: 'who', body: stack(
    customer.el, options.length ? tags.el : null, inputs,
    !options.length || absent.length ? hint('Нет бланка КП' + (absent.length ? ' · ' + absent.join(', ') : ''), 'warn') : null,
    !options.length || absent.length ? link({ label: 'Бланки в «Контрагентах»', href: '#partners', target: '_blank' }) : null,
  ) });
  const panels = lines.map((line, i) => lineSection(project, i, line, render));
  const target = lines.findIndex(l => l.sourceKey === project.focusKey);
  const el = stack(parties, result, ...panels.map(x => x.panel));
  if (target >= 0) panels[target].reveal();
  const snapshot = () => JSON.stringify([customer.value, currentIds().map(id => [id, percentages.get(id) ?? 0]), lines]);
  const start = snapshot();
  return {
    el, dirty: () => snapshot() !== start, focus: () => customer.focus(),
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
      catch (e) { parties.open = true; result.scrollIntoView({ block: 'center' }); return { errors: { companies: e.message } }; }
      for (const [i, line] of lines.entries()) {
        try { body.lines.push(lineBody(line)); }
        catch (e) { panels[i].reveal(e.message); return { errors: { lines: e.message } }; }
      }
      return { values: body };
    },
  };
}
