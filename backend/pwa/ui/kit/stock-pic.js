import { photoSource, photoUrl } from '../../core/photo-url.js';
import { h } from '../../core/dom.js';

export function pic(photo, { fallback } = {}) {
  const source = fallback ? photoSource([photo, ...fallback]) : null;
  const src = source?.src || photoUrl(photo?.thumb || photo?.url);
  return src ? h('img', { class: 'pic', src, alt: '', loading: 'lazy', draggable: 'false', onerror: (event) => {
    if (!source?.advance(event.currentTarget)) event.currentTarget.remove();
  } }) : null;
}
