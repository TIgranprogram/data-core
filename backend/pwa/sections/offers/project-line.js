import { api, apiBlob } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { money } from '../../core/format.js';
import { actions, badge, buildForm, button, clamp, errText, hint, posPic, row, scroll, searchBox, section, stack } from '../../ui/kit/index.js';
import { amountOf, estimatedPrice, lineBody } from './project-model.js';

// Только при раскрытии. URL из пакета не используем в браузере.
export function projectImage(project, index) {
  if (!project.lines[index].image) return posPic(null);
  const photo = h('div', null, hint('Загружаю фото…'));
  async function load() {
    try {
      const { blob } = await apiBlob('/offers/projects/' + project.id + '/images/' + index);
      const reader = new FileReader();
      reader.onload = () => photo.replaceChildren(posPic({ url: reader.result }));
      reader.onerror = failed;
      reader.readAsDataURL(blob);
    } catch { failed(); }
  }
  function failed() {
    photo.replaceChildren(button({ label: 'Загрузить фото повторно', size: 'S', onClick: load }));
  }
  load();
  return photo;
}

function productMatch(line, onChange) {
  const chosen = stack(), choices = stack();
  let active = line.productId ? { id: line.productId, sku: line.article, name: line.candidates?.find(c => c.id === line.productId)?.name || line.name } : null;
  let seq = 0;
  const search = searchBox({ label: 'Поиск изделия', placeholder: 'Название или артикул в каталоге', onSearch: async (q) => {
    const key = ++seq;
    if (!q) { suggest(line.candidates || []); return; }
    choices.replaceChildren(hint('Ищу в каталоге…'));
    try {
      const { items } = await api('/showcase', { query: { search: q, limit: 12 } });
      if (key === seq && search.input.value.trim() === q) suggest(items, true);
    } catch (e) { if (key === seq) choices.replaceChildren(hint(errText(e), 'danger')); }
  } });
  search.input.addEventListener('input', () => { seq++; choices.replaceChildren(); });
  function choose(candidate) {
    active = candidate;
    search.clear();
    paint();
    onChange(active?.id || null, active?.sku);
  }
  function paint() {
    chosen.replaceChildren(active ? row({
      title: active.name, wrap: true, meta: clamp('Артикул в каталоге · ' + (active.sku || 'не указан')),
      action: button({ label: 'Снять привязку', size: 'S', onClick: () => choose(null) }),
    }) : hint('Сопоставьте строку с изделием из каталога.', 'warn'));
    suggest(line.candidates || []);
  }
  function suggest(items, searched = false) {
    const rows = items.filter(p => p.id && p.id !== active?.id).map(p => row({
      title: p.name, wrap: true, meta: clamp(p.sku || 'Без артикула'),
      action: button({ label: 'Выбрать', disabled: !p.sku, title: 'Выбрать ' + (p.sku || p.name), size: 'S', onClick: () => choose(p) }),
    }));
    choices.replaceChildren(...(rows.length ? [hint(searched ? 'Результаты поиска' : 'Возможные совпадения'), scroll(...rows)]
      : searched ? [hint('Других совпадений нет. Уточните название или артикул.')] : []));
  }
  paint();
  return stack(!line.productId && line.article ? hint(clamp('Артикул из пакета · ' + line.article)) : null, chosen, search.el, choices);
}

const fields = [
  { key: 'name', label: 'Название', wide: true, required: true, max: 300 },
  { key: 'description', label: 'Характеристики', type: 'textarea', wide: true, max: 1000, rows: 4 },
  { key: 'quantity', label: 'Количество', type: 'number', required: true },
  { key: 'unit', label: 'Единица', required: true, max: 20 },
  { key: 'basePrice', label: 'Базовая цена, ₽', type: 'number' },
  { key: 'markupPct', label: 'Наценка строки, %', type: 'number' },
  { key: 'priceSource', label: 'Источник цены', max: 300 },
  { key: 'priceUrl', label: 'Ссылка на цену', max: 2048 },
  { key: 'review', label: 'Замечание к строке', type: 'textarea', wide: true, rows: 2, max: 1000 },
];

export function lineSection(project, index, line, update) {
  const host = stack();
  const status = h('span');
  const label = h('span');
  const panel = section({ title: label, plain: true, sub: 'Строка ' + (index + 1) + ' · ' + line.sourceKey,
    side: status, body: host });
  const errors = stack(), calc = stack();
  function show(sku) {
    label.textContent = '№ ' + line.sourceNo + ' · ' + line.name;
    const result = lineBodySafe();
    status.replaceChildren(badge(sku ? (sku.length > 18 ? 'Привязано' : sku) : 'Без кода', sku ? 'ok' : 'warn'));
    const estimate = !!result && estimatedPrice(result);
    panel.querySelector('summary').classList.toggle('g-note-warn', estimate);
    if (estimate) status.prepend(badge('Цена по аналогу', 'warn'), ' ');
    const amount = result && amountOf(result);
    calc.replaceChildren(hint(amount ? 'До наценки фирмы · ' + money(amount.price) + ' за единицу · ' + money(amount.sum) : 'Цена не рассчитана'));
  }
  function lineBodySafe() {
    try { return lineBody(line); } catch { return null; }
  }
  let code = line.productId ? line.article : '';
  show(code);
  function open() {
    if (host.childElementCount) return;
    const form = buildForm(fields, line);
    const checks = stack(...line.issues.map(message => hint(message, 'warn')));
    const changed = () => {
      checks.replaceChildren(hint('Проверка обновится после сохранения.'));
      errors.replaceChildren();
      show(code);
      update();
    };
    const match = productMatch(line, (id, sku) => {
      line.productId = id;
      code = sku;
      changed();
    });
    form.el.addEventListener('input', () => {
      for (const f of fields) line[f.key] = form.get(f.key);
      changed();
    });
    host.append(actions(projectImage(project, index), checks), match, form.el, calc, errors);
  }
  panel.addEventListener('toggle', () => { if (panel.open) open(); });
  return { panel, reveal: (error) => {
    panel.open = true;
    open();
    if (error) errors.replaceChildren(hint(error, 'danger'));
    requestAnimationFrame(() => (error ? errors : panel).scrollIntoView({ block: error ? 'nearest' : 'start' }));
  } };
}
