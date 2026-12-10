import { PREFIX } from './api.js';

export function photoUrl(value) {
  if (!value) return null;
  if (/^(https?:|blob:|data:)/i.test(value) || (PREFIX && value.startsWith(PREFIX + '/'))) return value;
  return PREFIX + value;
}
