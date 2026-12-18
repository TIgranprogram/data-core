import { Types } from 'mongoose';
import { OFFERS_ONLY_KEY } from '../../common/offers-only';
import { ourCompanies } from '../../common/our-companies';
import { OffersService } from './offers.service';
import * as pdf from './offer-pdf';

/** КП-2: предпросмотр без записи, копия с наценкой, стандартные тексты, фирмы «только для КП». */
describe('OffersService: шаблоны КП', () => {
  const company = new Types.ObjectId();
  const other = new Types.ObjectId();
  const cur = {
    _id: new Types.ObjectId(), number: 'КП-1', date: new Date('2026-11-06T00:00:00Z'), validUntil: new Date('2026-11-16T00:00:00Z'), companyId: company, customer: 'ООО «ИнжПроектСтрой»',
    objectName: 'Мостик 5×2 м', delivery: 'included', terms: 'Аванс 80 %.', bg1Id: 'b'.repeat(24), bg2Id: 'none', status: 'sent', total: 680000,
    items: [{ productName: 'Мостик', quantity: 1, unit: 'шт', unitPrice: 680000, total: 680000 }],
  };
  let model: { find: jest.Mock; findOne: jest.Mock; create: jest.Mock; updateOne: jest.Mock };
  let counters: { next: jest.Mock };
  let bgs: { resolveForPack: jest.Mock; resolve: jest.Mock; defaultTerms: jest.Mock };
  let svc: OffersService;
  let settings: unknown;

  beforeEach(() => {
    const coll = (name: string) => ({
      findOne: async ({ _id }: { _id: Types.ObjectId }) => (name === 'settings' ? settings : { _id, name: 'СпортИН-ЮГ', vatRate: 22 }),
      find: () => ({ toArray: async () => [{ _id: company, name: 'СпортИН-ЮГ' }, { _id: other, name: 'Приват-деал' }] }),
    });
    const connection = { db: { collection: coll } };
    settings = { value: [String(other)] };
    model = {
      find: jest.fn(() => ({ sort: () => ({ lean: () => ({ exec: async () => [] }) }) })),
      findOne: jest.fn(() => ({ lean: () => ({ exec: async () => cur }) })),
      create: jest.fn(async (d: Record<string, unknown>) => ({ toObject: () => ({ _id: new Types.ObjectId(), ...d }) })),
      updateOne: jest.fn(),
    };
    counters = { next: jest.fn(async () => 'КП-2') };
    bgs = { resolveForPack: jest.fn(async () => ({ jpeg: null })), resolve: jest.fn(async () => ({ jpeg: null, textTop: 0.26, textBottom: 0.78 })), defaultTerms: jest.fn(async () => 'Аванс 80 %.') };
    svc = new OffersService(connection as never, model as never, counters as never, bgs as never, {} as never, {} as never);
  });

  const dto = { companyId: String(company), customer: 'ООО «ИнжПроектСтрой»', objectName: 'Мостик 5×2 м', delivery: 'included' as const, items: [{ productName: 'Мостик', quantity: 1, unitPrice: 680000 }] };

  it('предпросмотр: PDF есть, в базу не пишет и номер не тратит', async () => {
    const r = await svc.preview(dto as never);
    expect(r.buf.subarray(0, 4).toString()).toBe('%PDF');
    expect(model.create).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(counters.next).not.toHaveBeenCalled();
    expect(bgs.resolve).toHaveBeenCalledWith(1, undefined, company);
  });

  it('предпросмотр без цен в строках не падает', async () => {
    const r = await svc.preview({ ...dto, items: [{ productName: 'Мостик', quantity: 1 }] } as never);
    expect(r.buf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it.each(['classic', 'compact', 'photo'])('предпросмотр и печать после сохранения сохраняют макет %s и геометрию строк', async pdfStyle => {
    const render = jest.spyOn(pdf, 'renderOfferPdf');
    try {
      const saved = { ...cur, status: 'draft', pdfStyle, updatedAt: new Date() };
      model.findOne.mockImplementation(() => ({ lean: () => ({ exec: async () => ({ ...saved }) }) }));
      model.updateOne.mockImplementation((_, update) => ({ exec: async () => {
        Object.assign(saved, update.$set);
        return { matchedCount: 1 };
      } }));
      const user = { id: 'u', username: 'm', role: 'manager' } as never;
      const change = { customer: 'Другой заказчик', expectedUpdatedAt: saved.updatedAt.toISOString() };
      const preview = await svc.previewEdited(String(cur._id), change, user);
      expect(model.updateOne).not.toHaveBeenCalled();
      expect(model.create).not.toHaveBeenCalled();
      await svc.update(String(cur._id), change, user);
      expect(model.updateOne.mock.calls[0][1].$set).toEqual({ customer: change.customer });
      const printed = await svc.pdf(String(cur._id), user);
      expect(render.mock.calls.map(([input]) => [input.pdfStyle, input.customer])).toEqual([
        [pdfStyle, change.customer], [pdfStyle, change.customer],
      ]);
      expect(preview.geometry.pages.flat().some(rect => rect.row === 0)).toBe(true);
      expect(bgs.resolveForPack).toHaveBeenCalledWith(1, cur.bg1Id, company);
      expect(bgs.resolve).not.toHaveBeenCalled();
      expect(printed.geometry.pages).toEqual(preview.geometry.pages);
      expect(printed.pageMap).toEqual(preview.pageMap);
    } finally { render.mockRestore(); }
  });

  it('копия +3 % для другой фирмы: 700 400, свой бланк, связь copyOf, черновик', async () => {
    const r = await svc.copy(String(cur._id), { companyId: String(other), markupPercent: 3 }, { id: 'u', username: 'm', role: 'manager' } as never);
    const saved = model.create.mock.calls[0][0];
    expect(saved).toMatchObject({ number: 'КП-2', status: 'draft', total: 700400, objectName: 'Мостик 5×2 м', delivery: 'included', terms: 'Аванс 80 %.', copyOf: cur._id });
    expect(saved.items[0].unitPrice).toBe(700400);
    expect(saved.pdfStyle).toBe('compact');
    expect(r).not.toHaveProperty('pdfStyle');
    expect(saved.bg1Id).toBeUndefined();
    expect(saved.bg2Id).toBeUndefined();
    expect(saved.companyId).toEqual(other);
    expect(r.copyOf).toBe(String(cur._id));
    expect(r.status).toBe('draft');
  });

  it.each([['classic', 'compact'], ['compact', 'photo'], ['photo', 'classic']])('копия меняет макет %s на %s без правки исходника', async (pdfStyle, next) => {
    const source = { ...cur, pdfStyle };
    model.findOne.mockReturnValueOnce({ lean: () => ({ exec: async () => source }) });
    await svc.copy(String(cur._id), { companyId: String(other) }, undefined as never);
    expect(model.create.mock.calls[0][0].pdfStyle).toBe(next);
    expect(source.pdfStyle).toBe(pdfStyle);
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it.each([true, false])('последовательные отдельные копии учитывают фирму, повтор %s', async repeat => {
    const sibling = { companyId: repeat ? other : new Types.ObjectId(), pdfStyle: 'compact' };
    model.find.mockReturnValueOnce({ sort: () => ({ lean: () => ({ exec: async () => [sibling] }) }) });
    await svc.copy(String(cur._id), { companyId: String(other) }, undefined as never);
    expect(model.find).toHaveBeenCalledWith({ copyOf: cur._id, deletedAt: null, offerProjectId: null, sourceOfferProjectId: null }, { companyId: 1, pdfStyle: 1 });
    expect(model.create.mock.calls[0][0].companyId).toEqual(other);
    expect(model.create.mock.calls[0][0].pdfStyle).toBe(repeat ? 'compact' : 'photo');
  });

  it('копия +5 % — 714 000; без наценки — те же цены', async () => {
    await svc.copy(String(cur._id), { companyId: String(other), markupPercent: 5 }, undefined as never);
    expect(model.create.mock.calls[0][0].total).toBe(714000);
    await svc.copy(String(cur._id), { companyId: String(other) }, undefined as never);
    expect(model.create.mock.calls[1][0].total).toBe(680000);
  });

  it('стандартные тексты и НДС для новой формы', async () => {
    expect(await svc.defaults(String(company))).toEqual({ terms: 'Аванс 80 %.', vatMode: 'with', vatRate: 22 });
  });

  it('список фирм КП: «только для КП» помечена; hasBlank без бланка — false', async () => {
    const r = await svc.companies();
    expect(r.items).toEqual([
      { id: String(company), name: 'СпортИН-ЮГ', offersOnly: false, hasBlank: false },
      { id: String(other), name: 'Приват-деал', offersOnly: true, hasBlank: false },
    ]);
    expect(r.total).toBe(2);
  });

  it('«Деньги» не видят фирму «только для КП»', async () => {
    const find = jest.fn(() => ({ toArray: async () => [{ _id: company, name: 'СпортИН-ЮГ' }] }));
    const conn = { db: { collection: (n: string) => (n === 'settings' ? { findOne: async () => ({ key: OFFERS_ONLY_KEY, value: [String(other)] }) } : { find }) } };
    await ourCompanies(conn as never);
    expect((find.mock.calls[0] as unknown[])[0]).toMatchObject({ _id: { $nin: [other] } });
    await ourCompanies(conn as never, { withOffersOnly: true });
    expect((find.mock.calls[1] as unknown[])[0]).not.toHaveProperty('_id');
  });
});
