import { Types } from 'mongoose';
import { EMPTY_FACTS, loadReadinessFacts, readinessChecks, readinessWarnings } from './order-readiness';
import { blockers, type Facts } from './order-archive-facts';

describe('готовность заказа', () => {
  const ok = { lines: 3, openDesign: 0, openRequests: 0, activeReservations: 0, issued: 2, workTotal: 0, openWork: 0 };

  it('все пункты выполнены — ready', () => {
    const r = readinessChecks(ok, '21-26', 'abc');
    expect(r.ready).toBe(true);
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(readinessWarnings(r)).toEqual([]);
  });

  it('открытые задачи и заявки — не ready, подсказки на языке менеджера', () => {
    const r = readinessChecks({ ...ok, openDesign: 2, openRequests: 1 }, '21-26', 'abc');
    expect(r.ready).toBe(false);
    expect(readinessWarnings(r)).toEqual(['Проектирование завершено: Не закончено: 2 задач', 'Все заявки получены: Ждём: 1 заявка']);
    expect(r.checks.find((c) => c.key === 'requests')!.href).toBe('#requests?q=21-26');
  });

  it('пункт «Изготовлено» — только если были задания', () => {
    expect(readinessChecks(ok, 'k', 'id').checks.some((c) => c.key === 'made')).toBe(false);
    const r = readinessChecks({ ...ok, workTotal: 2, openWork: 1 }, 'k', 'id');
    expect(r.ready).toBe(false);
    expect(r.checks.find((c) => c.key === 'made')).toMatchObject({ ok: false, hint: 'Ещё в работе: 1 задание' });
    expect(readinessChecks({ ...ok, workTotal: 2 }, 'k', 'id').ready).toBe(true);
  });

  it('C068-1: броней и выдач не было — пункт «не проверено», не зелёный, готовности не мешает', () => {
    const r = readinessChecks({ ...ok, issued: 0 }, 'k', 'id');
    expect(r.checks.find((x) => x.key === 'issued')).toMatchObject({ ok: true, state: 'unknown', label: 'Материалы со склада: не бронировались и не выдавались' });
    expect(r.ready).toBe(true);
    expect(readinessChecks(ok, 'k', 'id').checks.find((x) => x.key === 'issued')!.state).toBeUndefined();
    expect(readinessChecks({ ...ok, issued: 0, activeReservations: 1 }, 'k', 'id').checks.find((x) => x.key === 'issued')).toMatchObject({ ok: false, hint: 'Не выдано: 1 бронь' });
  });

  it('готовый модуль не завершает сборку изделия', () => {
    const result = readinessChecks({ ...ok, workTotal: 1, assemblyPending: 1 }, 'k', 'id');
    expect(result.ready).toBe(false);
    expect(result.checks.find((item) => item.key === 'made')?.hint).toBe('Завершите сборку изделий по позициям: 1');
  });

  it('без позиций — не готов', () => {
    expect(readinessChecks(EMPTY_FACTS, 'k', 'id').ready).toBe(false);
  });

  it('факты считаются агрегацией по группам', async () => {
    const ids = [{ toString: () => 'a' }, { toString: () => 'b' }] as never[];
    const calls: string[] = [];
    const db = { collection: (c: string) => ({
      aggregate: () => ({ toArray: async () => { calls.push(c); return c === 'designtasks' ? [{ _id: 'b', n: 2 }] : c === 'incomes' ? [{ _id: 'a', n: 1 }, { _id: 'b', n: 4 }] : []; } }),
      find: () => ({ toArray: async () => { calls.push(c); return c === 'designtasks' ? [{ orderId: 'b', status: 'work' }, { orderId: 'b', status: 'queue' }] : []; } }),
    }) };
    const f = await loadReadinessFacts(db as never, new Map([['K1', [ids[0]]], ['K2', [ids[1]]]]));
    expect(calls.sort()).toEqual(['designtasks', 'incomes', 'reservations', 'reservations', 'stockmovements', 'supplyrequests', 'worktasks', 'worktasks', 'worktasks']);
    expect(f.get('K1')).toEqual({ lines: 1, openDesign: 0, openRequests: 0, activeReservations: 0, issued: 0, workTotal: 0, openWork: 0 });
    expect(f.get('K2')).toEqual({ lines: 4, openDesign: 2, openRequests: 0, activeReservations: 0, issued: 0, workTotal: 0, openWork: 0 });
  });

  const orderId = new Types.ObjectId();
  const incomeId = new Types.ObjectId();
  const productId = new Types.ObjectId();
  const service = { _id: incomeId, orderId, lineType: 'service', serviceId: 'service', qty: 1, unitPrice: 100, amount: 100, paidDate: new Date('2025-11-22') };
  const queue = { _id: new Types.ObjectId(), orderId, incomeId, status: 'queue' };
  const archive = (line: Facts['lines'][number] | undefined, design: Facts['design'], products: Facts['products'], work: Facts['work'] = []): Facts => ({
    order: { _id: orderId, legal: { currency: 'RUB', state: 'verified', documents: [{}] } },
    lines: line ? [line] : [], design, products, work,
    shipments: [], passports: [], plans: [], organizations: [], attachments: [], stockMovements: [], requests: [], reservations: [], files: [],
  });

  it.each([
    ['явная услуга', service, queue, [], 0],
    ['legacy «не изделие»', { ...service, lineType: undefined, serviceId: undefined, matchStatus: 'none' }, queue, [], 0],
    ['услуга из каталога', { ...service, lineType: undefined, serviceId: undefined, productId }, queue, [{ _id: productId, kind: 'service' }], 0],
    ['назначена', service, { ...queue, assigneeId: 'person' }, [], 1],
    ['в работе', service, { ...queue, status: 'work' }, [], 1],
    ['на паузе', service, { ...queue, status: 'paused' }, [], 1],
    ['самостоятельная', service, { ...queue, incomeId: undefined }, [], 1],
    ['строка отсутствует', undefined, queue, [], 1],
    ['строка удалена', { ...service, deletedAt: new Date() }, queue, [], 1],
    ['строка отменена', { ...service, cancelledAt: new Date() }, queue, [], 1],
    ['строка перенесена', { ...service, orderId: 'elsewhere' }, queue, [], 1],
    ['изделие с монтажом в названии', { ...service, lineType: 'product', serviceId: undefined, title: 'Монтажная рама', productId }, queue, [], 1],
    ['legacy с неизвестным каталогом', { _id: incomeId, orderId, productId }, queue, [], 1],
    ['вид известен только по удалённому каталогу', { _id: incomeId, orderId, productId }, queue, [{ _id: productId, kind: 'service', deletedAt: new Date() }], 1],
  ])('различает открытые задачи одинаково в готовности и архиве (%s)', async (_label, line, task, products, count) => {
    const db = { collection: (name: string) => ({
      aggregate: () => ({ toArray: async () => name === 'designtasks' ? [{ _id: orderId, n: 1 }] : [] }),
      find: () => ({ toArray: async () => name === 'designtasks' ? [task] : name === 'incomes' ? (line ? [line] : []) : products }),
    }) };
    const facts = await loadReadinessFacts(db as never, new Map([[String(orderId), [orderId]]]));
    expect(facts.get(String(orderId))?.openDesign).toBe(count);
    expect(blockers(archive(line, [task], products)).some(b => b.code === 'WORK_OPEN')).toBe(count > 0);
  });

  it('сохраняет открытые производственные работы и требование акта для услуги', () => {
    expect(blockers(archive(service, [queue], [])).map(b => b.code)).toEqual(['ACCEPTANCE_MISSING']);
    expect(blockers(archive(service, [queue], [], [{ ...queue, status: 'work' }])).map(b => b.code)).toEqual(['ACCEPTANCE_MISSING', 'WORK_OPEN']);
    expect(blockers(archive(service, [{ ...queue, orderId: undefined }], [])).map(b => b.code)).toEqual(['ACCEPTANCE_MISSING', 'WORK_OPEN']);
  });
});
