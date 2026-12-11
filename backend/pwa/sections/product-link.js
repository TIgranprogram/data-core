import { link } from '../ui/kit/basics.js';

/** Историческая строка остаётся видимой, даже если открыть её как веб-адрес нельзя. */
export function productLink(value) {
  if (!value) return null;
  const href = productHref(value);
  return link({ label: value, href, target: '_blank', wrap: true });
}

export function productHref(value) {
  if (!/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
