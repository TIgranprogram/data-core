import { catalogueStockList } from '../core/stock-list.js';

export const PIPE_SHAPES = ['Квадратная труба', 'Прямоугольная труба', 'Круглая труба', 'Труба ВГП'];
const [square, rectangle, round, vgp] = PIPE_SHAPES;
const parseNumber = text => Number(String(text).replace(',', '.'));
const labelNumber = n => String(n).replace('.', ',');
const matches = (v, s) => String(v ?? '').toLowerCase().includes(s);

export function pipeSize(value) {
  const clean = String(value || '').trim().replace(/^труба\s+(?:(?:профильная|круглая|квадратная|прямоугольная)\s+)?/iu, '')
    .replace(/\s*мм$/iu, '').replace(/\s*[xх×*]\s*/giu, '×');
  const m = /^(?:(ВГП\s*(?:Ду)?|Ду|DN|[ØФ⌀])\s*)?(\d+(?:[.,]\d+)?)×(\d+(?:[.,]\d+)?)(?:×(\d+(?:[.,]\d+)?))?$/iu.exec(clean);
  if (!m) return null;
  const [a,b,c] = m.slice(2).map(parseNumber);
  if (!(a > 0 && b > 0) || (m[4] && !(c > 0))) return null;
  if (!m[1] && c) return { shape: a === b ? square : rectangle, profileWidth: a, profileHeight: b, thickness: c };
  if (!m[1] || c) return null;
  if (/^(ВГП|Ду|DN)/iu.test(m[1])) return { shape: vgp, thickness: b };
  return { shape: round, diameterMm: a, thickness: b };
}

export function currentPipeShape(r) {
  if (PIPE_SHAPES.includes(r.typeName)) return r.typeName;
  if (matches(r.categoryName, 'вгп') || matches(r.name, 'вгп')) return vgp;
  const d = r.dims || {};
  if (d.width && d.height) return d.width === d.height ? square : rectangle;
  if (d.diameter) return round;
  return pipeSize(r.assortment)?.shape || (matches(r.categoryName, 'кругл') ? round : r.typeName || '');
}

const profileShape = s => s === square || s === rectangle;
function fromAxes(shape, get) {
  const sizes = profileShape(shape) ? [get('profileWidth'), get('profileHeight'), get('thickness')]
    : shape === round ? [get('diameterMm'), get('thickness')] : [];
  if (!sizes.length || sizes.some(n => !(parseNumber(n) > 0))) return '';
  return (shape === round ? 'Ø' : '') + sizes.map(n => labelNumber(parseNumber(n))).join('×');
}

export function pipeSizes(rows) {
  return rows.flatMap(r => {
    if (r.metal !== 'pipe' || r.sectionProfile?.state === 'conflict') return [];
    if (pipeSize(r.assortment)) return [r.assortment];
    if (pipeSize(r.sectionProfile?.label)) return [r.sectionProfile.label];
    return [];
  });
}

/** Варианты склада подгружаются только при первом открытии сортамента. */
export function pipeSizeOptions(names) {
  let loaded = [];
  return {
    load: async () => { loaded = pipeSizes(await catalogueStockList()); return []; },
    options(get) {
      const shape = get('pipeShape');
      const values = [...new Set([...names, ...loaded, get('assortment')].filter(value => {
        const size = pipeSize(value); return size && (!PIPE_SHAPES.includes(shape) || size.shape === shape);
      }))];
      return values.sort((a,b) => a.localeCompare(b, 'ru', { numeric: true }));
    },
  };
}

export function mountPipeFields(f, categories, apply) {
  let syncing = false;
  const set = (key, v) => { if (String(f.get(key) || '') !== String(v ?? '')) f.set(key, v); };
  function edit(fn) { if (syncing) return; syncing = true; try { fn(); } finally { syncing = false; } }
  function selectShape(shape) {
    if (!PIPE_SHAPES.includes(shape)) return;
    const cat = String(f.get('categoryName') || '');
    const exact = categories.find(c => c.name.toLowerCase() === shape.toLowerCase());
    const family = categories.find(c => profileShape(shape) ? /профильн.*труб|труб.*профильн/iu.test(c.name) : /кругл.*труб|труб.*кругл/iu.test(c.name));
    const compatible = profileShape(shape) ? /профильн.*труб|труб.*профильн/iu.test(cat) : /кругл.*труб|труб.*кругл/iu.test(cat);
    const target = family || exact;
    if (!compatible && target) set('categoryName', target.name);
    else if (!cat) return;
    if (profileShape(shape)) {
      set('diameterMm', '');
      if (shape === square && f.get('profileWidth')) set('profileHeight', f.get('profileWidth'));
    } else { set('profileWidth',''); set('profileHeight',''); }
    apply();
  }
  f.on('pipeShape', () => edit(() => {
    const shape = f.get('pipeShape'); selectShape(shape);
    if (pipeSize(f.get('assortment'))?.shape !== shape) set('assortment', fromAxes(shape,f.get));
  }));
  f.on('assortment', () => edit(() => {
    if (!/труб/iu.test(f.get('categoryName'))) return;
    const size = pipeSize(f.get('assortment'));
    if (!size) return;
    set('pipeShape',size.shape); selectShape(size.shape);
    for(const [key,value] of Object.entries(size)) if(key !== 'shape') set(key,value);
  }));
  for (const key of ['profileWidth','profileHeight','diameterMm','thickness']) f.on(key, () => edit(() => {
    const shape=f.get('pipeShape');
    if (!PIPE_SHAPES.includes(shape) || !/труб/iu.test(f.get('categoryName'))) return;
    if(shape===square && (key==='profileWidth'||key==='profileHeight')) set(key==='profileWidth'?'profileHeight':'profileWidth',f.get(key));
    const size=fromAxes(shape,f.get);
    if(size) set('assortment',size);
  }));
}
