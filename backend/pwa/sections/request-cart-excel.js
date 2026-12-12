import { captureRequestSession, session } from '../core/api.js';
import { button, toast } from '../ui/kit/index.js';
import { busyBtn } from '../ui/kit/busy.js';
import { errText } from '../ui/kit/errors.js';
import { refreshCatalogItems } from './request-catalog-position.js';
import { cartSpreadsheet, downloadCartSpreadsheet } from './request-cart-output.js';

const LABEL = 'Скачать Excel';
const WAIT = 'Готовим Excel…';

export function createCartExcel({ currentRows, numberOf, suppliers, currentItems }) {
  let running = false, currentButton, disabled = false, stop;
  return {
    get running() { return running; },
    button(blocked) {
      disabled = blocked;
      stop?.();
      currentButton = button({ label: LABEL, disabled: blocked,
        onClick: event => this.run(true, event.currentTarget) });
      if (running) stop = busyBtn(currentButton, WAIT);
      return currentButton;
    },
    async run(withPhotos, control) {
      if (running || !session.access) return;
      const request = captureRequestSession('GET');
      const sameSession = () => {
        if (!session.access) return false;
        try { request.check(); return true; }
        catch { return false; }
      };
      const hadFocus = control && document.activeElement === control;
      running = true;
      if (currentButton) stop = busyBtn(currentButton, WAIT);
      try {
        const rows = structuredClone(currentRows());
        const companies = structuredClone(suppliers);
        const articles = currentItems() ?? await new Promise((resolve, reject) => refreshCatalogItems(resolve, reject));
        if (!sameSession()) return;
        const data = cartSpreadsheet(rows, numberOf, companies, articles, withPhotos);
        if (!withPhotos) {
          downloadCartSpreadsheet(data.columns, data.lines);
          return;
        }
        const { exportCartWithPhotos } = await import('./request-cart-photo-xlsx.js');
        if (!sameSession()) return;
        const result = await exportCartWithPhotos(data, request.signal, sameSession);
        if (!result.cancelled && sameSession() && result.skipped) {
          toast('Фото пропущены: ' + result.skipped + ' из ' + data.lines.length, { tone: 'warn' });
        }
      } catch (error) {
        if (!sameSession()) return;
        toast('Не удалось скачать Excel', { error: true, sub: errText(error) });
        if (hadFocus) requestAnimationFrame(() => {
          const active = document.activeElement;
          if (control.isConnected && !control.disabled && (active == null || active === document.body || active === control)) {
            control.focus({ preventScroll: true });
          }
        });
      } finally {
        stop?.();
        stop = null;
        running = false;
        if (currentButton) currentButton.disabled = disabled;
      }
    },
  };
}
