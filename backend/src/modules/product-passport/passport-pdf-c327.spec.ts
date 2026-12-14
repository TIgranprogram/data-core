import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Types } from 'mongoose';
import PDFDocument from 'pdfkit';
import { makeC327PassportArt } from '../../../test/setup/c327-passport-art';
import { PassportPdfService } from './passport-pdf.service';
import { installationProfile, type PassportVariant } from './passport-variants';

type Doc = Record<string, unknown>;

const ids = {
  overview: new Types.ObjectId().toHexString(),
  size: new Types.ObjectId().toHexString(),
  first: new Types.ObjectId().toHexString(),
  second: new Types.ObjectId().toHexString(),
};
const installId = new Types.ObjectId().toHexString();
const dims = 'Габаритные размеры (Д × Ш × В): 430 × 430 × 501 мм';
const shortPair = 'Д — 328 мм, Ш — 328 мм';
const fullPair = 'Д — 287,5 мм, Ш — 312,25 мм';
const firstPair = { length: 328, width: 328, photoId: ids.first };
const secondPair = { length: 287.5, width: 312.25, photoId: ids.second };

function doc(variant: PassportVariant, profile: string) {
  const plan = installationProfile({ code: profile });
  const kind = plan.thirdImportKind ?? 'mounting';
  return {
    _id: new Types.ObjectId(), presentationVersion: 1, variant, passportCategory: 'BLG',
    name: 'Учебное изделие C327', status: 'draft', installationTypeId: installId,
    length: 430, width: 430, height: 501, weight: 73.8,
    requiredImages: ['overview', 'dimensions'], standardImages: [],
    sectionDimensions: variant === 'short' ? firstPair : secondPair,
    textSnapshot: { layout: 2, sizeLayout: 2, description: 'Учебное изделие. Данные приведены для проверки печати.', sections: [] },
    effectiveImages: [
      { kind: 'overview', photoId: ids.overview, url: '/uploads/overview.png' },
      { kind: 'dimensions', photoId: ids.size, url: '/uploads/overall.png' },
      { kind, photoId: ids.first, url: '/uploads/first.png', caption: 'Круглая учебная схема' },
      { kind, photoId: ids.second, url: '/uploads/second.png', caption: 'Прямоугольная учебная схема' },
    ],
  };
}

function issue(draft: ReturnType<typeof doc>, profile: string, freeze: Doc = {}) {
  const installationPlan = installationProfile({ code: profile });
  return {
    ...draft, status: 'issued', passportNumber: draft.variant === 'short' ? '1' : '2',
    // У печати выпущенного экземпляра источником служит снимок, даже если доступно новое текущее значение.
    sectionDimensions: { length: 999, width: 999, photoId: draft.sectionDimensions.photoId },
    printSnapshot: {
      installationPlan, install: installationPlan.kind, effectiveImages: draft.effectiveImages,
      standardImages: draft.standardImages, readiness: { requiredImages: draft.requiredImages },
      sectionDimensions: draft.sectionDimensions, org: { name: 'Учебная организация' }, look: null, ...freeze,
    },
  };
}

function service(preview: Doc, profile: string, issued: Doc[] = []) {
  const passports = {
    installs: async () => new Map([[installId, { code: profile }]]),
    categoryRules: async () => new Map([['BLG', { requiredImages: '' }]]),
    previewDoc: async () => preview,
    findById: async (id: string) => ({ toObject: () => issued.find((item) => String(item._id) === id) }),
    issuedOfOrder: async () => ({ items: issued, orderNo: 'Учебный C327' }),
    markIssued: jest.fn(),
  };
  const connection = { collection: jest.fn((name: string) => {
    if (name !== 'photos') throw new Error(`Неожиданное чтение коллекции ${name}`);
    const images = preview.effectiveImages as ReturnType<typeof doc>['effectiveImages'] | undefined;
    return { find: () => ({ toArray: async () => (images ?? []).map(row => ({ _id: row.photoId, storageUrl: row.url })) }) };
  }) };
  const looks = { forPdf: async () => undefined, fromSnapshot: async () => undefined };
  const svc = new PassportPdfService(passports as never, looks as never, connection as never);
  Object.assign(svc, { styleOf: async () => ({}) });
  return { svc, passports, connection };
}

