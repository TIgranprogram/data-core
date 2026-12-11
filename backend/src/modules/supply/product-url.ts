import { BadRequestException } from '@nestjs/common';

/** Проверяем новую внешнюю ссылку, сохраняем исходное написание и параметры. */
export function productUrl(value: string | null | undefined): string | undefined {
  const clean = value?.trim();
  if (!clean) return undefined;
  try {
    if (/^https?:\/\//i.test(clean) && !/[\s\\\u0000-\u001f\u007f]/u.test(clean)) {
      const parsed = new URL(clean);
      if (parsed.hostname && !parsed.username && !parsed.password) return clean;
    }
  } catch { /* единая ошибка для неподдерживаемой схемы и битого адреса */ }
  throw new BadRequestException('Укажите полную ссылку на товар, начиная с http:// или https://');
}
