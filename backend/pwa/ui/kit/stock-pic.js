import { photoSource } from '../../core/photo-url.js';
import { h } from '../../core/dom.js';

export function pic(photo, { fallback, cls = 'pic', empty = null } = {}) {
  const image = typeof photo === 'string' ? { thumb: photo } : photo;
  const source = photoSource([image, ...(fallback ?? [])]);
  const src = source.src;
  return src ? h('img', { class: cls, src, alt: '', loading: 'lazy', draggable: 'false', onerror: ({ currentTarget }) => {
    if (source.advance(currentTarget)) return;
    if (empty) currentTarget.replaceWith(empty);
    else currentTarget.remove();
  } }) : empty;
}
