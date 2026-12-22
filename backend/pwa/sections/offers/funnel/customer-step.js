import { attachCombo, button, hint, section, stack, textInput } from '../../../ui/kit/index.js';
import { fetchLastOffer, loadOfferParties, partyOptions } from '../../offer-memory.js';

/**
 * Шаг 1 «Заказчик»: поле с подсказками (недавние, контрагенты). Прошлое КП заказчика (условия, цены строк)
 * подтягивается молча и ложится в S.last / S.prices; видна одна строка «как в прошлом КП», вопросов нет.
 *   customerStep(S, { onDone }) → { el, focus }
 */
const key = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru-RU');

export function customerStep(S, { onDone, onPrices }) {
  const src = { options: [] };
  const field = textInput({ label: 'Заказчик', placeholder: 'Кому: название заказчика', max: 300, value: S.customer });
  const input = field.input;
  const note = hint('');
  note.hidden = true;
  const need = hint('Впишите заказчика, чтобы перейти дальше.', 'danger');
  need.hidden = true;
  const none = hint('Подсказок пока нет — впишите название заказчика сами.');
  none.hidden = true;
  let seq = 0;
  let pending, timer;
  const askLast = async (my) => {
    const d = await fetchLastOffer({ customer: input.value, counterpartyId: S.partyId });
    if (my !== seq) return;
    S.last = d; S.prices = new Map((d?.prices || []).map((p) => [String(p.productId), Number(p.unitPrice)]));
    note.hidden = !d;
    onPrices?.();
    if (d) note.textContent = `Условия и цены — как в прошлом КП № ${d.number}.`;
  };
  const sync = () => {
    const hit = src.options.find((o) => key(o.label) === key(input.value) && o.value);
    const partyId = hit ? String(hit.value) : '';
    if (S.customer === input.value && S.partyId === partyId) return;
    S.customer = input.value;
    S.partyId = partyId;
    const my = ++seq;
    clearTimeout(timer);
    pending = null;
    S.last = null;
    S.prices = new Map();
    note.hidden = true;
    onPrices?.();
    timer = setTimeout(() => { pending = askLast(my); }, 400);
  };
  attachCombo(input, { options: () => src.options, onPick: (o) => { input.value = o.label; sync(); } });
  input.addEventListener('input', sync);
  loadOfferParties().then((r) => { src.options = partyOptions(r.parties, r.recent); none.hidden = !!src.options.length; });
  const next = button({ label: 'Дальше — изделия', kind: 'primary', onClick: async () => {
    sync();
    need.hidden = !!S.customer.trim();
    if (!need.hidden) { input.focus(); return; }
    const my = seq;
    clearTimeout(timer);
    pending ??= askLast(my);
    await pending;
    if (my === seq && next.isConnected) onDone();
  } });
  const el = section({ title: 'Заказчик', open: true, tone: 'main', body: [stack(field.el, none, note, need, next)] });
  return { el, focus: () => input.focus() };
}
