import { buildV2Text } from './passport-v2-text';
import { PASSPORT_TEXTS_V2 } from './passport-texts.v2';
import { currentGameText, gameEquipment, gamePrintStyle, type GameEquipment } from './passport-game-equipment';
import { missingKeyed } from './passport-rules';
import { editSnapshotItem } from './passport-snapshot-edit';
import type { DictRec } from './passport-compose-parts';
import type { PdfV2Text } from './passport-pdf-v2-types';
import PDFDocument from 'pdfkit';
import { PassportPdfService } from './passport-pdf.service';

const build = (name: string, kind?: DictRec, maxUsers?: number) => {
  const used = new Set<string>();
  const passport = { name, passportCategory: 'WRK', elements: kind ? ['kind'] : [], maxUsers, joints: ['welds'] };
  const text = buildV2Text({ passport, all: PASSPORT_TEXTS_V2.ALL, own: PASSPORT_TEXTS_V2.WRK,
    dicts: { elements: kind ? [{ ...kind, id: 'kind' }] : [] }, usedFields: used });
  return { used, passport, text };
};
const sectionText = (snap: PdfV2Text) => snap.sections.flatMap(s => s.items.map(i => i.text)).join('\n');
const wrong = /собственным весом|для упражнений|местах хвата|брусьев|не более \d+ чел|разминку|приземления|расшатыва/i;
const examples: Array<[GameEquipment, string, string, string]> = [
  ['footballGoal', 'MINI_FOOTBALL_GOAL', 'Ворота мини-футбольные с закладными стаканами', 'крепление ворот'],
  ['volleyballPosts', 'VOLLEYBALL_POSTS', 'Стойки волейбольные с механизмом натяжения ВСУ-89', 'крепление стоек'],
];

