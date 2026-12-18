import { apiBlob, captureRequestSession, session } from '../../core/api.js';
import { button, carousel, hint, posPic, stack } from '../../ui/kit/index.js';

// Закрытое фото не попадает в список вложений, ссылки для печати или общий кэш.
export function draftPhoto(product, thumb = false) {
  if (!product.draftPhoto || product.photo || product.photos?.length ||
      session.user?.organizationId || !session.sees('products')) return null;
  const scope = captureRequestSession();
  const box = stack(thumb ? posPic(null, 'sm') : hint('Загружаю фото…'));
  async function load() {
    try {
      scope.check();
      const { blob } = await apiBlob('/showcase/' + product.id + '/draft-photo', thumb ? { query: { thumb: 1 } } : {});
      if (blob.type !== 'image/jpeg' || !blob.size || blob.size > 4 * 1024 * 1024) throw new Error('Недоступное фото');
      const reader = new FileReader();
      reader.onload = () => {
        if (!box.isConnected || scope.signal.aborted) return;
        const photo = { url: reader.result };
        box.replaceChildren(thumb ? posPic(photo, 'sm') : carousel([photo]).el);
      };
      reader.onerror = failed;
      reader.readAsDataURL(blob);
    } catch { failed(); }
  }
  function failed() {
    if (thumb || !box.isConnected || scope.signal.aborted) return;
    box.replaceChildren(button({ label: 'Загрузить фото повторно', size: 'S', onClick: () => {
      box.replaceChildren(hint('Загружаю фото…'));
      load();
    } }));
  }
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    load();
  });
  observer.observe(box);
  return box;
}
