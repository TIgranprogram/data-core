import { h } from '../core/dom.js';
import { qty as fmt } from '../core/format.js';
import { mobile } from '../ui/kit/index.js';
import { lookupCode } from './qr.js';

const { screen, bigButton, error, scan, scanSupported } = mobile;
const mismatch = 'Позиция не совпадает с QR-кодом. Проверьте наклейку или выберите позицию вручную.';

/** Один экземпляр на открытый склад. Каждый переход и закрытие раздела вызывают cancel. */
export function createStockQr({ call, show, failed, home, issue, receive, unitOf, artOf }) {
  let active;
  const cancel = () => {
    const previous = active;
    active = null;
    previous?.stop?.();
  };

  async function resolve(task, text, onItem, back, retry, manual) {
    if (active !== task) return;
    let item, message;
    try {
      const result = await lookupCode(text);
      if (active !== task) return;
      if (!result.ok) message = result.message;
      else if (result.data.entityType !== 'S') message = 'Этот код не для склада. Наведите на наклейку позиции склада.';
      else {
        const id = result.data.id;
        if (typeof id === 'string' && /^[a-f\d]{24}$/i.test(id)) {
          item = await call('/stock/items/' + id, { fresh: true });
        }
        if (!item || item.id !== id) message = mismatch;
      }
    } catch (e) {
      if (active === task) show(screen({ back, body: [failed(e, retry)] }));
      return;
    }
    if (active !== task) return;
    if (message) {
      show(screen({ back, body: [error(message)], foot: bigButton({ label: manual, tone: 'neutral', onClick: back }) }));
      return;
    }
    onItem(item);
  }

  const scanBtn = (onItem, back) => scanSupported() ? bigButton({
    label: 'Сканировать QR', tone: 'neutral',
    onClick: () => {
      const close = () => { if (active === scanner) { cancel(); back(); } };
      const scanner = scan({
        onCancel: close,
        onCode: text => resolve(scanner, text, onItem, back, back, 'Найти вручную'),
      });
      show(screen({ title: 'Наведите на QR-код', back: close, body: [scanner.el] }));
      active = scanner;
    },
  }) : null;

  const preview = it => show(screen({ title: it.name, back: home, body: [
    h('p', null, `На складе: ${fmt(it.quantity)} ${unitOf(it)}${artOf(it) ? ' · ' + artOf(it) : ''}`),
    bigButton({ label: 'Выдать', onClick: () => issue(it) }),
    bigButton({ label: 'Принять', tone: 'neutral', onClick: () => receive(it) }),
  ] }));

  const fromCode = text => {
    show(screen({ body: [h('div', { class: 'm-empty' }, 'Загружаю…')] }));
    const task = {};
    active = task;
    return resolve(task, text, preview, home, () => fromCode(text), 'Выбрать из списка');
  };

  return { scanBtn, fromCode, cancel };
}
