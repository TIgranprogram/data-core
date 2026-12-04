import { dimsOf, metalKind } from '../stock/metal';
import { sectionProfile } from '../stock/stock-dimensions';

export const pipeSource = (name: string) => metalKind(name) === 'pipe';
const names = { square: 'Квадратная труба', rect: 'Прямоугольная труба', round: 'Круглая труба', vgp: 'Труба ВГП', profile: 'Труба с неуточнённым сечением' };

interface Material { name?: string; materialGrade?: string; dimensions?: unknown; assortment?: string }

export function catalogPipeGroup(category: string, material: Material, offerName = '') {
  const name = [material.name, offerName].filter(Boolean).join(' ');
  const size = name.match(/\d+(?:[.,]\d+)?(?:\s*[xх×*]\s*\d+(?:[.,]\d+)?){2}/iu)?.[0];
  const profile = sectionProfile({ metal: 'pipe', dims: dimsOf(material.dimensions), assortment: material.assortment || size });
  let shape: keyof typeof names = 'profile';
  if (/вгп/iu.test(category + ' ' + name)) shape = 'vgp';
  else if (profile?.state !== 'conflict') {
    if (profile?.widthMm && profile.heightMm) shape = profile.widthMm === profile.heightMm ? 'square' : 'rect';
    else if (profile?.shape === 'round' || /кругл/iu.test(category)) shape = 'round';
    else if (/квадратн/iu.test(category + ' ' + name)) shape = 'square';
    else if (/прямоугольн/iu.test(category + ' ' + name)) shape = 'rect';
  }
  const stainless = /нерж|stainless|\baisi\s*[- ]?[234]\d\d|\d{1,2}х\d{2}н\d/iu.test(material.materialGrade || [category, name, material.assortment].join(' '));
  return { id: 'pipe:' + shape + (stainless ? ':stainless' : ''), name: names[shape] + (stainless ? ' · Нержавеющая сталь' : '') };
}
