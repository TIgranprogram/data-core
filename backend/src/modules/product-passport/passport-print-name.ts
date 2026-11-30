import type { Doc } from './passport-consts';
import { followsProduct, instanceManualText } from './passport-from-product';
import { presentPrint } from './passport-print-file';

/** Поля для той же проекции имени, что у черновика при печати, включая защиту его способа установки. */
export const PRINT_NAME_FIELDS = {
  name: 1, productId: 1, status: 1, presentationVersion: 1, variant: 1, manualText: 1, instanceManualText: 1,
  passportCategory: 1, installationTypeId: 1, kindId: 1, textChoices: 1, 'printFile.path': 1, 'printFile.originalName': 1,
};

export type DraftNameReader = (passport: Doc) => Promise<unknown>;
const text = (name: unknown) => typeof name === 'string' && name.trim() ? name : null;

/** При переименовании изделия только для отличающихся автоматических черновиков нужна проверка живого наследования. */
export async function changedDraftNames(passports: Doc[], products: Doc[], read: DraftNameReader) {
  const byId = new Map(products.map(product => [String(product._id), product]));
  const changed = passports.filter(passport => {
    if (!followsProduct(passport) || instanceManualText(passport).includes('name') || presentPrint(passport).printSource === 'file') return false;
    const product = byId.get(String(passport.productId));
    // Связь позиции могла измениться: черновик по-прежнему печатается по своему productId.
    if (!product) return true;
    const candidate = text(product.name)?.trim();
    return !!candidate && candidate !== passport.name;
  });
  const names = new Map<string, string | null>();
  // Печать учитывает настройки экземпляра. Для одинаковых проекций достаточно одного чтения изделия.
  const reads = new Map<string, Promise<unknown>>();
  const fields = Object.keys(PRINT_NAME_FIELDS).filter(field => !field.startsWith('printFile.'));
  for (let at = 0; at < changed.length; at += 8) {
    await Promise.all(changed.slice(at, at + 8).map(async passport => {
      const key = JSON.stringify(fields.map(field => passport[field]));
      let result = reads.get(key);
      if (!result) {
        result = read(passport);
        reads.set(key, result);
      }
      names.set(String(passport._id), text(await result));
    }));
  }
  return names;
}

export function printedTitle(passport: Doc | undefined, productName: unknown, drafts?: Map<string, string | null>) {
  if (!passport) return { printName: text(productName)?.trim() || null, printFileName: null };
  const file = presentPrint(passport);
  if (file.printSource === 'file') return { printName: null, printFileName: file.printFile.name };
  const id = String(passport._id);
  const name = drafts?.get(id);
  return { printName: name === undefined ? text(passport.name) : name, printFileName: null };
}
