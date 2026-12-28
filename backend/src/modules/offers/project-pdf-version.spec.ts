import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { OfferProjectsService } from './offer-projects.service';
import type { SavedCompany } from './project-approval';
import * as client from './project-client-pdf';
import { projectPdf, type ProjectExport } from './project-export';
import { defaultProjectTemplate } from './project-template';

const actor = { id: '1', username: 'admin', role: 'admin' };
const id = 'a'.repeat(24), oldId = 'b'.repeat(24), newId = 'c'.repeat(24);
const approval = { by: actor.id, username: actor.username, at: new Date(0) };
const template = defaultProjectTemplate();
const oldFirm = { companyId: oldId, markupPct: 0, template, approval };
const newFirm = { companyId: newId, markupPct: 15, template };
const line = {
  sourceNo: '1', sourceKey: 'key', article: 'A', confirmedSku: 'A', confirmedName: 'Стол',
  name: 'Стол', description: 'Дуб', quantity: 1, unit: 'шт', productId: 'd'.repeat(24),
  markupPct: 0, basePrice: 100, priceSource: '', priceUrl: '', review: '', image: { id: 'photo' },
};

// Без Mongo и диска с файлами проекта. Проверяем настоящий расчёт представления и сохранённые снимки.
function fixture(companies: SavedCompany[], issued = false, photo = Buffer.alloc(0)) {
  const row = {
    _id: new Types.ObjectId(id), scope: '', customer: 'Заказчик', version: 3, companies,
    title: 'КП', revision: 1, documents: [], lines: [{ ...line, image: {
      id: 'photo', size: photo.length, sha: createHash('sha256').update(photo).digest('hex'),
    } }], ...(issued ? { issued: { items: [{ id, companyId: oldId }] } } : {}),
  };
  const updateOne = jest.fn(async (filter, change) => {
    expect(filter).toMatchObject({ scope: '', version: row.version, issued: { $exists: false } });
    Object.assign(row, change.$set);
    row.version += change.$inc?.version ?? 0;
    return { modifiedCount: 1 };
  });
  const projects = { findOne: async (filter: { scope: string }) => filter.scope === row.scope ? row : null, updateOne };
  const products = { find: () => ({ toArray: async () => [{ _id: line.productId, sku: line.article, name: line.name }] }) };
  const files = { find: () => ({ toArray: async () => [{ _id: 'photo-0', data: photo }] }) };
  const db = { collection: (name: string) => {
    if (name === 'offerprojects') return projects;
    if (name === 'products') return products;
    if (name === 'offerprojectfiles') return files;
    throw new Error('Неожиданный запрос к ' + name);
  } };
  const firms = companies.map(c => ({ id: c.companyId, name: c.companyId, hasBlank: true }));
  const offers = { companies: async () => ({ items: firms }), createPack: jest.fn() };
  const resolveForPack = jest.fn();
  const service = new OfferProjectsService({ db } as never, offers as never, { resolveForPack } as never);
  return { service, row, updateOne, resolveForPack, offers };
}

