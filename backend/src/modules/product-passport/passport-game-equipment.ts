import { legacyTemplateToBlocks, type PassportTextBlock } from './passport-compose';
import type { DictRec } from './passport-compose-parts';
import type { PdfV2Text, PdfV2Style } from './passport-pdf-v2-types';
import { PASSPORT_TEXTS_V2 } from './passport-texts.v2';

export type GameEquipment = 'footballGoal' | 'volleyballPosts';

const equipmentCodes: Record<string, GameEquipment> = {
  MINI_FOOTBALL_GOAL: 'footballGoal', VOLLEYBALL_POSTS: 'volleyballPosts',
};

const normalizeName = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/ё/g, 'е');
const otherEquipment = /гимнастическ|турник|брусь|рукоход|воркаут|лестниц|тренажер|спортивный комплекс/u;
const netName = /^(?:(?:(?:волейбольн|футбольн|защитн)(?:ая|ые)\s+)?сетк[аи]|комплект\s+сеток)(?:\s|$)/u;
const mixedBallGames = (name: string) => /ворота/u.test(name) && /волейбольн/u.test(name) && /стойк[аи]/u.test(name);

/** Старые карточки без связанного вида: название должно называть само изделие, а не сетку или запчасть к нему. */
function namedEquipment(value: unknown): GameEquipment | null {
  const name = normalizeName(value);
  if (otherEquipment.test(name) || mixedBallGames(name)) return null;
  if (/^(?:ворота\s+(?:(?:для\s+)?(?:мини[-\s]?)?футбол|для\s+игры\s+в\s+футбол)|(?:мини[-\s]?)?футбольные\s+ворота)/u.test(name)) return 'footballGoal';
  if (/^(?:стойк[аи]\s+(?:волейбольн|для\s+волейбол)|волейбольн(?:ая|ые)\s+стойк[аи])/u.test(name)) return 'volleyballPosts';
  return null;
}

export function gameEquipment(category: unknown, name: unknown, elements: DictRec[] = []): GameEquipment | null {
  const productName = normalizeName(name);
  if (category !== 'WRK' || netName.test(productName) || otherEquipment.test(productName) || mixedBallGames(productName)) return null;
  const kinds = elements.filter(e => !['part', 'fastener'].includes(String(e.kind ?? '')));
  if (!kinds.length) return namedEquipment(name);
  const found = kinds.map(e => equipmentCodes[String(e.code ?? '')] ?? namedEquipment(e.name));
  return found[0] && found.every(g => g === found[0]) ? found[0] : null;
}

const equipmentUse: Record<GameEquipment, string> = {
  footballGoal: 'Не пользуйтесь незакреплёнными воротами. Запрещается висеть на перекладине ворот и раскачивать ворота.',
  volleyballPosts: 'Запрещается забираться на стойки и висеть на волейбольной сетке.',
};
const equipmentCheck: Record<GameEquipment, string> = {
  footballGoal: 'Перед игрой проверяют крепление ворот и состояние рамы.',
  volleyballPosts: 'Перед игрой проверяют крепление стоек и исправность устройства натяжения сетки.',
};

const defaults = new Map(legacyTemplateToBlocks(PASSPORT_TEXTS_V2.WRK).map(b => [`${b.sectionKey}/${b.key}`, b.text]));
const general = 'Настоящий паспорт распространяется на спортивное оборудование для занятий с собственным весом: ';
const genericGeneral = 'Настоящий паспорт распространяется на спортивное оборудование для игры с мячом: ';
const allGeneral = PASSPORT_TEXTS_V2.ALL.sections.find(s => s.key === 'general')?.paragraphs.find(t => t.includes('ограничений по возрасту, массе и числу пользователей'));

/** Узнаём только типовые строки. На старом снимке переменные уже подставлены; свои тексты оставляем дословно. */
function gameParagraph(game: GameEquipment, section: string, key: string, text: string): string | null {
  if (section === 'general' && key === 'p1' && text.startsWith(general)) return genericGeneral + text.slice(general.length);
  if (section === 'general' && text === allGeneral) return 'За безопасное состояние изделия после установки отвечает эксплуатант (владелец).';
  const id = `${section}/${key}`;
  const knownLimit = id === 'use/p1' && /^Одновременно на изделии занимаются не более (?:\d+(?:[.,]\d+)?|\[\{maxUsers\} не заполнено\]) чел\.$/.test(text);
  if (!knownLimit && defaults.get(id) !== text) return text;
  if (id === 'use/p1') return equipmentUse[game];
  if (id === 'checks/p1') return equipmentCheck[game];
  if (section === 'checks' && ['p2', 'p3'].includes(key)) return null;
  if (section === 'use' && !['p9', 'p10'].includes(key)) return null;
  return text;
}

export function gameBlocks(blocks: PassportTextBlock[], game: GameEquipment): PassportTextBlock[] {
  return blocks.flatMap(b => {
    const text = gameParagraph(game, b.sectionKey, b.key, b.text);
    if (text === null) return [];
    return [text === b.text ? b : { ...b, text, when: undefined }];
  });
}

/** Исключительно для действующей печати. archivePdf передаёт свою сохранённую редакцию мимо этого преобразования. */
export function currentGameText<T extends PdfV2Text>(p: { name?: unknown; passportCategory?: unknown }, snap: T): T {
  if (snap.gameEquipment !== undefined || p.passportCategory !== 'WRK') return snap;
  // Место осмотра может быть частью многосекционного комплекса. У старого снимка используем вид самого изделия.
  const game = namedEquipment(p.name);
  if (!game) return snap;
  return { ...snap, gameEquipment: game, sections: snap.sections.map(section => ({ ...section, items: section.items.flatMap(item => {
    if (('edited' in item && item.edited) || item.src === 'manual' || item.src === 'product') return [item];
    const text = gameParagraph(game, section.key, item.key, item.text);
    return text === null ? [] : [text === item.text ? item : { ...item, text }];
  }) })) };
}

/** Пиктограммы старого печатного снимка уже содержат число вместо метки. */
export function gamePrintStyle(style: PdfV2Style | undefined, game: GameEquipment | null | undefined): PdfV2Style | undefined {
  if (!game) return style;
  return { ...style, categoryName: 'Спортивное оборудование для игры с мячом', icons: style?.icons?.filter(s =>
    !/^Не более \d+(?:[.,]\d+)? (?:человек|чел\.) одновременно[.!]?$/i.test(s.trim())
    && s !== 'Не толкайте и не раскачивайте других пользователей') };
}
