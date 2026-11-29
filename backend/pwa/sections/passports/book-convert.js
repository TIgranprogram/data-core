/**
 * C141: старый образец → книжный вид по явному действию (admin/director).
 * Номер, статус и история сохраняются; дальше паспорт правится в книжке.
 */
export async function convertBook(row, { ask, lock, post, after, notify }) {
  const ok = await ask('Перевести в новый вид?',
    'Паспорт станет редактируемым. PDF будет собран по новому образцу: другая нумерация и разделы. Номер паспорта и предыдущие редакции сохраняются.',
    { okText: 'Перевести' });
  if (!ok) return false;
  await lock(() => post('/passports/' + row.id + '/convert-to-book', { method: 'POST', body: { variant: row.variant === 'short' ? 'short' : 'full' } }));
  await after();
  notify('Паспорт переведён в новый вид — теперь его можно править.');
  return true;
}