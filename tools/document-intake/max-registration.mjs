/** Адаптер выделенного загрузчика ASUS. Запись только через первичную регистрацию MAX. */
const id = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const normalized = name => String(name || '').toLowerCase().replace(/["«»„“”‟]/gu, '').replace(/\s+/gu, ' ').trim();
const guard = (condition, reason) => { if (!condition) throw Error(reason); };

async function party(api, facts, own) {
  // Не принимаем первую карточку за единственную при неполном ответе справочника.
  const list = await api.get('/organizations', { search: facts.inn, page: 1, limit: 100 });
  guard(Array.isArray(list?.items) && list.total === list.items.length, 'incomplete-directory');
  const matches = list.items.filter(row => row.inn === facts.inn);
  if (!matches.length && !own) return undefined;
  const row = matches[0];
  const value = row?.id ?? row?._id;
  guard(matches.length === 1 && id(value) && !row.deletedAt && row.isActive !== false
    && Boolean(row.isOurCompany) === own, 'party-conflict');
  if (!own) {
    guard([row.type].flat().includes('supplier') && [row.name, row.shortName, row.fullName]
      .some(name => normalized(name) === normalized(facts.name)), 'supplier-conflict');
  }
  return value;
}

// Вызывать только после prepare (PDF, SHA, проверка обоих ИНН, плательщика, сумм и группы).
export async function resolveMaxParties(api, proposal) {
  const { seller, buyer } = proposal;
  guard(typeof seller?.name === 'string' && normalized(seller.name) && seller.inn && buyer?.inn
    && seller.inn !== buyer.inn && !proposal.doubts?.length, 'party-details');
  const payerCompanyId = await party(api, buyer, true);
  const supplierId = await party(api, seller, false);
  return { payerCompanyId, supplierId };
}

export async function registerMax(api, source, proposal) {
  guard(source.source === 'MAX_WEB' && id(source.companyId) && !source.version, 'source');
  const before = await resolveMaxParties(api, proposal);
  guard(before.payerCompanyId === source.companyId && before.supplierId === source.supplierId, 'supplier-changed');
  const receipt = await api.post('/supply/imports/register', {
    ...source, supplierInn: proposal.seller.inn, supplierName: proposal.seller.name.trim(),
  });
  guard(id(receipt?.id) && !receipt.supplierPending, 'supplier-review');
  const parties = await resolveMaxParties(api, proposal);
  guard(id(parties.supplierId) && parties.payerCompanyId === source.companyId
    && (!source.supplierId || source.supplierId === parties.supplierId), 'supplier-recheck');
  return parties;
}

// Повторяем только чтение. Результат неопределённой записи сверяет следующий цикл по прежнему UID.
export async function readMax(read, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  try { return await read(); }
  catch (error) {
    if (!['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']
      .includes(error?.cause?.code) && error?.name !== 'TimeoutError'
      && !/^http-50[234]$/.test(error?.message)) throw error;
    await pause(1200);
    return read();
  }
}
