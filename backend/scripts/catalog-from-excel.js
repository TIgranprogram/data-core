#!/usr/bin/env node
/**
 * Сверка справочника и классификации изделий по исходному Excel. Запускает агент доступа.
 * node backend/scripts/catalog-from-excel.js prod [--apply --out журнал.json] [--create-all]
 * По умолчанию отсутствующие артикулы попадают в отчёт, --create-all разрешает создать черновики.
 * Перегенерация снимка Excel: python backend/scripts/export-product-catalog.py [каталог.xlsx].
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const key = (v) => String(v ?? '').trim();
const index = (rows, field) => {
  const result = new Map();
  for (const row of rows) {
    const value = key(row[field]);
    if (!value) continue;
    if (!result.has(value)) result.set(value, []);
    result.get(value).push(row);
  }
  return result;
};

function planCatalog(source, categories, sections, groups, products, trash = [], create = false) {
  const plan = { sections: [], groups: [], moves: [], missing: [], creates: [], conflicts: [] };
  const sectionsByName = index(sections, 'name');
  const bySku = index(products, 'sku');
  const deletedBySku = index(trash, 'sku');
  const sourceBySku = index(source, 'sku');
  const ready = new Set();
  for (const name of new Set(categories.map(row => row.type))) {
    if (!sectionsByName.has(name)) plan.sections.push({ name });
  }
  for (const row of categories) {
    const parents = sectionsByName.get(row.type) || [];
    const candidates = groups.filter(g => key(g.groupNo) === row.groupNo || g.name === row.group);
    const group = candidates[0];
    if (parents.length > 1 || candidates.length > 1 || group &&
        (group.name !== row.group || key(group.groupNo) !== row.groupNo || parents[0]?.id !== group.parentId)) {
      plan.conflicts.push({ group: row.group, reason: 'Несовпадение имени, номера или раздела' });
      continue;
    }
    if (!group) plan.groups.push(row);
    ready.add(row.groupNo);
  }
  for (const row of source) {
    const sku = key(row.sku);
    const matches = bySku.get(sku) || [];
    if (!ready.has(row.groupNo)) continue;
    if (!sku || sourceBySku.get(sku)?.length !== 1 || matches.length > 1 || deletedBySku.has(sku)) {
      plan.conflicts.push({ sku, reason: 'Нет уникального живого соответствия или артикул есть в корзине' });
      continue;
    }
    const match = matches[0];
    if (!match) {
      plan.missing.push(sku);
      if (create) plan.creates.push({ name: row.name, sku, type: row.type, group: row.group, status: 'draft' });
      continue;
    }
    if (match.type !== row.type || match.group !== row.group) {
      plan.moves.push({ id: match.id, sku, old: { type: match.type, group: match.group }, next: { type: row.type, group: row.group } });
    }
  }
  return plan;
}

async function main() {
  const [env, ...flags] = process.argv.slice(2);
  const apply = flags.includes('--apply');
  const at = flags.indexOf('--out');
  const out = at >= 0 ? flags[at + 1] : '';
  const create = flags.includes('--create-all');
  if (!['local', 'stand', 'prod'].includes(env) || apply && (!out || out.startsWith('--')) ||
      flags.some((arg, i) => !(at >= 0 && i === at + 1) && !['--apply', '--out', '--create-all', '--no-create'].includes(arg)) ||
      create && flags.includes('--no-create')) throw Error('Проверьте параметры запуска (см. начало скрипта)');
  const { catalogGroups } = await import('../pwa/sections/products/catalog-groups.mjs');
  const source = require('./catalog-excel.json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-excel-'));
  const file = path.join(dir, 'body.json').replaceAll('\\', '/');
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  async function api(method, url, body) {
    if (body) fs.writeFileSync(file, JSON.stringify(body));
    const args = ['deploy/synology/api.sh', env, method, url, ...(body ? [file] : [])];
    for (let i = 0; i < 4; i++) {
      const result = spawnSync(bash, args, { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      if (result.status !== 0) throw Error(`${method} ${url}: ошибка транспорта`);
      const json = JSON.parse(result.stdout);
      if (json.statusCode === 429 && i < 3) { await new Promise(resolve => setTimeout(resolve, 60000)); continue; }
      if (json.error || json.statusCode >= 400) throw Error(`${method} ${url}: ${json.message || json.error}`);
      return json;
    }
  }
  async function list(query) {
    const rows = [];
    for (let page = 1; ; page++) {
      const response = await api('GET', `/api/showcase?status=all&limit=100&page=${page}${query}`);
      if (!Array.isArray(response.items) || !Number.isInteger(response.total)) throw Error('Неверный ответ списка изделий');
      rows.push(...response.items);
      if (rows.length >= response.total) return rows;
      if (!response.items.length) throw Error('Неполный список изделий');
    }
  }
  try {
    const sections = (await api('GET', '/api/dicts/productSections')).items;
    const groups = (await api('GET', '/api/dicts/productGroups')).items;
    const plan = planCatalog(source, catalogGroups, sections, groups, await list(''), await list('&deleted=1'), create);
    console.log(JSON.stringify(plan, null, 2));
    if (!apply) return;
    const log = { sections: [], groups: [], products: [], created: [] };
    fs.writeFileSync(out, JSON.stringify(log), { flag: 'wx' });
    const checkpoint = () => fs.writeFileSync(out, JSON.stringify(log, null, 2));
    for (const section of plan.sections) {
      const saved = await api('POST', '/api/dicts/productSections', section);
      if (!saved.id) throw Error('Создание раздела: в ответе нет id');
      sections.push({ ...section, id: saved.id }); log.sections.push({ ...section, id: saved.id }); checkpoint();
    }
    for (const row of plan.groups) {
      const parentId = sections.find(s => s.name === row.type).id;
      const saved = await api('POST', '/api/dicts/productGroups', { name: row.group, groupNo: row.groupNo, parentId });
      if (!saved.id) throw Error('Создание группы: в ответе нет id');
      log.groups.push({ ...row, id: saved.id }); checkpoint();
    }
    for (const move of plan.moves) {
      const current = await api('GET', '/api/showcase/' + move.id);
      if (key(current.sku) !== move.sku || current.type !== move.old.type || current.group !== move.old.group) throw Error('Карточка изменилась: ' + move.sku);
      await api('PATCH', '/api/showcase/' + move.id, move.next);
      log.products.push(move); checkpoint();
    }
    for (const item of plan.creates) {
      const saved = await api('POST', '/api/showcase', item);
      if (!saved.id) throw Error('Создание изделия: в ответе нет id');
      log.created.push({ sku: item.sku, id: saved.id }); checkpoint();
    }
  } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(dir); }
}
module.exports = { planCatalog };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
