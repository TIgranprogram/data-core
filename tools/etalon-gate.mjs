import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const app = 'backend/pwa/';
const inApp = (file, re, why) => ({ file: app + file, re, why });

/** Для участка: имя эталона, входы от корня и точечные запреты/обязательные вызовы. */
export const ETALON_GATES = {
  docs: {
    etalon: 'Книжка паспорта',
    entries: [
      'docs.js', 'passports.js', 'products.js', 'products/card-blocks.js', 'products/fill-block.js',
      'order-line-passports.js', 'order-passport-plan.js', 'passports/funnel/index.js', 'passports/funnel/open.js',
      'passports/models.js', 'passports/open-book.js', 'passports/book-editor.js',
    ].map(file => app + 'sections/' + file),
    forbid: [
      { re: /passportFill\s*\(/, why: 'возвращена старая анкета passportFill' },
      { re: /passportWizard\s*\(/, why: 'возвращён wizard на карточке' },
      { re: /openPassportTemplate[\s\S]{0,200}doctpl/, why: 'шаблон ведёт в старую форму doctpl' },
      { re: /of:\s*['"]passports['"]\s*,\s*new:\s*['"]1['"]/, why: 'создание ведёт в старую форму of=passports' },
      { re: /fieldPencil\s*\(/, why: 'возвращён карандаш на карточке' },
      inApp('sections/passports/funnel/index.js', /import\s*\{[^}]*passportFill|passportFill\s*\(/, 'воронка импортирует или вызывает старую анкету'),
      inApp('sections/order-line-passports.js', /of:\s*['"]passports['"]/, 'позиция заказа ведёт в прежнюю правую форму'),
    ],
    require: [
      inApp('sections/passports/open-book.js', /export async function openBookForProduct/, 'нет единого открытия книжки для изделия'),
      inApp('sections/passports/book-editor.js', /export async function openBookEditor/, 'нет открытия редактора книжки'),
      inApp('sections/passports/funnel/index.js', /openBookForProduct/, 'из воронки не открывается книжка изделия'),
      inApp('sections/products.js', /Шаблон паспорта/, 'пропала команда «Шаблон паспорта»'),
      inApp('sections/products.js', /openBookEditor|openBookForProduct|openPassportTemplate/, 'команда изделия не ведёт в книжку'),
      inApp('sections/docs.js', /openBookForProduct|\.\.\.passports\.card/, 'документация не использует книжку или карточку паспорта'),
      inApp('sections/passports.js', /openBookEditor/, 'из архива не открывается книжка экземпляра'),
      inApp('sections/order-line-passports.js', /openBookEditor/, 'из позиции заказа не открывается книжка'),
    ],
  },
  salesorders: {
    etalon: 'Карточка заказа C119',
    entries: [app + 'main.js', app + 'sections/salesorders.js'],
    // До C119 (7e09da5b^): tabs внутри orderCard делили заказ на четыре вкладки.
    forbid: [inApp('sections/salesorders.js', /^const orderCard\s*=\s*screenCard\(\{(?:\r?\n(?!\}\);)[^\r\n]*)*?\r?\n[ \t]+tabs\s*:/m,
      'вернулись старые вкладки в карточке производственного заказа')],
    require: [
      inApp('main.js', /\bsalesorders\s*:\s*\[\s*\(\)\s*=>\s*import\(['"]\.\/sections\/salesorders\.js['"]\)/,
        'маршрут заказов не загружает принятый модуль'),
      inApp('sections/salesorders.js', /import\s*\{\s*screenCard\s*\}\s*from\s*['"]\.\.\/ui\/kit\/screens\/card\.js['"]/,
        'карточка не использует общий screenCard'),
      inApp('sections/salesorders.js', /^const orderCard\s*=\s*screenCard\s*\(/m, 'заказ не собирается через screenCard'),
      inApp('sections/salesorders.js', /^export const salesorders\s*=\s*\{[\s\S]*?^  card:\s*orderCard\b/m, 'маршрут заказа не открывает карточку screenCard'),
    ],
  },
  stock: {
    etalon: 'Входы склада C240 и таблицы C242',
    entries: ['main.js', 'sections/stock.js', 'sections/pipe-grid.js', 'sections/sheet-grid.js', 'sections/wood-grid.js'].map(file => app + file),
    // До C240 общий маршрутизатор монтировал трубу/лист без readOnly.
    forbid: [inApp('main.js', /\bFN\.mount(?:Pipe|Sheet)Grid\s*\(\s*\)/, 'складская сетка открывается без режима чтения')],
    require: [
      inApp('main.js', /\bstock\s*:\s*\[\s*\(\)\s*=>\s*import\(['"]\.\/sections\/stock\.js['"]\)/, 'маршрут склада не загружает принятый модуль'),
      inApp('main.js', /stockScreenAccess\s*\(\s*session\s*,\s*params\.view\s*\)/, 'разрешение дополнительного экрана не берётся из общей проверки'),
      inApp('main.js', /\bFN\.mountPipeGrid\(\{\s*readOnly:\s*stockAccess\.readOnly\s*\}\)/, 'вход труб не передаёт режим чтения'),
      inApp('main.js', /\bFN\.mountSheetGrid\(\{\s*readOnly:\s*stockAccess\.readOnly\s*\}\)/, 'вход листов не передаёт режим чтения'),
      inApp('sections/pipe-grid.js', /\bmountStockWorktable\(['"]pipe['"]\s*,\s*options\)/, 'вход труб не использует общую рабочую сетку'),
      inApp('sections/sheet-grid.js', /\bmountStockWorktable\(['"]sheet['"]\s*,\s*options\)/, 'вход листов не использует общую рабочую сетку'),
      inApp('sections/stock.js', /\bcolumnsFor:\s*[^\r\n]*\bstockTableColumns\s*\(/, 'обычный список не берёт колонки общей таблицы склада'),
      inApp('main.js', /\bisWood\)\s*list\s*=\s*FN\.mountWoodGrid\s*\(/, 'фактический вход деревообработки не использует рабочий модуль'),
      inApp('sections/wood-grid.js', /import\s*\{[^}]*\btable\b[^}]*\}\s*from\s*['"]\.\.\/ui\/kit\/index\.js['"]/,
        'деревообработка не использует таблицу kit'),
      inApp('sections/wood-grid.js', /\btable\s*\(\s*\{/, 'таблица kit не монтируется в деревообработке'),
    ],
  },
};

export function checkEtalon(root, { etalon, entries, forbid = [], require: required = [] }) {
  const findings = [];
  const sources = new Map();
  const report = (file, why) => findings.push(`${etalon} · ${file} — ${why}`);
  for (const file of entries) {
    try { sources.set(file, readFileSync(join(root, file), 'utf8')); }
    catch (error) { report(file, error.code === 'ENOENT' ? 'нет файла входа' : 'файл входа не удалось прочитать'); }
  }
  for (const { file, re, why } of required) {
    if (!entries.includes(file)) report(file, 'обязательное условие задано вне списка входов');
    else if (sources.has(file) && !new RegExp(re).test(sources.get(file))) report(file, why);
  }
  for (const { file, re, why } of forbid) {
    if (file && !entries.includes(file)) report(file, 'запрет задан вне списка входов');
    for (const [entry, source] of sources) {
      if ((!file || file === entry) && new RegExp(re).test(source)) report(entry, why);
    }
  }
  return findings;
}