describe('ПС-03/05: правила по виду игрового инвентаря', () => {
  it.each(examples)('%s: источник вида, краткий и полный выпуск, правила и осмотр самого изделия', (game, code, name, check) => {
    const { used, passport, text } = build('Артикул без названия вида', { code, name: 'Изделие', inspect: 'Осмотр игрового изделия', usageRules: 'Правило изделия', traits: 'bars' });
    expect(text.gameEquipment).toBe(game);
    expect(sectionText(text)).toContain(check);
    expect(sectionText(text)).not.toMatch(wrong);
    expect(text.rules).toEqual(['Правило изделия']);
    expect(text.maintenance[0].rows[0].what).toBe('Осмотр игрового изделия');
    expect(used.has('maxUsers')).toBe(false);
    for (const variant of ['short', 'full'] as const) {
      const missing = missingKeyed({ ...passport, textSnapshot: text }, { requiredFields: 'maxUsers — Лимит\nserviceLifeYears' }, { variant });
      expect(missing.some(m => m.key === 'maxUsers')).toBe(false);
      expect(missing.some(m => m.key === 'serviceLifeYears')).toBe(true);
    }
    expect(build(name).text.gameEquipment).toBe(game);
  });

  it.each(['Сетка для ворот мини-футбольных', 'Сетка волейбольная', 'Волейбольная сетка', 'Брусья гимнастические'])('%s не получает паспорт ворот или стоек', name => {
    expect(gameEquipment('WRK', name, [{ code: 'VOLLEYBALL_POSTS' }])).toBeNull();
    expect(build(name).text.gameEquipment).toBeNull();
  });

  it('у брусьев собственные правила и требование числа пользователей остаются', () => {
    const { text, used, passport } = build('Брусья гимнастические', { code: 'BARS', name: 'Брусья', traits: 'bars' });
    expect(sectionText(text)).toContain('собственным весом');
    expect(used.has('maxUsers')).toBe(true);
    expect(missingKeyed({ ...passport, textSnapshot: text }).map(m => m.key)).toContain('maxUsers');
  });

  it('ворота внутри спортивного комплекса не снимают ограничения со всего комплекса при повторной печати', () => {
    const text = build('Спортивный комплекс', { code: 'BARS', name: 'Брусья', traits: 'bars' }, 2).text;
    delete text.gameEquipment;
    const snap: PdfV2Text = { ...text, maintenance: [{ period: 'ежедневно', rows: [
      { where: 'Ворота мини-футбольные', what: 'Рама', measure: '', tolerance: '' },
      { where: 'Гимнастическая лестница', what: 'Крепёж', measure: '', tolerance: '' },
    ] }] };
    for (const name of ['Спортивный комплекс: ворота с лестницей', 'Ворота футбольные с гимнастической лестницей', 'Ворота футбольные и волейбольные стойки']) {
      expect(currentGameText({ name, passportCategory: 'WRK' }, snap)).toBe(snap);
      expect(gameEquipment('WRK', name, [{ code: 'MINI_FOOTBALL_GOAL' }])).toBeNull();
    }
  });

  it.each(examples)('%s: типовые строки старого снимка корректируются в копии, ручной пункт и исходник сохранены', (game, _code, name, check) => {
    const doc = build('Брусья гимнастические', undefined, 2);
    const legacy = { ...doc.text };
    delete legacy.gameEquipment;
    const sections = editSnapshotItem(legacy.sections, 'use', 'p4', 'Указание для поставляемого изделия.');
    const snap = { ...legacy, sections: sections as PdfV2Text['sections'] };
    const before = JSON.stringify(snap);
    const current = currentGameText({ name, passportCategory: 'WRK' }, snap);
    expect(current.gameEquipment).toBe(game);
    expect(sectionText(current)).toContain(check);
    expect(sectionText(current)).toContain('Указание для поставляемого изделия.');
    expect(sectionText(current)).not.toMatch(wrong);
    expect(JSON.stringify(snap)).toBe(before);
    expect(currentGameText({ name, passportCategory: 'WRK' }, current)).toBe(current);
  });

  it('пиктограммы уже подставленного лимита удаляются вместе с правилом о раскачивании пользователей', () => {
    const style = { categoryName: 'Воркаут', icons: ['Не более 2 человек одновременно', 'Не толкайте и не раскачивайте других пользователей', 'Осмотрите крепления'] };
    expect(gamePrintStyle(style, 'volleyballPosts')).toMatchObject({ icons: ['Осмотрите крепления'] });
    expect(gamePrintStyle(style, null)).toBe(style);
  });

  it('повторная печать двух старых экземпляров через одиночный PDF, заказ и стенд; архив воспроизводит исходные фразы', async () => {
    const docs = examples.map(([, , name], i) => {
      const text = build(name, { code: 'BARS', name: 'Брусья', traits: 'bars' }, i + 1).text;
      delete text.gameEquipment;
      return { _id: String(640 + i), name, status: 'issued', passportCategory: 'WRK', passportNumber: String(640 + i),
        presentationVersion: 1, variant: 'short', maxUsers: i + 1, textSnapshot: text,
        printSnapshot: { effectiveImages: [], standardImages: [], readiness: { requiredImages: [] }, org: { name: 'Изготовитель' },
          style: { categoryName: 'Воркаут', icons: [`Не более ${i + 1} человек одновременно`] } } };
    });
    const h = { findById: async (id: string) => ({ toObject: () => docs.find(d => d._id === id) }),
      issuedOfOrder: async () => ({ items: docs, orderNo: '1' }) };
    const service = new PassportPdfService(h as never, { fromSnapshot: async () => ({}) } as never, {} as never);
    const writes = jest.spyOn(PDFDocument.prototype, 'text');
    const printed = () => writes.mock.calls.map(([text]) => String(text)).join('\n');
    const before = JSON.stringify(docs);
    try {
      for (const doc of docs) {
        writes.mockClear();
        const { buf } = await service.pdf(doc._id, { readOnly: true });
        expect(buf.subarray(0, 4).toString()).toBe('%PDF');
        expect(printed()).toContain(doc.name);
        expect(printed()).not.toMatch(/собственным весом|местах хвата|[Пп]ользователей одновременно|[Нн]е более [12] (чел|человек)/);
        writes.mockClear();
        await service.stand(doc._id, true);
        expect(printed()).not.toMatch(/Воркаут|[Нн]е более [12] человек/);
      }
      writes.mockClear();
      const order = await service.orderPdf('1', { readOnly: true });
      expect(order.count).toBe(2);
      expect(printed()).toContain('крепление ворот');
      expect(printed()).toContain('крепление стоек');
      expect(printed()).not.toMatch(wrong);
      writes.mockClear();
      await service.archivePdf(docs[0]);
      expect(printed()).toContain('собственным весом');
      expect(printed()).toContain('Не более 1 человек одновременно');
      expect(JSON.stringify(docs)).toBe(before);
    } finally { writes.mockRestore(); }
  });
});
