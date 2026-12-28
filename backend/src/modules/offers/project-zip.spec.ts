import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import PDFKit from 'pdfkit';
import sharp from 'sharp';
import { Types, type ClientSession } from 'mongoose';
import { createExport, createProjectZip } from './project-download';
import { zipEntries } from './project-import-zip';
import { defaultProjectTemplate } from './project-template';
import { projectTerms } from './project-approval';
import { issuedLine, prepareIssueSnapshots } from './project-issue';
import { OfferProjectsService } from './offer-projects.service';

type ServiceArgs = ConstructorParameters<typeof OfferProjectsService>;

type Args = Parameters<typeof createProjectZip>;
const id = () => new Types.ObjectId().toHexString();
const picture = (background: string) => sharp({ create: { width: 80, height: 100, channels: 3, background } }).jpeg().toBuffer();
const noSecrets = /цена закупки|секрет|аналог|комментарий|example|наценка|поставщик|служебн|ключ-/iu;

async function fixture(issued = false, count = issued ? 1 : 42) {
  const blanks = await Promise.all(['#d0e0ff', '#ffd0e0', '#e0ffd0'].map(picture));
  const next = await Promise.all(['#3399ff', '#dd3388', '#118811'].map(picture));
  const photo = await picture('#cab123');
  const file = { id: id(), size: photo.length, sha: createHash('sha256').update(photo).digest('hex') };
  const saved: Args[3] = Array.from({ length: count }, (_, i) => ({
    name: 'Скамья ' + (i + 1), article: 'Поставщик', confirmedSku: 'СК-100', confirmedName: 'Скамья', productId: id(),
    description: 'Габариты 300×150×40 см', unit: 'шт', quantity: 1.5, basePrice: 100, markupPct: 10,
    priceSource: 'Цена закупки', priceUrl: 'https://example.org/cost', sourceNo: String(i + 1), sourceKey: 'ключ-' + i,
    review: !issued && i < 30 ? 'АНАЛОГ · секрет' : '', image: file,
  }));
  const companies = (['classic', 'compact', 'photo'] as const).map((layout, i) => ({
    pdfEdition: 2, companyId: id(), name: ['ССЮ', 'СИЮ', 'ООО / Приват-деал'][i], markupPct: [0, 0.2, 0.3][i],
    template: {
      ...defaultProjectTemplate(), layout, accent: ['#244391', '#fffedd', '#502080'][i], fontSize: 8 + i * 2,
      photoSide: i ? 'right' as const : 'left' as const,
      delivery: 'Срок-' + i, payment: 'Условие-' + i, warranty: 'Гарантия-' + i, details: 'Адрес-' + i,
    },
    total: Math.round([165, 165.33, 165.5][i] * count * 100) / 100, approved: issued, canApprove: false,
  }));
  const pack = { packId: id(), items: companies.map((f, i) => ({ id: id(), companyId: f.companyId, number: 'КП-2026-' + i })) };
  const view: Args[2] = {
    id: id(), projectKey: 'проект', revision: 1, version: 3, createdAt: new Date(), title: 'Ведомость', customer: 'Заказчик',
    documents: [], companies, ready: issued, issued: issued ? pack : undefined, issues: issued ? [] : ['Служебное замечание'],
    lines: saved.map(l => ({ ...l, image: 'image', candidates: [], issues: l.review ? ['Комментарий'] : [] })),
  };
  const cards = companies.map((f, i) => ({
    _id: pack.items[i].id, number: pack.items[i].number, packId: pack.packId, companyId: f.companyId, terms: projectTerms(f.template),
    title: view.title, customer: view.customer, total: f.total, status: 'draft', vatMode: 'with', vatRate: i ? 22 : 0,
    items: saved.map(l => ({
      productName: l.name, productSku: l.confirmedSku, productId: l.productId, description: l.description, unit: l.unit,
      quantity: l.quantity, projectPhoto: l.image, unitPrice: [110, 110.22, 110.33][i], total: [165, 165.33, 165.5][i],
    })),
  }));
  const parts = [{ _id: file.id + '-0', data: photo }];
  const session = {} as ClientSession;
  const read = jest.fn((name: string) => ({
    find: () => ({ toArray: async () => name === 'commercialoffers' ? cards : name === 'products' ? [] : parts }),
    insertMany: async (rows: typeof parts, opts: { session: ClientSession }) => {
      expect(name).toBe('offerprojectfiles');
      expect(opts.session).toBe(session);
      parts.push(...rows);
    },
    findOne: async () => ({ ...view, _id: new Types.ObjectId(view.id), lines: saved,
      companies: companies.map(c => ({ ...c, approval: {} })) }),
  }));
  const db = { collection: read } as unknown as Args[0];
  const bgs = {
    async resolveForPack(page: number, _: null, company: Types.ObjectId) {
      const i = companies.findIndex(f => f.companyId === String(company));
      return { jpeg: page === 1 ? blanks[i] : next[i], textTop: page === 1 ? 0.1 : 0.15, textBottom: page === 1 ? 0.9 : 0.8 };
    },
  } as unknown as Args[1];
  if (issued) {
    const save = await prepareIssueSnapshots(bgs, view.companies);
    view.issueSnapshots = await save(db, session, new Types.ObjectId(view.id), pack);
    read.mockClear();
  }
  return { db, bgs, view, saved, cards, blanks, next, read, parts };
}