async function print(run: () => Promise<{ buf: Buffer }>, artifact?: string) {
  const text = jest.spyOn(PDFDocument.prototype, 'text');
  try {
    const { buf } = await run();
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const strings = text.mock.calls.map(([value]) => String(value));
    if (artifact && process.env.C327_PDF_OUT) {
      await mkdir(process.env.C327_PDF_OUT, { recursive: true });
      await writeFile(join(process.env.C327_PDF_OUT, artifact), buf);
    }
    return strings;
  } finally { text.mockRestore(); }
}

describe('C327: подпись размеров сечения у конкретной схемы в PDF', () => {
  let directory: string;
  const previous = process.env.UPLOAD_DIR;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'c327-pdf-'));
    process.env.UPLOAD_DIR = directory;
    const output = process.env.C327_PDF_OUT;
    if (output) await mkdir(output, { recursive: true });
    await Promise.all(Object.entries(await makeC327PassportArt()).map(async ([name, buffer]) => {
      await writeFile(join(directory, `${name}.png`), buffer);
      if (output) await writeFile(join(output, `${name}.png`), buffer);
    }));
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    ['short', 'EMBEDDED', shortPair, 'Круглая', 'Прямоугольная'],
    ['full', 'ON_SURFACE', fullPair, 'Прямоугольная', 'Круглая'],
  ] as const)('пара у своего фото в образце и снимке выданного %s', async (variant, profile, pair, selected, neighbor) => {
    const draft = doc(variant, profile);
    const selectedKind = installationProfile({ code: profile }).thirdImportKind;
    if (variant === 'full') {
      // Ссылка в тексте проверяет размещение по месту, короткий вариант — в приложении.
      draft.textSnapshot.description += ` Схема — {fig:${selectedKind}}.`;
    }
    const issued = issue(draft, profile);
    const state = service(draft, profile, [issued]);
    for (const lines of [
      await print(() => state.svc.preview('training', { variant, presentationVersion: 1 }), `${variant}-preview.pdf`),
      await print(() => state.svc.pdf(String(issued._id), { readOnly: true }), `${variant}-issued.pdf`),
    ]) {
      expect(lines.filter((line) => line.includes(pair))).toEqual([expect.stringMatching(new RegExp(`^${pair}\\nРисунок \\d+ — ${selected}`))]);
      expect(lines).toContainEqual(expect.stringContaining(dims));
      expect(lines).toContain('73,8');
      expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^Рисунок \\d+ — ${neighbor}`)));
      expect(lines.join('\n')).not.toContain('999 мм');
    }
    expect(state.passports.markIssued).not.toHaveBeenCalled();
  });

  it('заказ и повторная печать берут оба снимка, архив отдельно сохраняет первую пару', async () => {
    const short = issue(doc('short', 'EMBEDDED'), 'EMBEDDED');
    const full = issue(doc('full', 'ON_SURFACE'), 'ON_SURFACE');
    const state = service({}, 'BOLTED', [short, full]);
    const order = await print(() => state.svc.orderPdf('training', { readOnly: true }), 'order.pdf');
    expect(order.filter((text) => text.includes(shortPair))).toHaveLength(1);
    expect(order.filter((text) => text.includes(fullPair))).toHaveLength(1);
    expect(order.filter((text) => text.includes(dims))).toHaveLength(2);
    expect((await print(() => state.svc.pdf(String(full._id), { readOnly: true, mode: 'print' }), 'full-booklet.pdf')).filter((text) => text.includes(fullPair))).toHaveLength(1);
    const archive = await print(() => state.svc.archivePdf(short), 'short-archive.pdf');
    expect(archive.filter((text) => text.includes(shortPair))).toHaveLength(1);
    expect(archive.join('\n')).not.toContain(fullPair);
    expect(state.passports.markIssued).not.toHaveBeenCalled();
    expect(state.connection.collection).not.toHaveBeenCalled();
  });

  it('повторная печать нового снимка с той же схемой, но другой парой', async () => {
    const draft = doc('short', 'EMBEDDED');
    const before = issue(draft, 'EMBEDDED');
    const after = issue(draft, 'EMBEDDED', { sectionDimensions: { ...secondPair, photoId: ids.first } });
    const state = service({}, 'EMBEDDED', [after]);
    const reprint = await print(() => state.svc.pdf(String(after._id), { readOnly: true }), 'reprint-after-revision.pdf');
    expect(reprint.filter((line) => line.includes(fullPair))).toEqual([expect.stringContaining('Круглая учебная схема')]);
    expect(reprint.join('\n')).not.toContain(shortPair);
    expect(reprint).toContainEqual(expect.stringContaining(dims));
    const archive = await print(() => state.svc.archivePdf(before));
    expect(archive.filter((line) => line.includes(shortPair))).toHaveLength(1);
    expect(archive.join('\n')).not.toContain(fullPair);
  });

  it.each(['BOLTED', 'CONCRETE_POSTS', 'FENCE_POSTS'])('профиль %s не печатает данные А–А даже при совпадении фото', async (profile) => {
    const state = service(doc('short', profile), profile);
    expect((await print(() => state.svc.preview('training', { presentationVersion: 1 }))).join('\n')).not.toContain(shortPair);
  });

  it.each(['подмена', 'стандартная схема', 'нет файла', 'неверный вид', 'стандартный рисунок среди эффективных'])('отсутствие действительного связанного рисунка: %s', async (scenario) => {
    const draft = doc('short', 'EMBEDDED');
    const first = draft.effectiveImages[2];
    if (scenario === 'нет файла') first.url = '/uploads/missing.png';
    else if (scenario === 'неверный вид') first.kind = 'embedded_layout';
    else if (scenario === 'стандартный рисунок среди эффективных') Object.assign(first, { standard: true });
    else {
      draft.effectiveImages.splice(2, 1);
      if (scenario === 'стандартная схема') {
        draft.effectiveImages.pop();
        Object.assign(draft, { standardImages: [first] });
      }
    }
    const state = service(draft, 'EMBEDDED');
    const strings = await print(() => state.svc.preview('training', { presentationVersion: 1 }), scenario === 'стандартная схема' ? 'standard-without-pair.pdf' : undefined);
    expect(strings.join('\n')).not.toContain(shortPair);
    expect(strings).toContainEqual(expect.stringContaining(dims));
    if (scenario === 'стандартная схема') expect(strings).toContainEqual(expect.stringContaining('Схема фундамента'));
  });

  it('очистка, старый снимок без пары и отсутствие снимка книжки не подставляют данные из карточки', async () => {
    const draft = doc('short', 'EMBEDDED');
    const cleared = issue(draft, 'EMBEDDED', { sectionDimensions: null });
    const legacy = issue(draft, 'EMBEDDED', { sectionDimensions: undefined });
    for (const item of [cleared, legacy, { ...legacy, printSnapshot: undefined }]) {
      const state = service({}, 'EMBEDDED', [item]);
      const result = await print(() => state.svc.pdf(String(item._id), { readOnly: true }),
        item === cleared ? 'cleared.pdf' : undefined);
      expect(result.join('\n')).not.toMatch(/328 мм|999 мм/);
      expect(result).toContainEqual(expect.stringContaining(dims));
    }
  });

  it('прежний формат без снимка печатает только пару с действующей привязкой к установке', async () => {
    const draft = doc('short', 'EMBEDDED');
    const record = {
      ...issue(draft, 'EMBEDDED'), presentationVersion: undefined, printSnapshot: undefined,
      sectionDimensions: firstPair, sectionDimensionsInstallationId: installId, images: draft.effectiveImages,
      textSnapshot: {
        ...draft.textSnapshot,
        sections: [{ key: 'use', number: '1', title: 'Использование', items: [{ id: 'one', number: '1.1', bullet: false, text: 'Учебная запись.' }] }],
      },
    };
    const valid = service(draft, 'EMBEDDED', [record]);
    const actual = await print(() => valid.svc.pdf(String(record._id), { readOnly: true }));
    expect(actual.filter(line => line.includes(shortPair))).toHaveLength(1);
    const stale = service(draft, 'EMBEDDED', [{ ...record, sectionDimensionsInstallationId: new Types.ObjectId().toHexString() }]);
    const without = await print(() => stale.svc.pdf(String(record._id), { readOnly: true }));
    expect(without.join('\n')).not.toContain(shortPair);
  });
});
