import { PdfImage, PdfOrg, PdfPassport } from './passport-pdf';
import { ComposedSection } from './passport-compose';
import { InstallParts, MaintenanceTable } from './passport-compose-parts';

export interface PdfImageV2 extends PdfImage { refCode?: string; sectionDimensionsCaption?: string }
export interface PdfPassportV2 extends PdfPassport {
  presentationVersion?: number;
  variant?: string;
  /** ПС-1.1: снимок short учитывает ручные модули, в том числе пустой список. */
  shortModules?: true;
  compositionPresentation?: 'tree' | 'both';
  status?: string;
  seatWidth?: number; seatHeight?: number; supports?: number; shipVolume?: number;
  passportCategory?: string;
  ageFrom?: number | null; ageTo?: number | null; heightMin?: number | null; heightMax?: number | null;
  weightMax?: number | null; maxUsers?: number | null; foundationDepth?: number | null; modules?: Array<{ name: string; dims?: string; qty: number; photoId?: string }> | null;
  /** C142: состав из дерева изделия. Нет поля — лист как у выпущенного раньше (только modules). */
  compositionSheet?: Array<{ word: string; label: string; qty: number; unit?: string; children?: unknown[] }> | null;
  fallHeight?: number | null; serviceLifeYears?: number | null;
  certificate?: { number?: string; until?: string; hasEac?: boolean } | null;
}
/** Снимок текста (V2Text) — терпимо к неполным старым снимкам. */
export interface PdfV2Text {
  gameEquipment?: import('./passport-game-equipment').GameEquipment | null;
  exerciseInstructions?: import('../../common/passport/exercise-instructions').ExerciseSnapshot;
  sections: ComposedSection[];
  description?: string; purpose?: string; rules?: string[];
  maintenance?: MaintenanceTable[]; install?: Partial<InstallParts>;
  /** Раскладка PDF: 2 — нумерация в один проход, один «Монтаж» (passport-numbering.ts); нет поля — как печаталось раньше. */
  layout?: number;
  /** C096: таблица размеров новых выпусков; без метки старый выпущенный паспорт сохраняет прежний вид. */
  sizeLayout?: number;
}
export interface PdfV2Style { color?: string; categoryName?: string; icons?: string[] }
/** Поля набора в пунктах: слева, справа, сверху, снизу. */
export interface PdfBox { l: number; r: number; t: number; b: number }
/**
 * Бланк фирмы (C076). Нет обоих JPEG — печать как раньше, цвет не применяется.
 * Картинка вкладывается в PDF один раз и рисуется на своих страницах.
 */
export interface PdfLook {
  cover?: Buffer | null;
  page?: Buffer | null;
  color?: string | null;
  coverBox?: PdfBox | null;
  pageBox?: PdfBox | null;
}
export interface PdfV2Input {
  review?: boolean;
  passport: PdfPassportV2;
  org: PdfOrg | null;
  text: PdfV2Text;
  images: Partial<Record<string, PdfImageV2[]>>;
  /** Только черновик: подписанные места обязательных рисунков, которых ещё нет или файл не читается. */
  missingImages?: Array<{ kind: string; label: string }>;
  style?: PdfV2Style;
  logo?: Buffer; seal?: Buffer; signature?: Buffer;
  /** Миниатюры дефектов для таблиц ТО: photoId → картинка (Э6d). */
  defectImages?: Record<string, Buffer>;
  /** C095: рисунки модулей сборного изделия: photoId → картинка. */
  moduleImages?: Record<string, Buffer>;
  withStamp: boolean;
  mode: 'pages' | 'print';
  /** НМ: надпись поперёк каждой страницы — «ЧЕРНОВИК» (без номера) / «АННУЛИРОВАН». */
  watermark?: string;
  /** Чёрно-белый: без цвета категории и заливки шапки обложки — для печати на ч/б принтере (решение пользователя 2026-10-22). */
  mono?: boolean;
  /** Бланк и цвет фирмы. Нет — прежний чёрно-белый вид. */
  look?: PdfLook;
}

export const NEUTRAL_COLOR = '#546E7A';
export const MONO_COLOR = '#000';

