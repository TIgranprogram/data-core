import { api, session } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { numberOf, statusOf } from './common.js';
import { assertBookMeasurementWritable, measurementValue } from './book-measurements.js';
import { loadBookTemplate, saveBookTemplate } from './book-template.js';

const format = (n) => String(n).replace('.', ',');
const valid = (n) => typeof n === 'number' && n > 0 && Number.isFinite(n);

export function sectionDimensionDisplay(row, kind, picture) {
  const target = row.sectionDimensionsTarget;
  const photoId = picture?.photoId ?? picture?.photo?.id;
  if (!picture?.url || !photoId || !target || target.kind !== kind || String(target.photoId) !== String(photoId)) return null;
  const pair = row.sectionDimensions;
  return { photoId: String(photoId), pair: pair && String(pair.photoId) === String(photoId)
    && valid(pair.length) && valid(pair.width) ? pair : null };
}

export function sectionDimensionChange(raw, photoId) {
  const [length, width] = JSON.parse(raw);
  if (!String(length).trim() && !String(width).trim()) return null;
  return { length: measurementValue(length), width: measurementValue(width), photoId };
}

export function sameSectionTarget(a, b) {
  return !!a && !!b && String(a.photoId) === String(b.photoId) &&
    a.kind === b.kind && !!a.installationTypeId && String(a.installationTypeId) === String(b.installationTypeId);
}

function samePair(a, b) {
  return !a && !b || !!a && !!b && a.length === b.length && a.width === b.width && String(a.photoId) === String(b.photoId);
}

export function sectionDimensionCaption(ctx, kind, picture) {
  const { r, template } = ctx.S;
  const selection = sectionDimensionDisplay(r, kind, picture);
  if (!selection) return null;
  const { pair, photoId } = selection;
  const { kind: targetKind, installationTypeId } = r.sectionDimensionsTarget;
  const target = { photoId, kind: targetKind, installationTypeId };
  const fromProduct = !template && statusOf(r) === 'draft' && picture.fromProduct === true;
  const editable = !!installationTypeId && ctx.can && !ctx.S.measurementBlock && (template || fromProduct ? session.sees('products') : !!r.productId && !!r.updatedAt);
  if (!pair && !editable) return null;
  const label = pair ? `Д — ${format(pair.length)} мм, Ш — ${format(pair.width)} мм` : 'Указать размеры сечения';
  const view = h('figcaption', { class: 'bk-section-measurements', 'data-measurement': 'sectionDimensions' }, label);
  if (!editable) return view;
  const number = numberOf(r);
  const scope = template || fromProduct ? 'В изделии' : number ? 'Только в паспорте № ' + number : 'Только в черновике';
  return ctx.editable(view, {
    measurement: 'sectionDimensions',
    label: 'Размеры сечения',
    caption: label,
    scope,
    saveLabel: template || fromProduct ? 'Сохранить в изделие' : 'Сохранить',
    pair: true,
    text: JSON.stringify(pair ? [format(pair.length), format(pair.width)] : ['', '']),
    save: async (raw) => {
      const change = sectionDimensionChange(raw, photoId);
      if (samePair(change, pair)) return;
      const request = await assertBookMeasurementWritable(ctx);
      const options = { expected: { sectionDimensionsTarget: target }, signal: request.signal };
      if (template) return ctx.patchTemplate({ sectionDimensions: change }, template.defaults, options);
      if (fromProduct) {
        const source = await loadBookTemplate(r.productId, r.variant, { signal: request.signal });
        request.check();
        if (!ctx.isCurrent()) throw new Error('Книжка уже закрыта. Откройте её заново.');
        if (!sameSectionTarget(source.document.sectionDimensionsTarget, target) ||
            !samePair(source.document.sectionDimensions, pair)) {
          throw new Error('Схема или размеры изменились. Скопируйте свой ввод и заново откройте книжку.');
        }
        return saveBookTemplate(source, { sectionDimensions: change }, source.defaults, options);
      }
      return api('/passports/' + r.id, { method: 'PATCH', signal: request.signal,
        query: statusOf(r) === 'issued' ? { newRevision: 1 } : undefined,
        body: { sectionDimensions: change, expectedSectionDimensionsTarget: target, expectedUpdatedAt: r.updatedAt } });
    },
  });
}
