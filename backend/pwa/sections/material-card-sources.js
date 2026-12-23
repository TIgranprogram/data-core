import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, money, qty } from '../core/format.js';
import { current, patch } from '../core/router.js';
import { canOpen } from '../core/route-access.js';
import { actions, button, hint, link, row, section, stack } from '../ui/kit/index.js';
import { busyBlock, failBlock } from '../ui/kit/busy.js';
import { openCard } from '../ui/kit/card.js';
import { toastError } from '../ui/kit/toast.js';
import { gallery } from '../ui/kit/card-gallery.js';
import { ordered } from './item-orders.js';
import { productLink } from './product-link.js';

const ENTRY_COUNT = 20;

// Обычный переход сохраняет список и фильтры. Скопированная ссылка открывает сам документ.
function sourceLink(material, label, id, of = 'requests') {
  const href = (of === 'invoicecard' ? '#requests?tab=invoices&of=invoicecard&open=' : '#requests?open=') + encodeURIComponent(id);
  return link({ label, href, onClick: event => {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    const { section, params } = current();
    if ((params.of || section) !== 'stock' || params.open !== material.id) return;
    event.preventDefault();
    patch({ of, open: id, new: undefined, draftLines: undefined, fill: undefined }, { kind: 'card' });
  } });
}

function invoiceLine(item) {
  const amount = value => [qty(value), item.unit].filter(Boolean).join(' ');
  if (!(Number(item.receivedQty) > 0)) return amount(item.qty);
  const received = 'Принято ' + amount(item.receivedQty);
  return item.status === 'received' ? received : 'Осталось ' + amount(item.qty) + ' · ' + received;
}

const priceInfo = (offer) => session.canMoney && offer.priceHint != null
  ? [money(offer.priceHint) + ' ₽', offer.priceDate ? date(offer.priceDate) : null].filter(Boolean).join(' · ')
  : null;

function lazyRows({ title, path, query, allowed, empty, render, controls }) {
  const box = stack();
  let page = 1;
  let loaded = false;
  const load = async (target = 1) => {
    if (!allowed) {
      box.replaceChildren(hint('Доступ к источнику ограничен'));
      return;
    }
    box.replaceChildren(busyBlock(title));
    try {
      const data = await api(path, { query: { ...query, page: target, limit: ENTRY_COUNT } });
      page = data.page || target;
      const refresh = () => load(page);
      const pages = Math.ceil(data.total / ENTRY_COUNT);
      box.replaceChildren(
        controls?.(refresh) || '',
        ...data.items.map((item) => render(item, refresh)),
        data.items.length ? '' : hint(empty),
        pages > 1 ? actions(
          button({ label: 'Назад', size: 'S', disabled: page <= 1, onClick: () => load(page - 1) }),
          hint(`${page} из ${pages}`),
          button({ label: 'Дальше', size: 'S', disabled: page >= pages, onClick: () => load(page + 1) }),
        ) : '',
      );
    } catch (error) {
      box.replaceChildren(error.status === 403 ? hint('Доступ к источнику ограничен') :
        failBlock(error, () => load(target), { text: 'Не удалось загрузить список' }));
    }
  };
  const block = section({ title, body: box });
  block.addEventListener('toggle', () => {
    if (block.open && !loaded) { loaded = true; void load(); }
  });
  return block;
}

async function showOffer(event, material, refresh, offerId) {
  const parent = event.currentTarget.closest('.drawer');
  try {
    const { supplierCatalog, offerForMaterial } = await import('./supplier-catalog.js');
    if (!parent?.isConnected) return;
    if (offerId) openCard(supplierCatalog, { id: offerId, parent }, { changed: refresh, close() {} });
    else openCard(offerForMaterial(material), { mode: 'create', parent }, { changed: refresh, close() {} });
  } catch (error) { toastError(error, 'открыть предложение'); }
}

export function materialOfferSection(material) {
  return lazyRows({
    title: 'Предложения поставщиков',
    path: '/supply/catalog/items',
    query: { materialId: material.id },
    allowed: canOpen(session, 'suppliercatalog') || canOpen(session, 'requests'),
    empty: 'Предложений пока нет',
    controls: (refresh) => canOpen(session, 'suppliercatalog') && (session.isAdmin || (session.canEdit && !session.user?.warehouseIds?.length && !session.user?.stockCategoryIds?.length)) ? button({
      label: 'Добавить предложение', kind: 'primary', size: 'S', onClick: (event) => showOffer(event, material, refresh),
    }) : null,
    render: (offer, refresh) => row({
      title: canOpen(session, 'suppliercatalog') ? link({ label: offer.supplierName || offer.name, onClick: (event) => showOffer(event, material, refresh, offer.id) }) : offer.supplierName || offer.name,
      side: hint(priceInfo(offer) || ''),
      below: stack(hint(offer.vendorArticle || (offer.article?.startsWith('manual:') ? '' : offer.article) || ''), productLink(offer.productUrl)),
    }),
  });
}