describe('C347 · пробное оформление проекта КП', () => {
  async function setup() {
    const { db, bgs, view, saved, blanks, read } = await fixture(false, 1);
    const row = { ...view, _id: new Types.ObjectId(view.id), scope: '', lines: saved,
      companies: view.companies.map(f => ({ ...f, approval: { by: id(), username: 'admin', at: new Date() } })) };
    const findOne = jest.fn(async (query: { scope: string; version?: number }) =>
      query.scope === row.scope && (query.version === undefined || query.version === row.version) ? row : null);
    const connection = { db: { collection: (name: string) => name === 'offerprojects' ? { findOne } : db.collection(name) } };
    const firms = row.companies.map(f => ({ id: f.companyId, name: f.name, hasBlank: true }));
    const offers = { companies: async () => ({ items: firms }) };
    const service = new OfferProjectsService(connection as unknown as ServiceArgs[0], offers as unknown as ServiceArgs[1], bgs);
    const actor = { id: id(), username: 'manager', role: 'manager' };
    const dto = { version: row.version, companyId: row.companies[1].companyId, template: {
      ...defaultProjectTemplate(), payment: 'Пробный аванс', delivery: 'Послезавтра', warranty: 'Два года', details: 'Новый адрес',
    } };
    const preview = () => service.previewTemplate(actor, row.id, dto);
    return { row, blanks, read, findOne, actor, dto, service, preview };
  }

  it('показывает новый текст, бланк и фото только выбранной фирмы, оставляет проект и согласования в исходном виде', async () => {
    const { row, blanks, read, preview, dto, actor, service } = await setup();
    const before = JSON.stringify(row);
    const text = jest.spyOn(PDFKit.prototype, 'text');
    try {
      const file = await preview();
      const pdf = await PDFDocument.load(file);
      expect(pdf.getPageCount()).toBe(1);
      const commands = inflateSync((pdf.getPage(0).node.Contents() as PDFRawStream).getContents()).toString('ascii');
      expect(commands.match(/\/I\d+ Do/g)).toHaveLength(2);
      expect(blanks.map(b => file.includes(b))).toEqual([false, true, false]);
      const printed = text.mock.calls.map(([value]) => value).join(' ');
      for (const value of ['Итого', 'СИЮ', 'Пробный аванс', 'Послезавтра', 'Два года', 'Новый адрес']) {
        expect(printed).toContain(value);
      }
      expect(printed).not.toMatch(noSecrets);
      expect(printed).not.toMatch(/ССЮ|Приват-деал|Условие-|Для проверки|Ориентировочно|по указанным ценам/);
      text.mockClear();
      await service.download(actor, row.id, 'preview-pdf', row.version, dto.companyId);
      const saved = text.mock.calls.map(([value]) => value).join(' ');
      expect(saved).toContain('Условие-1');
      expect(saved).not.toContain('Пробный аванс');
      expect(JSON.stringify(row)).toEqual(before);
      expect(new Set(read.mock.calls.map(([name]) => name))).toEqual(new Set(['products', 'offerprojectfiles']));
    } finally { text.mockRestore(); }
  });

  it('проверяет область, фирму, версию, условия и выпуск до чтения файлов', async () => {
    const { row, read, actor, service, dto, preview } = await setup();
    await expect(service.previewTemplate({ ...actor, organizationId: id() }, row.id, dto)).rejects.toThrow('не найден');
    await expect(service.previewTemplate(actor, row.id, { ...dto, companyId: id() })).rejects.toThrow('Выберите фирму');
    await expect(service.previewTemplate(actor, row.id, { ...dto, version: 1 })).rejects.toThrow('КП изменилось');
    const long = 'а'.repeat(1000);
    await expect(service.previewTemplate(actor, row.id, { ...dto, template: {
      ...dto.template, payment: long, delivery: long, warranty: long,
    } })).rejects.toThrow('3000');
    row.issued = { packId: id(), items: [] };
    await expect(preview()).rejects.toThrow('КП изменилось');
    expect(read).not.toHaveBeenCalled();
  });

  it('отбрасывает готовый PDF, если во время печати изменилась версия проекта', async () => {
    const { row, dto, findOne, preview } = await setup();
    findOne.mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    await expect(preview()).rejects.toThrow('КП изменилось');
    expect(findOne.mock.calls[1][0]).toEqual({ _id: row._id, scope: row.scope, version: dto.version, issued: { $exists: false } });
  });
});

