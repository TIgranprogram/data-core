import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { assemble, checkVersion, editableRows, readRows, selectedRows, sourceRows, usesBuilder, versionOf, type Fields, type Reference } from './builder-model';

describe('C344 · состав конструктора', () => {
  const oid = () => new Types.ObjectId();
  const part = { _id: oid(), name: 'Метизы', qty: 100, checked: true };
  const second = { _id: oid(), name: 'Основание', qty: 1 };
  const parts = [part, second];
  const bolt = oid(), alt = oid();
  const original = {
    _id: oid(), lineType: 'material', refId: bolt, quantity: 0.3, sourceCode: 'В-5', notes: 'Резьба слева', sortOrder: 17,
    placements: [{ partRowId: part._id, quantity: 0.1, alternativeIds: [alt] }, { partRowId: second._id, quantity: 0.2, alternativeIds: [] }],
  };
  const metadata = { _id: oid(), lineType: 'crm', sourcePosition: 'А' };
  const source = { _id: oid(), parts, composition: [original, metadata] };
  const rows = editableRows(source);
  const reference = (id: Types.ObjectId): Reference => ({ refId: String(id), name: 'Болт', article: 'М8', unit: 'шт', raw: false, materialKind: 'fastener' });
  const refs = new Map([bolt, alt].map(id => ['material:' + id, reference(id)]));
  const choice = { key: rows[0].key, refId: String(alt) };

  it('флаг карточки учитывает размещения, старые составы остаются доступны в обычном редакторе', () => {
    expect(usesBuilder(source)).toBe(true);
    expect(usesBuilder({ composition: [{ ...original, placements: undefined }] })).toBe(false);
    expect(usesBuilder({ parts })).toBe(false);
  });

  it('складывает доли по местам, сохраняет идентификатор, метаданные, неизвестные строки и не умножает на qty части', () => {
    const next = assemble(source, parts, rows, refs);
    expect(next.composition).toMatchObject([original, metadata]);
    expect(next.parts).toEqual(parts);
    expect(next.composition[0].quantity).toBe(0.3);
    expect(editableRows({ ...source, ...next })).toMatchObject(rows);
  });
  it('защищает место работы даже когда та же позиция остаётся в другой части', () => {
    const linked = { ...source, workTypes: [{ lineId: original._id, partRowId: part._id }] };
    expect(() => assemble(linked, parts, rows.slice(1), refs)).toThrow(ConflictException);
    expect(() => assemble(linked, parts, [{ ...rows[0], partId: '' }, rows[1]], refs)).toThrow(ConflictException);
    expect(assemble(linked, parts, [rows[0]], refs).composition[0].quantity).toBe(0.1);
  });
  it('разделение при выборе оставляет старую строку за прежним товаром', () => {
    const changed = selectedRows([choice], rows);
    const next = assemble(source, parts, changed, refs);
    const linked = next.composition.find(l => String(l.refId) === String(alt))!;
    expect(linked).toMatchObject({ quantity: 0.1, placements: [{ partRowId: part._id, alternativeIds: [bolt] }] });
    expect(linked._id).not.toEqual(original._id);
    expect(next.composition.find(l => String(l.refId) === String(bolt))).toMatchObject({ _id: original._id, quantity: 0.2 });
    const split = { ...source, ...next };
    const splitRows = editableRows(split);
    const reverse = selectedRows([{ key: splitRows[0].key, refId: String(bolt) }], splitRows);
    expect(assemble(split, parts, reverse, refs).composition).toMatchObject([original, metadata]);
    expect(source.composition[0]).toEqual(original);
  });
  it('не объединяет разные исходные строки по совпадению выбранной ссылки', () => {
    const existing = { ...original, refId: alt, _id: oid(), notes: 'Другой шаг' };
    expect(() => assemble({ ...source, composition: [original, existing] }, parts, selectedRows([choice], rows), refs)).toThrow(ConflictException);
  });
  it('при утрате части или неоднозначной старой ссылке останавливает запись', () => {
    expect(() => editableRows({ ...source, parts: [part] })).toThrow(ConflictException);
    const legacy = { ...source, parts: parts.map(p => ({ ...p, lineId: original._id })), composition: [{ ...original, placements: undefined }] };
    expect(sourceRows(legacy).rows[0].partId).toBe('');
    expect(() => editableRows(legacy)).toThrow(ConflictException);
  });
  it('не удаляет строку с работами, не перепривязывает работу к другой части', () => {
    const linked = { ...source, workTypes: [{ lineId: original._id, partRowId: part._id }] };
    expect(() => assemble(linked, parts, [], refs)).toThrow(ConflictException);
    expect(() => assemble(linked, parts, selectedRows([choice], rows), refs)).toThrow(ConflictException);
  });
  it('отвергает запрещённый выбор, повтор, подмену типа, лишние поля и дроби мельче 0,000001', () => {
    for (const choices of [[], [choice, choice], [{ ...choice, key: rows[1].key }], [{ ...choice, quantity: 2 }]]) {
      expect(() => selectedRows(choices, rows)).toThrow(BadRequestException);
    }
    const input = { key: rows[0].key, refId: String(bolt), partId: '', lineType: 'material', quantity: 0.000001, alternatives: [] };
    const read = (patch: Fields) => readRows([{ ...input, ...patch }], rows, new Map());
    expect(read({})[0].quantity).toBe(0.000001);
    for (const patch of [{ quantity: 1e-7 }, { quantity: -1 }, { lineType: 'module' }, { notes: 'Изменить' }]) {
      expect(() => read(patch)).toThrow(BadRequestException);
    }
  });
  it('не разрешает замену сырьём, материалом иного вида или с другой единицей', () => {
    for (const patch of [{ raw: true }, { unit: 'м' }, { materialKind: 'part' }]) {
      const bad = new Map(refs).set('material:' + alt, { ...reference(alt), ...patch });
      expect(() => assemble(source, parts, rows, bad)).toThrow(BadRequestException);
    }
  });
  it('запись по старому снимку невозможна и при совпадающем updatedAt', () => {
    const version = versionOf(source);
    expect(() => checkVersion({ ...source, workTypes: [{ lineId: original._id }] }, version)).toThrow(ConflictException);
    expect(() => checkVersion({ ...source, __v: 1 }, version)).toThrow(ConflictException);
  });
  it('старые модули без composition получают повторяемый ключ до первой записи', () => {
    const doc = { _id: oid(), productModuleIds: [oid()], composition: [] };
    expect(editableRows(doc)).toEqual(editableRows(doc));
    expect(editableRows(doc)[0]).toMatchObject({ lineType: 'module', refId: String(doc.productModuleIds[0]), quantity: 1 });
  });
});
