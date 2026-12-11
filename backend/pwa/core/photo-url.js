import { PREFIX } from './api.js';

export function photoUrl(value) {
  if (!value) return null;
  if (/^(https?:|blob:|data:)/i.test(value) || (PREFIX && value.startsWith(PREFIX + '/'))) return value;
  return PREFIX + value;
}

/** Проверяем только варианты снимков, переданные вызывающим в нужном порядке. */
export function photoSource(photos) {
  const sources = new Map();
  for (const photo of photos.filter(Boolean)) for (const value of [photo.thumb, photo.url]) {
    const url = photoUrl(value);
    if (url && !sources.has(url)) sources.set(url, photo);
  }
  const entries = [...sources];
  let at = 0;
  return {
    get src() { return entries[at]?.[0]; },
    get photo() { return entries[at]?.[1]; },
    advance(image) {
      at++;
      if (!entries[at]) return false;
      image.src = entries[at][0];
      return true;
    },
  };
}