// Только связь конкретной позиции с документом. Имя поставщика и остаток не доказывают покупку.
export function materialInvoices(material) {
  if (!material.id || !canOpen(session, 'requests')) return null;
  const box = stack(), invoices = new Map();
  const block = section({ title: 'Счета по позиции', tone: 'money', body: box });
  let loaded = false;
  function invoiceRow({ invoice, lines }) {
    const label = invoice.invoiceNo ? 'Счёт № ' + invoice.invoiceNo : 'Счёт без номера';
    return row({
      title: sourceLink(material, label, invoice.invoiceId, 'invoicecard'), wrap: true,
      meta: [invoice.invoiceDate && date(invoice.invoiceDate), invoice.supplierName, invoice.companyName && 'Наша компания — ' + invoice.companyName,
        invoice.invoiceStatus === 'draft' && 'Черновик'].filter(Boolean).join(' · '),
      side: hint([...lines.values()].join(' + ')),
    });
  }
  async function load(page) {
    const progress = busyBlock('Счета по позиции');
    box.replaceChildren(...Array.from(invoices.values(), invoiceRow), progress);
    try {
      const result = await api('/supply/requests', { query: { materialId: material.id, page, limit: 100 } });
      for (const item of result.items) {
        if (item.materialId !== material.id || !item.invoiceId || !item.invoiceStatus ||
            item.deletedAt || item.status === 'cancelled' || item.invoiceStatus === 'cancelled') continue;
        if (!invoices.has(item.invoiceId)) invoices.set(item.invoiceId, { invoice: item, lines: new Map() });
        invoices.get(item.invoiceId).lines.set(item.id, invoiceLine(item));
      }
      const more = result.page * result.limit < result.total;
      const sorted = [...invoices.values()].sort((a, b) =>
        String(b.invoice.invoiceDate || '').localeCompare(String(a.invoice.invoiceDate || '')));
      box.replaceChildren(...sorted.map(invoiceRow));
      if (more) box.append(button({ label: 'Показать ещё', size: 'S', onClick: () => load(page + 1) }));
      else if (!sorted.length) box.append(hint('Связанных счетов нет.'));
    } catch (e) {
      progress.replaceWith(e.status === 403 ? hint('Нет доступа к счетам') :
        failBlock(e, () => load(page), { text: 'Не удалось загрузить счета' }));
    }
  }
  block.addEventListener('toggle', () => {
    if (block.open && !loaded) { loaded = true; void load(1); }
  });
  return block;
}

export function materialRequestLinks(material) {
  return lazyRows({
    title: 'Ссылки из заявок',
    path: '/supply/requests/product-links/' + encodeURIComponent(material.id),
    allowed: canOpen(session, 'requests') || canOpen(session, 'stock'),
    empty: 'В связанных заявках ссылки отсутствуют',
    render: (source) => {
      const title = source.num ? `Заявка №${source.num}` : 'Заявка без номера';
      return row({
        title: canOpen(session, 'requests') ? sourceLink(material, title, source.requestId) : title,
        side: hint(source.supplierName || (source.supplierId ? 'Поставщик не указан по имени' : 'Без поставщика')),
        below: h('div', null, productLink(source.productUrl)),
      });
    },
  });
}

const photoKey = value => String(value ?? '').trim().toLocaleUpperCase('ru');

// Фото заявки становится фотографией существующего товара только по явной команде.
// Одновременный GET с блоком «Заказано» объединяется в core/api.
export function materialPhotoFallback(material, ctx) {
  const box = stack(hint('Фото товара не добавлено'));
  if (!canOpen(session, 'requests')) return box;
  ordered(material.id).then(async ({ open }) => {
    if (!box.isConnected || open.length !== 1) return;
    const [order] = open;
    const name = photoKey(material.name);
    if (!order.id || !order.num || !name || photoKey(order.title) !== name) return;
    const id = encodeURIComponent(order.id);
    const request = await api('/supply/requests/' + id, { fresh: true });
    if (!box.isConnected || request.maxHistory || request.id !== order.id || request.materialId !== material.id
        || !['in_progress', 'requested', 'ordered'].includes(request.status)
        || request.num !== order.num || photoKey(request.title) !== name
        || photoKey(request.unit) !== photoKey(material.unit)
        || (request.article && photoKey(request.article) !== photoKey(material.article))
        || (request.color && photoKey(request.color) !== photoKey(material.color))) return;
    const photos = request.photos?.filter(photo => photo?.url);
    if (!photos?.length) return;
    const preview = gallery(photos);
    box.replaceChildren(
      sourceLink(material, 'Из заявки №' + request.num, request.id),
      preview,
      session.canEdit && photos.every(photo => photo.id) && ctx?.setRow ? button({ label: 'Сохранить фото в товаре', size: 'S', onClick: async event => {
        const control = event.currentTarget, photoId = preview.currentPhoto().id;
        control.disabled = true;
        try {
          await ctx.run(async () => {
            const saved = await api('/stock/items/' + encodeURIComponent(material.id) + '/photos', {
              method: 'POST', body: { photoId }, noWait: true,
            });
            if (saved?.id !== material.id || !saved.photos?.some(photo => photo.id === photoId)) {
              throw new Error('Проверьте фото в карточке товара');
            }
            if (box.isConnected) await ctx.setRow(saved);
          });
        } catch (error) { toastError(error, 'сохранить фото товара'); }
        finally { control.disabled = false; }
      } }) : null);
  }).catch(error => {
    if (box.isConnected && error.status !== 403 && error.status !== 404) box.append(hint('Не удалось проверить фото заявки'));
  });
  return box;
}
