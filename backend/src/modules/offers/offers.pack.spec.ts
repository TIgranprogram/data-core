import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OffersService } from './offers.service';

/** C071: пакет копий КП — проверки 400, общий packId, наценка. */
describe('OffersService: пакет КП (copyMany)', () => {
  const company = new Types.ObjectId();
  const other = new Types.ObjectId();
  const draft = new Types.ObjectId();
  const third = new Types.ObjectId();
  const cur = {
    _id: new Types.ObjectId(), number: 'КП-1', date: new Date('2026-11-06T00:00:00Z'), validUntil: new Date('2026-11-16T00:00:00Z'),
    companyId: company, customer: 'ООО «ИнжПроектСтрой»', objectName: 'Мостик 5×2 м', delivery: 'included',
    terms: 'Аванс 80 %.', status: 'sent', total: 680000, packId: undefined as string | undefined,
    items: [{ productName: 'Мостик', quantity: 1, unit: 'шт', unitPrice: 680000, total: 680000 }],
  };
  let model: { findOne: jest.Mock; find: jest.Mock; create: jest.Mock; updateOne: jest.Mock; aggregate: jest.Mock };
  let counters: { next: jest.Mock; nextSeq: jest.Mock };
  let bgs: { resolve: jest.Mock; defaultTerms: jest.Mock };
  let svc: OffersService;
  const session = {};
  let blanks: Types.ObjectId[];
  let orgs: Array<{ _id: Types.ObjectId; name: string; isOurCompany?: boolean; vatRate?: number; deletedAt: null }>;

  beforeEach(() => {
    cur.packId = undefined;
    blanks = [other, third];
    orgs = [
      { _id: company, name: 'СпортИН-ЮГ', isOurCompany: true, vatRate: 22, deletedAt: null },
      { _id: other, name: 'Приват-деал', isOurCompany: true, vatRate: 22, deletedAt: null },
      { _id: third, name: 'ССЮ', isOurCompany: true, vatRate: 22, deletedAt: null },
    ];
    const coll = (name: string) => {
      if (name === 'products') return { find: () => ({ toArray: async () => [{ _id: draft, draftIdentity: 'a'.repeat(64) }] }) };
      if (name === 'offerbackgrounds') {
        return {
          find: () => ({ toArray: async () => blanks.map((id) => ({ companyId: id, page: 1 })) }),
          countDocuments: async (q: { companyId: Types.ObjectId }) => (blanks.some((b) => String(b) === String(q.companyId)) ? 1 : 0),
        };
      }
      if (name === 'settings') return { findOne: async () => null };
      return {
        findOne: async (q: { _id?: Types.ObjectId }) => orgs.find((o) => String(o._id) === String(q._id)) ?? null,
        find: () => ({ toArray: async () => orgs }),
      };
    };
    const query = (read: () => unknown) => {
      const chain = { session: () => chain, sort: () => chain, lean: () => chain, exec: async () => read() };
      return chain;
    };
    model = {
      findOne: jest.fn(() => query(() => ({ ...cur }))),
      find: jest.fn(() => query(() => [{ ...cur }])),
      create: jest.fn(async ([d]: Array<Record<string, unknown>>) => [{ toObject: () => ({ _id: new Types.ObjectId(), ...d }) }]),
      updateOne: jest.fn(() => ({ exec: async () => ({ matchedCount: 1 }) })),
      aggregate: jest.fn(() => ({ exec: async () => [{ _id: 'pack1', n: 3 }] })),
    };
    counters = { next: jest.fn(async () => 'КП-2'), nextSeq: jest.fn(async () => 2) };
    bgs = { resolve: jest.fn(), defaultTerms: jest.fn(async () => 'Текст новой фирмы.') };
    const transaction = (run: (s: object) => Promise<unknown>) => run(session);
    svc = new OffersService({ db: { collection: coll }, transaction } as never, model as never, counters as never, bgs as never, {} as never, {} as never);
  });

  const user = { id: 'u', username: 'm', role: 'manager' } as never;

  it('C350 · копия и повторный подбор в редакторе не переносят служебный код', async () => {
    const item = { ...cur.items[0], productSku: 'КП-' + 'A'.repeat(16), productId: String(draft) };
    const mapped = await svc['mapItems']([item, { ...item, productId: String(other) }]);
    expect(mapped.items[0].productSku).toBeUndefined();
    expect(mapped.items[1].productSku).toBe(item.productSku);
    const previous = cur.items;
    try {
      cur.items = [item];
      await svc.copyMany(String(cur._id), { companies: [{ companyId: String(other) }] }, user);
      expect(model.create.mock.calls[0][0][0].items[0].productSku).toBeUndefined();
    } finally { cur.items = previous; }
  });

  it('две фирмы +3 % и +5 %: общий packId, суммы 700400 и 714000, исходное получает packId', async () => {
    const r = await svc.copyMany(String(cur._id), {
      companies: [
        { companyId: String(other), markupPercent: 3 },
        { companyId: String(third), markupPercent: 5 },
      ],
    }, user);
    expect(r.packId).toMatch(/^[a-f0-9]{24}$/);
    expect(model.updateOne).toHaveBeenCalledWith({ _id: cur._id, deletedAt: null }, { $set: { packId: r.packId }, $inc: { __v: 1 } }, { session });
    expect(model.create).toHaveBeenCalledTimes(2);
    expect(model.create.mock.calls[0][0][0].total).toBe(700400);
    expect(model.create.mock.calls[1][0][0].total).toBe(714000);
    expect(model.create.mock.calls.map(([fields]) => fields[0].pdfStyle)).toEqual(['compact', 'photo']);
    expect(model.create.mock.calls[0][0][0].packId).toBe(r.packId);
    expect(model.create.mock.calls[1][0][0].packId).toBe(r.packId);
    expect(model.create.mock.calls[0][0][0].terms).toBe('Текст новой фирмы.');
    expect(r.items).toHaveLength(2);
  });

  it('повторный пакет: использует уже существующий packId исходного', async () => {
    cur.packId = 'existingpackid0000000001';
    const r = await svc.copyMany(String(cur._id), { companies: [{ companyId: String(other), markupPercent: 0 }] }, user);
    expect(r.packId).toBe('existingpackid0000000001');
    expect(model.updateOne).toHaveBeenCalledTimes(1);
  });

  it('при повторе не перезаписывает готовую копию, для новой фирмы берёт её собственный макет', async () => {
    cur.packId = 'existingpackid0000000001';
    const existing = { ...cur, _id: new Types.ObjectId(), companyId: other, pdfStyle: 'photo' };
    const query = { session: () => query, sort: () => query, lean: () => query, exec: async () => [cur, existing] };
    model.find.mockReturnValueOnce(query);
    const result = await svc.copyMany(String(cur._id), { companies: [{ companyId: String(other) }, { companyId: String(third) }] }, user);
    expect(model.create).toHaveBeenCalledTimes(1);
    expect(model.create.mock.calls[0][0][0].pdfStyle).toBe('photo');
    expect(result.items[0].id).toBe(String(existing._id));
    expect(model.updateOne.mock.calls[0][1].$set).toEqual({ packId: cur.packId });
  });

  it('та же фирма — 400', async () => {
    await expect(svc.copyMany(String(cur._id), { companies: [{ companyId: String(company) }] }, user))
      .rejects.toThrow(BadRequestException);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('повтор фирмы в списке — 400', async () => {
    await expect(svc.copyMany(String(cur._id), {
      companies: [{ companyId: String(other) }, { companyId: String(other), markupPercent: 3 }],
    }, user)).rejects.toThrow(/дважды/);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('нет бланка — 400 с понятным текстом, без создания', async () => {
    blanks = [third];
    await expect(svc.copyMany(String(cur._id), { companies: [{ companyId: String(other) }] }, user))
      .rejects.toThrow(/нет бланка КП/);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('чужая / не наша компания — 400', async () => {
    await expect(svc.copyMany(String(cur._id), { companies: [{ companyId: '5f0000000000000000000000' }] }, user))
      .rejects.toThrow(/нашу компанию/);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('hasBlank: true только у фирм с бланком стр. 1', async () => {
    const r = await svc.companies();
    expect(r.items.find((c) => c.id === String(other))?.hasBlank).toBe(true);
    expect(r.items.find((c) => c.id === String(company))?.hasBlank).toBe(false);
  });
});
