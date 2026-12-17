import { Types } from 'mongoose';
import { selectionHash } from './builder-variant';
import { cloneDoc } from './showcase-clone';

describe('C344 · повтор выбора варианта', () => {
  const partRowId = new Types.ObjectId();
  const refId = new Types.ObjectId();
  const make = () => {
    const lineId = new Types.ObjectId();
    return {
      _id: new Types.ObjectId(), name: 'Скамья',
      composition: [{ _id: lineId, lineType: 'material', refId, quantity: 3,
        placements: [{ partRowId, quantity: 3, alternativeIds: ['a', 'b'] }] }],
      parts: [{ _id: partRowId, name: 'Каркас', lineId, checked: true, checkedAt: new Date() }],
      workTypes: [{ partRowId, lineId, checked: true, hours: 2 }],
    };
  };
  it('новый id строки и перестановка замен не создают ещё один вариант', () => {
    const a = make(), b = make();
    b.composition[0].placements[0].alternativeIds.reverse();
    expect(selectionHash(a)).toBe(selectionHash(b));
    b.composition[0].placements[0].quantity++;
    expect(selectionHash(a)).not.toBe(selectionHash(b));
  });
  it('значимы и место ссылки, и конкретное исполнение, и маршрут', () => {
    const hash = selectionHash(make());
    const b = make(); b.composition[0].refId = new Types.ObjectId();
    expect(selectionHash(b)).not.toBe(hash);
    const c = make(); c.workTypes[0].hours++;
    expect(selectionHash(c)).not.toBe(hash);
    const d = make(); d.composition[0].placements[0].partRowId = new Types.ObjectId();
    expect(selectionHash(d)).not.toBe(hash);
  });
  it('при копировании связи локальные, без отметок о проведённых проверках', () => {
    const a = make();
    const clone = cloneDoc(a, '001');
    expect(clone.parts).toEqual([{ _id: partRowId, name: 'Каркас', lineId: a.composition[0]._id, checked: false }]);
    expect(clone.workTypes).toEqual([{ ...a.workTypes[0], checked: false }]);
    expect(a.parts[0].checked).toBe(true);
  });
});
