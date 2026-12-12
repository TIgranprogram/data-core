// Общие слои открываются в body. Более новый слой управляет клавиатурой и стоит выше предыдущего.
const selector = '.modal-back, .lightbox, .pm';
const top = () => [...document.body.children].findLast(node => node.matches(selector));

export function isTopBodyLayer(layer) {
  return top() === layer;
}

export function mountBodyLayer(layer, backdrop = null) {
  const previous = top();
  document.body.append(...(backdrop ? [backdrop, layer] : [layer]));
  if (!previous) return;

  const z = node => Number.parseInt(getComputedStyle(node).zIndex, 10) || 0;
  const previousZ = z(previous);
  if (backdrop && z(backdrop) <= previousZ) backdrop.style.zIndex = String(previousZ + 1);
  const below = backdrop ? Math.max(previousZ, z(backdrop)) : previousZ;
  if (z(layer) <= below) layer.style.zIndex = String(below + 1);
}