describe('Проектное КП · версия клиентского PDF', () => {
  it('для старого черновика без снимка сохраняет исходную таблицу даже после смены настроек фирмы', async () => {
    const { service, offers } = fixture([{ ...newFirm, template: undefined }]);
    offers.companies = async () => ({ items: [{ id: newId, name: 'ССЮ', hasBlank: true }] });
    const result = await service.get(actor, id);
    expect(defaultProjectTemplate('ССЮ').layout).toBe('photo');
    expect(result.companies[0].template).toEqual(defaultProjectTemplate());
  });

  it('в смешанном проекте фиксирует новую вёрстку только для вновь подписанной фирмы', async () => {
    const { service, row, updateOne } = fixture([oldFirm, newFirm]);
    Object.assign(row, { approvedComposition: { ['product:' + line.productId]: [] } });
    const before = await service.get(actor, id);
    expect(before.companies.map(f => f.pdfEdition)).toEqual([undefined, 3]);
    await service.approve(actor, id, oldId, 3);
    expect(updateOne).not.toHaveBeenCalled();
    const after = await service.approve(actor, id, newId, 3);
    expect(after.version).toBe(4);
    expect(row.companies[0]).toStrictEqual(oldFirm);
    expect(row.companies[1]).toMatchObject({ ...newFirm, pdfEdition: 3, approval: { by: actor.id } });
    await expect(service.download(actor, id, 'preview-pdf', 3, oldId)).rejects.toThrow(ConflictException);
    await expect(service.approve({ ...actor, keyScope: { access: 'full' } }, id, oldId, 4)).rejects.toThrow(ForbiddenException);
    await expect(service.get({ ...actor, organizationId: newId }, id)).rejects.toThrow(NotFoundException);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('C355 · старую подпись без состава нельзя использовать для нового выпуска даже при пустом составе сейчас', async () => {
    const { service, offers, updateOne, resolveForPack } = fixture([oldFirm]);
    await expect(service.issue(actor, id, 3)).rejects.toThrow('состав ранее не зафиксирован');
    expect(resolveForPack).not.toHaveBeenCalled();
    expect(offers.createPack).not.toHaveBeenCalled();
    const after = await service.approve(actor, id, oldId, 3);
    expect(after.companies[0]).toMatchObject({ approved: true, approval: { by: actor.id } });
    expect(after).not.toHaveProperty('approvedComposition');
    await service.approve(actor, id, oldId, after.version);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('отказывает до чтения бланков, если согласование старое и снимок шаблона отсутствует', async () => {
    const { service, resolveForPack, offers, row } = fixture([{ ...oldFirm, template: undefined }]);
    Object.assign(row, { approvedComposition: { ['product:' + line.productId]: [] } });
    await expect(service.issue(actor, id, 3)).rejects.toThrow(ConflictException);
    expect(resolveForPack).not.toHaveBeenCalled();
    expect(offers.createPack).not.toHaveBeenCalled();
  });

  it('после правки снимает подпись, исключает подмену версии и при новом согласовании сохраняет вторую редакцию', async () => {
    const { service, row } = fixture([oldFirm]);
    const forged = { ...oldFirm, pdfEdition: 1 };
    const edited = await service.save(actor, id, { version: 3, customer: 'Получатель', lines: [line], companies: [forged] });
    expect(edited.companies[0]).toMatchObject({ approved: false, pdfEdition: 3 });
    expect(row.companies[0]).not.toHaveProperty('approval');
    expect(row.companies[0]).not.toHaveProperty('pdfEdition');
    await service.approve(actor, id, oldId, 4);
    expect(row.companies[0]).toMatchObject({ pdfEdition: 3, approval: { by: actor.id } });
  });

  it('показывает новую редакцию при правке шаблона, оставляя сохранённый образец в старой', async () => {
    const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'white' } }).jpeg().toBuffer();
    const { service, resolveForPack, updateOne } = fixture([oldFirm], false, jpeg);
    resolveForPack.mockResolvedValue({ jpeg });
    const render = jest.spyOn(client, 'drawClientProposal');
    try {
      const saved = () => service.download(actor, id, 'preview-pdf', 3, oldId);
      await saved();
      expect(render).not.toHaveBeenCalled();
      const edit = { ...template, warranty: 'Два года' };
      await service.previewTemplate(actor, id, { version: 3, companyId: oldId, template: edit });
      expect(render.mock.calls[0][3]).toEqual(edit);
      await saved();
      expect(render).toHaveBeenCalledTimes(1);
      expect(updateOne).not.toHaveBeenCalled();
    } finally { render.mockRestore(); }
  });

  it('уже выданные документы оставляет в прежней редакции, карточки до C339 передаёт обычной печати', async () => {
    const { service, updateOne } = fixture([oldFirm], true);
    expect((await service.get(actor, id)).companies[0].pdfEdition).toBeUndefined();
    await expect(service.approve(actor, id, oldId, 3)).rejects.toThrow(ConflictException);
    expect(updateOne).not.toHaveBeenCalled();
    const old = fixture([{ ...oldFirm, template: undefined }], true);
    await expect(old.service.cardPdf(actor, id, oldId, id)).resolves.toBeNull();
    await expect(old.service.cardPdf(actor, id, newId, id)).rejects.toThrow(ConflictException);
  });

  it('выбирает новый рендер только для внешнего PDF второй редакции', async () => {
    const firm = { name: 'Фирма', markupPct: 0, template };
    const input: ProjectExport = { title: 'КП', customer: 'Клиент', revision: 1, issues: [],
      companies: [firm], lines: [{ ...line, image: undefined, issues: [] }] };
    const render = jest.spyOn(client, 'drawClientProposal');
    try {
      expect((await projectPdf(input, true)).subarray(0, 4).toString()).toBe('%PDF');
      input.companies[0] = { ...firm, pdfEdition: 2 };
      await projectPdf(input, false);
      expect(render).not.toHaveBeenCalled();
      expect((await projectPdf(input, true)).subarray(0, 4).toString()).toBe('%PDF');
      expect(render).toHaveBeenCalledTimes(1);
    } finally { render.mockRestore(); }
  });
});
