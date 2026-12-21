import { api, apiFile, apiBlob, session } from '../../core/api.js';
import { go } from '../../core/router.js';
import { button, openPdfPreview, modal, buildForm, openPopMenu } from '../../ui/kit/index.js';
import { toast, toastError } from '../../ui/kit/toast.js';
import { offerHistory } from '../offer-source.js';
import { openOfferPack } from '../offer-pack.js';
import { offerEditorButton } from './editor.js';

/** Наши фирмы для КП — с «только для КП» (Приват-деал и т. п.); в Деньгах их нет. */
export const ourCompanies = () => api('/offers/companies').then((r) => (Array.isArray(r) ? r : r?.items || [])).catch(() => []);

export const pdf = async (r) => { const name = await apiFile(`/offers/${r.id}/pdf`, { fallback: `КП-${r.number || 'без-номера'}.pdf` }); toast(`Скачан: ${name}`); };

export const preview = (r) => openPdfPreview({ title: `КП ${r.number || ''}`.trim(), load: () => apiBlob(`/offers/${r.id}/pdf`, { fallback: `КП-${r.number || 'без-номера'}.pdf` }) });
/** «Копия для другой фирмы»: выбор фирмы + наценка, % → открыть новую копию-черновик. */
async function copyDialog(r) {
  const companies = await ourCompanies();
  const f = buildForm([
    { key: 'companyId', label: 'Наша фирма', type: 'select', required: true, choose: true, wide: true, options: companies.map((c) => ({ value: c.id, label: c.name })) },
    { key: 'markupPercent', label: 'Наценка, %', type: 'number', hint: 'От −50 до 100. Цены строк округлятся до рубля' },
    { note: 'Копия — черновик с бланком выбранной фирмы; заказчик, объект и строки те же.' },
  ], { companyId: r.companyId, markupPercent: '0' });
  const id = await modal({ title: 'Создать копию', okText: 'Создать копию', body: f.el, onOk: async () => {
    const res = f.read();
    if (res.errors) throw new Error('Заполните отмеченные поля');
    const n = res.values.markupPercent ?? 0;
    if (n < -50 || n > 100) throw new Error('Наценка — от −50 до 100 %');
    const c = await api(`/offers/${r.id}/copy`, { method: 'POST', body: { companyId: res.values.companyId, markupPercent: n } });
    return c?.id || c?._id || true;
  } });
  if (id && id !== true) { toast('Копия создана'); go('offers', { open: id }); }
}

export function extraActions(r) {
  if (!session.canMoney) return [];
  const items = [{ label: 'История версий', more: true, run: () => modal({
    title: 'История версий', body: offerHistory(r), okText: 'Закрыть', cancelText: '',
  }) }];
  if (session.canEditOrders && !r.legal && !r.issuedFrom) items.push(
    { label: 'Создать копию', more: true, run: () => copyDialog(r) },
    { label: 'КП от других фирм', more: true, run: () => openOfferPack(r.id) });
  return items;
}

export function registryActions(r, ctx) {
  if (!session.canMoney) return [];
  const items = extraActions(r).map(({ label, run }) => ({ label, onSelect: () => Promise.resolve().then(run).catch(toastError) }));
  const more = button({ label: 'Ещё', size: 'S', onClick: () => openPopMenu({ anchor: more, groups: [{ items }] }) });
  return [button({ label: 'Просмотр PDF', size: 'S', onClick: () => preview(r) }),
    button({ label: 'Скачать PDF', size: 'S', onClick: () => pdf(r).catch(toastError) }),
    more, offerEditorButton(r, ctx)].filter(Boolean);
}
