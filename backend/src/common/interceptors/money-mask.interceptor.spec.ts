import { lastValueFrom, of } from 'rxjs';
import { MoneyMaskInterceptor } from './money-mask.interceptor';

const run = async (role: string, data: unknown, query: Record<string, unknown> = {}) => {
  const req = { user: { role }, body: {}, query };
  const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as never;
  const out = await lastValueFrom(new MoneyMaskInterceptor().intercept(ctx, { handle: () => of(data) }));
  return { out: out as Record<string, unknown>, query };
};

describe('MoneyMaskInterceptor — статус оплаты (2026-10-24)', () => {
  const resp = { items: [{ status: 'paid', amount: 5 }, { status: 'awaiting' }, { status: 'draft' }], counts: { all: 6, paid: 1, awaiting: 2, noamount: 1, draft: 2 } };

  it('наблюдатель без денег: оплачено / ждём оплату → «отгружено», счётчики без оплат, сумм нет', async () => {
    const { out } = await run('user', resp);
    expect((out.items as Record<string, unknown>[]).map((x) => x.status)).toEqual(['shipped', 'shipped', 'draft']);
    expect((out.items as Record<string, unknown>[])[0].amount).toBeUndefined();
    expect(out.counts).toEqual({ all: 6, draft: 2, shipped: 4 });
  });

  it('наблюдатель без денег: фильтр по оплате → «отгружено», сортировка по денежному полю снимается', async () => {
    const { query } = await run('user', {}, { status: 'paid', sort: '-paidDate' });
    expect(query).toEqual({ status: 'shipped' });
  });

  it('менеджер видит деньги как бухгалтер', async () => {
    const { out } = await run('manager', resp);
    expect(out).toBe(resp);
  });

  it('бухгалтер видит всё как было', async () => {
    const { out } = await run('accountant', resp);
    expect(out).toBe(resp);
  });
});

describe('MoneyMaskInterceptor — total (суммы КП)', () => {
  it('C356: в карточке КП сумму и цены видит только денежная роль', async () => {
    const offer = { id: '1', total: 2000, agreedTotal: 2000, items: [{ quantity: 2, unitPrice: 1000, total: 2000 }] };
    expect((await run('user', offer)).out).toEqual({ id: '1', items: [{ quantity: 2 }] });
    expect((await run('manager', offer)).out).toEqual(offer);
  });

  it('total режется глубже корня, а в корне (пагинация) остаётся', async () => {
    const { out } = await run('user', { items: [{ total: 2000, items: [{ total: 5, name: 'a' }] }], total: 7, page: 1, limit: 20 });
    expect(out.total).toBe(7);
    expect(out.page).toBe(1);
    expect(JSON.stringify(out.items)).not.toContain('total');
  });
});

describe('C164 noMoney: исходники и историяКП',()=>{
 it('скрывает agreedTotal/версии/причины и денежныйтекст sourceкарточки, не пагинацию',async()=>{
  const row={legalSummary:{state:'draft'},agreedTotal:2061000,notes:'Согласовано2061000руб',terms:'Оплата70%',versions:[{snapshot:{notes:'1070000руб',items:[{total:1070000}]}}],items:[{sourceRowKey:'6',sourceLine:{lineAmount:1070000},exclusionReason:'Не делаем за1070000',scopeState:'excluded'}]};
  const {out}=await run('user',{items:[row],total:1});const serialized=JSON.stringify(out);
  for(const value of ['2061000','1070000','70%','snapshot','versions','exclusionReason'])expect(serialized).not.toContain(value);
  expect(out.total).toBe(1);
  expect((await run('manager',row)).out).toBe(row);
 });
});
