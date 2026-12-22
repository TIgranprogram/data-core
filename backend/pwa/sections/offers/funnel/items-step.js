import { money, parseNum } from '../../../core/format.js';
import { button, hint, iconButton, qtyInput, row, searchBox, section, select, stack, textInput } from '../../../ui/kit/index.js';
import { findProducts } from './api.js';

/**
 * Шаг 2 «Изделия» (поиск, добавить, количество) и шаг 3 «Цвет и размер» — только у изделий, где вариантов несколько.
 * Изделие без вариантов: цвет и размер не спрашиваем, берём единственный. Цена — из прошлого КП заказчика, иначе из каталога.
 *   itemsStep(S, { onChange, onDone }) → { el, variants() → узел|null }
 */
const many = (a) => Array.isArray(a) && a.length > 1;

export function offerProductSearch(onPick) {
  const found = stack();
  const sb = searchBox({ label: 'Поиск по каталогу', placeholder: 'Название или артикул изделия', minLength: 2, onSearch: async (q) => {
    if (q.trim().length < 2) { found.replaceChildren(); return; }
    const items = await findProducts(q.trim());
    if (sb.input.value.trim() !== q.trim()) return;
    found.replaceChildren(...(items.length
      ? items.map((p) => row({ title: p.name, meta: [p.sku, p.price ? money(p.price) : 'без цены'].filter(Boolean).join(' · '), onClick: () => { sb.clear(); onPick(p); } }))
      : [hint('Ничего не найдено — уточните название или артикул.')]));
  } });

  return stack(sb.el, found);
}

export function itemsStep(S, { onChange, onDone }) {
  const list = stack();
  const picker = offerProductSearch(add);

  function add(p) {
    const ex = S.lines.find((l) => l.id === p.id);
    if (ex) ex.qty += 1;
    else {
      const colors = Array.isArray(p.colors) ? p.colors.filter(Boolean) : [];
      const sizes = Array.isArray(p.sizes) ? p.sizes.filter(Boolean) : [];
      const price = Number(S.prices?.get(String(p.id)) ?? p.price) || 0;
      S.lines.push({
        catalogPrice: Number(p.price) || 0, askPrice: !(price > 0), // цены нет ни в прошлом КП, ни в каталоге — спрашиваем здесь, одна на все фирмы пакета
        id: p.id, sku: p.sku, name: p.name, unit: p.unit || 'шт', qty: 1, price,
        colors, sizes, color: p.color || colors[0] || '', size: p.size || sizes[0] || '',
        photoUrl: p.photo?.thumb || p.photo?.url || '', description: String(p.description || '').trim(),
      });
    }
    paint(); onChange();
  }

  const warn = hint('', 'danger');
  const empty = hint('Найдите изделие по названию или артикулу и нажмите на него.');
  warn.hidden = true;
  const done = button({ label: 'Дальше', kind: 'primary', onClick: () => { if (S.lines.some((l) => !(l.qty > 0))) { warn.textContent = 'Укажите количество больше нуля.'; warn.hidden = false; return; } onDone(); } });
  const fields = new Map();
  function track(line, key, control) {
    if (control.input) fields.set(control.input, { line, key });
    return control;
  }
  function paint() {
    // Ответ с ценой может прийти во время ввода количества или ручной цены.
    const active = list.ownerDocument?.activeElement;
    const field = fields.get(active);
    const selection = field && [active.selectionStart, active.selectionEnd];
    fields.clear();
    list.replaceChildren(...S.lines.flatMap((l) => [row({
      title: l.name, meta: [l.sku, l.askPrice ? '' : money(l.price)].filter(Boolean).join(' · '), wrap: true,
      side: [
        track(l, 'qty', qtyInput({ value: String(l.qty), label: `Количество: ${l.name}`, onInput: (n) => { l.qty = n > 0 ? n : 0; onChange(); } })),
        iconButton({ icon: '×', label: `Убрать: ${l.name}`, size: 'S', onClick: () => { S.lines = S.lines.filter((x) => x !== l); paint(); onChange(); } }),
      ],
    }), l.askPrice ? track(l, 'price', textInput({
      label: `Цена за единицу, ₽ — ${l.name}`, value: l.price > 0 ? String(l.price) : '', inputmode: 'decimal',
      hint: 'Цены в каталоге нет. Впишите — подставится в КП всех фирм.',
      onInput: (v) => { const n = parseNum(v); l.manualPrice = true; l.price = n > 0 ? n : 0; onChange(); },
    })).el : null].filter(Boolean)));
    if (field) {
      for (const [input, current] of fields) {
        if (field.line !== current.line || field.key !== current.key) continue;
        input.value = active.value;
        input.focus({ preventScroll: true });
        input.setSelectionRange(...selection);
      }
    }
    done.hidden = !S.lines.length; empty.hidden = !!S.lines.length; warn.hidden = true;
  }
  const el = section({ title: 'Изделия', open: true, tone: 'main', body: [stack(picker, empty, list, warn, done)] });
  paint();

  /** Шаг 3: строки, у которых несколько цветов или размеров. Нет таких — null, шаг пропущен. */
  function variants() {
    const need = S.lines.filter((l) => many(l.colors) || many(l.sizes));
    if (!need.length) return null;
    return section({ title: 'Цвет и размер', open: true, tone: 'main', body: [stack(...need.map((l) => stack(
      row({ title: l.name }),
      many(l.colors) ? select({ label: `Цвет: ${l.name}`, options: l.colors.map((c) => [c, c]), value: l.color, onChange: (v) => { l.color = v; } }) : null,
      many(l.sizes) ? select({ label: `Размер: ${l.name}`, options: l.sizes.map((c) => [c, c]), value: l.size, onChange: (v) => { l.size = v; } }) : null,
    )))] });
  }
  // При смене заказчика пересчитываем только автоматически выбранные цены.
  function refreshPrices() {
    if (!S.lines.length) return;
    let changed = false;
    for (const line of S.lines) {
      if (line.manualPrice) continue;
      const price = Number(S.prices?.get(String(line.id)) ?? line.catalogPrice) || 0;
      if (price === line.price) continue;
      line.price = price;
      line.askPrice = !(price > 0);
      changed = true;
    }
    if (changed) { paint(); onChange(); }
  }

  return { el, variants, refreshPrices };
}