describe('C339 · комплект проектов КП', () => {
  it('C361 · выпускает свободную строку для трёх фирм и отклоняет подмену изделия', async () => {
    const { db, bgs, view, saved, cards } = await fixture(true, 1);
    Object.assign(saved[0], { productId: null, confirmedSku: '', confirmedName: '' });
    Object.assign(view.lines[0], { productId: null });
    expect(issuedLine(saved[0])).toMatchObject({ productId: undefined, productSku: undefined });
    for (const card of cards) {
      Reflect.deleteProperty(card.items[0], 'productId');
      Reflect.deleteProperty(card.items[0], 'productSku');
    }
    const files = zipEntries(await createProjectZip(db, bgs, view, saved), 6, 32 * 1024 * 1024);
    expect(files.size).toBe(6);
    cards[1].items[0].productId = id();
    await expect(createProjectZip(db, bgs, view, saved)).rejects.toThrow('КП изменилось');
  });

  it('C350 · при выпуске карточка получает ссылку на изделие без внутреннего кода', async () => {
    const { db, bgs, view, saved } = await fixture(true, 1);
    const item = saved[0];
    Object.assign(item, { internalDraftSku: true, confirmedSku: 'КП-' + 'A'.repeat(16), article: '', confirmedName: item.name });
    const project = { ...view, _id: new Types.ObjectId(view.id), scope: '', issued: undefined, lines: saved,
      approvedComposition: { ['product:' + item.productId]: [] },
      companies: view.companies.map(f => ({ ...f, approval: {} })) };
    const connection = { db: { collection: (name: string) => {
      if (name === 'offerprojects') return { findOne: async () => project };
      if (name === 'products') return { find: () => ({ toArray: async () => [
        { _id: item.productId, sku: item.confirmedSku, name: item.name, draftIdentity: 'a'.repeat(64) },
      ] }) };
      return db.collection(name);
    } } };
    const createPack = jest.fn();
    const offers = { companies: async () => ({ items: view.companies.map(f => ({ id: f.companyId, name: f.name, hasBlank: true })) }), createPack };
    const service = new OfferProjectsService(connection as unknown as ServiceArgs[0], offers as unknown as ServiceArgs[1], bgs);
    await service.issue({ id: id(), username: 'admin', role: 'admin' }, view.id, view.version);
    expect(createPack.mock.calls[0][0].items[0]).toMatchObject({ productId: item.productId, productSku: undefined });
  });

  it.each([false, true])('C350 · скрывает код черновика во всех парах архива, выпуск %s', async issued => {
    const { db, bgs, view, saved, cards } = await fixture(issued, 2);
    const internal = 'КП-0123456789ABCDEF';
    Object.assign(saved[0], { internalDraftSku: true, confirmedSku: internal });
    view.lines[0].article = internal;
    for (const card of cards) Reflect.deleteProperty(card.items[0], 'productSku');
    const text = jest.spyOn(PDFKit.prototype, 'text');
    try {
      const entries = zipEntries(await createProjectZip(db, bgs, view, saved), 6, 32 * 1024 * 1024);
      const printed = text.mock.calls.map(([value]) => value).join('');
      expect(printed).not.toContain('01234567');
      expect(printed.match(/СК-100/g)).toHaveLength(3);
      for (const [name, entry] of entries) if (name.endsWith('.xlsx')) {
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(Uint8Array.from(await entry.read()).buffer);
        const rows = JSON.stringify(book.worksheets[0].getSheetValues());
        expect(rows).not.toContain(internal);
        expect(rows).toContain('СК-100');
      }
    } finally { text.mockRestore(); }
  });

  it.each([false, true])('отдаёт три изолированные пары PDF и Excel, выпуск %s', async issued => {
    const { db, bgs, view, saved, blanks, read } = await fixture(issued);
    const printed: string[][] = [];
    const text = jest.spyOn(PDFKit.prototype, 'text');
    let bytes: Buffer;
    try {
      bytes = await createProjectZip(db, bgs, view, saved);
      const docs = [...new Set(text.mock.contexts)];
      for (const doc of docs) printed.push(text.mock.calls.flatMap(([value], i) => text.mock.contexts[i] === doc ? [String(value)] : []));
    } finally { text.mockRestore(); }
    const files = zipEntries(bytes, 6, 32 * 1024 * 1024);
    expect(files.size).toBe(6);
    expect(read.mock.calls.filter(([name]) => name === 'offerprojectfiles')).toHaveLength(1);
    expect(printed).toHaveLength(3);
    for (const [i, company] of view.companies.entries()) {
      const number = view.issued?.items[i].number;
      const key = '0' + (i + 1) + ' — ' + company.name.replace(' / ', ' ') + ' — ' + (number || 'КП');
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Uint8Array.from(await files.get(key + '.xlsx')!.read()).buffer);
      expect(book.worksheets).toHaveLength(1);
      const sheet = book.worksheets[0];
      expect(sheet.columnCount).toBe(8);
      expect(sheet.getImages()).toHaveLength(saved.length);
      expect(sheet.getImages()[0].range.tl.nativeCol).toBe(i ? 3 : 1);
      expect(sheet.getCell(i ? 'B7' : 'C7').font.size).toBe(company.template!.fontSize);
      expect(sheet.getCell('A6').fill).toMatchObject({ fgColor: { argb: 'FFE6E6E6' } });
      expect(sheet.getCell('A6').border.bottom?.color?.argb).toBe('FF' + company.template!.accent.slice(1));
      expect(sheet.getCell('G7').value).toBe([110, 110.22, 110.33][i]);
      expect(sheet.getCell('H7').formula).toContain('ROUND(G7*F7,2)');
      expect(sheet.getCell('H' + (7 + saved.length)).result).toBeCloseTo(company.total!, 2);
      const pdfBytes = await files.get(key + '.pdf')!.read();
      const pdf = await PDFDocument.load(pdfBytes);
      expect(pdf.getPages().some(p => p.node.Annots()?.size())).toBe(false);
      for (const [j, blank] of blanks.entries()) expect(pdfBytes.includes(blank)).toBe(i === j);
      const commands = pdf.getPages().map(p => inflateSync((p.node.Contents() as PDFRawStream).getContents()).toString('ascii')).join('\n');
      expect(commands.match(/\/I\d+ Do/g)).toHaveLength(saved.length + pdf.getPageCount());
      const printedText = printed[i].join(' ');
      expect(printedText.replace(/\s/g, '')).toContain(company.total!.toFixed(2).replace('.', ',') + 'руб.');
      expect(printedText.match(/руб\./gu)).toHaveLength(2 * saved.length + 1);
      for (const content of [JSON.stringify(sheet.getSheetValues()), printedText]) {
        expect(content).not.toMatch(noSecrets);
        expect(content).toContain(company.name);
        if (number) expect(content).toContain(number);
        else expect(content).not.toMatch(/КП-2026-|предложение №/iu);
        expect(content).toContain('Итого');
        expect(content).not.toMatch(/ориентировочно|для проверки|по указанным ценам|позиций с ценой/iu);
        for (const [j, other] of view.companies.entries()) {
          if (i !== j) expect(content).not.toContain(other.name);
          for (const field of ['delivery', 'payment', 'warranty', 'details'] as const) {
            expect(content.includes(other.template![field])).toBe(j === i);
          }
        }
      }
    }
  }, 30000);

  it('выгружает повторно без записи и блокирует весь архив при расхождении одной карточки', async () => {
    const { db, bgs, view, saved, cards } = await fixture(true);
    const zip = () => createProjectZip(db, bgs, view, saved);
    const pair = () => createExport(db, bgs, view, saved, 'client-pdf', view.companies[1].companyId);
    expect((await PDFDocument.load(await pair())).getPageCount()).toBe(1);
    const names = async () => [...zipEntries(await zip(), 6, 32 * 1024 * 1024).keys()];
    expect(await names()).toEqual(await names());
    view.companies[1].approved = false;
    await expect(zip()).rejects.toThrow('согласованный');
    view.companies[1].approved = true;
    const before = { ...cards[1] };
    for (const change of [{ number: 'Другое' }, { companyId: cards[2].companyId }, { terms: 'Иные' },
      { total: 0 }, { status: 'cancelled' }, { items: [] }, { prepaymentPercent: 40 }, { delivery: 'included' },
      { vatMode: 'without' }, { vatRate: 0 }, { bg1Id: id() }, { bg2Id: 'none' }, { packId: id() }]) {
      cards[1] = { ...before, ...change };
      await expect(zip()).rejects.toThrow('изменилось');
      await expect(pair()).rejects.toThrow('изменилось');
      await expect(createExport(db, bgs, view, saved, 'client-excel', view.companies[1].companyId)).rejects.toThrow('изменилось');
    }
    cards[1] = before;
    cards[1].items[0].unitPrice++;
    await expect(zip()).rejects.toThrow('изменилось');
  });

  it('после переименования и удаления бланков печатает снимки обеих страниц из проекта, проверяет их целостность', async () => {
    const { db, bgs, view, cards, blanks, next, parts } = await fixture(true, 12);
    const companyId = view.companies[0].companyId;
    const actor = {} as Parameters<OfferProjectsService['get']>[0];
    const offers = { companies: async () => ({
      items: view.companies.map(f => ({ id: f.companyId, name: 'Переименована', hasBlank: false })),
    }) };
    const service = new OfferProjectsService({ db } as ConstructorParameters<typeof OfferProjectsService>[0],
      offers as unknown as ConstructorParameters<typeof OfferProjectsService>[1], bgs);
    const resolve = jest.spyOn(bgs, 'resolveForPack').mockRejectedValue(new Error('Бланк уже удалён'));
    const project = await service.get(actor, view.id);
    expect(project).not.toHaveProperty('issueSnapshots');
    expect(project.companies[0].name).toBe('ССЮ');
    expect(project.ready).toBe(true);
    const card = () => service.cardPdf(actor, view.id, companyId, cards[0]._id);
    const result = (await card())!;
    expect(result.includes(blanks[0])).toBe(true);
    expect(result.includes(next[0])).toBe(true);
    const pdf = await PDFDocument.load(result);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    for (const [i, page] of pdf.getPages().entries()) {
      const commands = inflateSync((page.node.Contents() as PDFRawStream).getContents()).toString('ascii');
      const boxes = [...commands.matchAll(/^[\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re$/gm)];
      // На первой странице над сеткой находится шапка без рамки. Проверяем также
      // базовые линии текста (в PDF отсчёт снизу) и фото, исключив сам фон.
      const top = (i ? 0.15 : 0.1) * 841.89, bottom = (i ? 0.8 : 0.9) * 841.89;
      const text = [...commands.matchAll(/^1 0 0 1 [\d.]+ ([\d.]+) Tm$/gm)];
      const photos = [...commands.matchAll(/^[\d.]+ 0 0 -([\d.]+) [\d.]+ ([\d.]+) cm\n\/I\d+ Do$/gm)].slice(1);
      expect(text.length).toBeGreaterThan(0);
      expect(841.89 - Number(text[0][1])).toBeLessThan(top + 18);
      for (const [, baseline] of text) {
        expect(841.89 - Number(baseline)).toBeGreaterThanOrEqual(top);
        expect(841.89 - Number(baseline)).toBeLessThanOrEqual(bottom);
      }
      for (const [, h, end] of photos) {
        expect(+end - +h).toBeGreaterThanOrEqual(top);
        expect(+end).toBeLessThanOrEqual(bottom);
      }
      if (!i) {
        expect(photos.length).toBeGreaterThan(0);
        expect(boxes.length).toBeGreaterThan(2);
      }
      for (const [, y, h] of boxes) {
        expect(+y).toBeGreaterThanOrEqual(top - 0.001);
        expect(+y + +h).toBeLessThanOrEqual(bottom + 0.001);
      }
    }
    const files = zipEntries(await service.zip(actor, view.id, view.version), 6, 32 * 1024 * 1024);
    expect([...files.keys()][0]).toContain('ССЮ');
    expect((await service.download(actor, view.id, 'preview-pdf', view.version, companyId)).includes(next[0])).toBe(true);
    const second = view.issueSnapshots![0].next.jpeg!;
    parts.find(p => p._id === second.id + '-0')!.data = blanks[1];
    await expect(card()).rejects.toThrow('повреждён');
    await expect(service.zip(actor, view.id, view.version)).rejects.toThrow('повреждён');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('после copyMany выдаёт исходное одиночное КП без чужих копий, изменение суммы блокирует выгрузку', async () => {
    const { db, bgs, view, saved, cards } = await fixture(true);
    view.companies.splice(1);
    view.issued!.items.splice(1);
    view.issued!.packId = null;
    view.issueSnapshots!.splice(1);
    cards[0].packId = id();
    const zip = () => createProjectZip(db, bgs, view, saved);
    expect(zipEntries(await zip(), 2, 32 * 1024 * 1024).size).toBe(2);
    cards[0].total++;
    await expect(zip()).rejects.toThrow('изменилось');
  });

  it('сохраняет прежнюю выдачу Excel без шаблона, не превращает старый выпуск в согласованный архив', async () => {
    const { db, bgs, view, saved, cards } = await fixture(true);
    delete view.issueSnapshots;
    cards[0].packId = id(); // copyMany после исторического выпуска присваивает карточке новый пакет.
    for (const f of view.companies) { f.template = undefined; f.approved = false; }
    const firm = view.companies[0];
    const book = new ExcelJS.Workbook();
    const file = await createExport(db, bgs, view, saved, 'client-excel', firm.companyId);
    await book.xlsx.load(Uint8Array.from(file).buffer);
    expect(book.worksheets[0].getCell('A2').value).toBe('Коммерческое предложение');
    await expect(createProjectZip(db, bgs, view, saved)).rejects.toThrow('согласованный');
    await expect(createExport(db, bgs, view, saved, 'client-pdf', firm.companyId)).rejects.toThrow('согласованный');
  });

  it('отказывает без фирмы или бланка, не выдаёт черновик как номерное КП', async () => {
    const { db, bgs, view, saved } = await fixture();
    await expect(createExport(db, bgs, view, saved, 'client-pdf', view.companies[0].companyId)).rejects.toThrow('выпустите');
    await expect(createExport(db, bgs, view, saved, 'preview-pdf', id())).rejects.toThrow('Выберите фирму');
    const empty = { resolveForPack: async () => ({ jpeg: null }) } as unknown as Args[1];
    await expect(createProjectZip(db, empty, view, saved)).rejects.toThrow('бланк');
    await expect(createProjectZip(db, bgs, { ...view, companies: [] }, saved)).rejects.toThrow('Выберите фирмы');
  });
});
