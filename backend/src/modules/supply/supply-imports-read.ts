import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { oid } from '../../common/list-query';
import { ourCompanies } from '../../common/our-companies';
import { sharedFind } from '../../common/shared-collections';
import type { StockScope } from '../../common/stock-scope';
import { cents, type FinancialRecord } from './invoice-financials';
import { intakeLineUid, prepareInvoiceIntake, restoreIntakeMaterialPlan } from './supply-invoice-intake-values';
import { eligibleForOrder, invoiceKey, invoiceSnapshot, wholeInvoice, type ImportInvoice } from './supply-imports-match';
import { addQueue, nativeImport, newImportViews } from './supply-imports-views';
import { historyAllowed, prepareMaxHistory } from './supply-max-history';
import type { SupplyImport } from './supply-imports.schema';
import type { SupplyInvoice } from './supply-invoice.schema';
import type { SupplyRequest } from './supply-request.schema';

type Models = {
  db: Connection; queue: Model<SupplyImport>; invoices: Model<SupplyInvoice>; requests: Model<SupplyRequest>;
};

// Для старых квитанций C169 префикс сам по себе ничего не говорит об источнике.
// В очередь попадают только оригиналы с тем же SHA и плательщиком.
function maxOrigin(inv: FinancialRecord, sources: Set<string>) {
  const sha = inv.intakeSourceSha256;
  if (!sha || !/^[a-f0-9]{64}$/.test(sha)) return false;
  return inv.intakeUid === 'max-' + sha || inv.intakeUid === 'maxfile-' + sha
    || (!!inv.intakeUid && sources.has(String(inv.payerCompanyId) + ':' + sha));
}

function maxSources(entries: Pick<SupplyImport, 'input'>[]) {
  return new Set(entries.filter(({ input }) => ['MAX', 'MAX_WEB'].includes(input.source) && input.sha256)
    .map(({ input }) => input.companyId + ':' + input.sha256));
}

// Исключения для доски, включая читателей без доступа к финансовому реестру.
// Снаружи возвращаем только фильтр, данные первички не передаются клиенту.
export async function pendingMaxOrders({ invoices, queue }: Models) {
  const headers = await invoices.find({ deletedAt: null, maxOrderConfirmedAt: null, maxHistory: { $ne: true },
    status: { $in: ['draft', 'issued'] }, intakeUid: { $type: 'string' } })
    .select('_id payerCompanyId +intakeUid +intakeSourceSha256').lean().exec();
  if (!headers.length) return [];
  const sources = maxSources(await queue.find({ 'input.source': { $in: ['MAX', 'MAX_WEB'] },
    'input.sha256': { $in: headers.map(h => h.intakeSourceSha256).filter(Boolean) } })
    .select('input.source input.companyId input.sha256').lean().exec());
  return headers.filter(h => maxOrigin(h, sources)).map(h => oid(String(h._id)));
}

export async function allowedCompanies(db: Connection, user: AuthenticatedUser) {
  return new Map((await ourCompanies(db)).filter(c => !user.organizationId || String(c.id) === user.organizationId)
    .map(c => [String(c.id), c.name]));
}

function byInvoice<T extends FinancialRecord>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = String(row.invoiceId);
    const group = groups.get(id) || [];
    group.push(row);
    groups.set(id, group);
  }
  return groups;
}

/** Проверка квитанции по исходным количествам. Для просмотра не нужен доступ к байтам PDF. */
export function verifiedReceipt(inv: FinancialRecord, requests: FinancialRecord[], current: ImportInvoice, hashes: Map<string, string>) {
  if (inv.status === 'cancelled' || !inv.intakeUid || !inv.intakeLines?.length || inv.intakeLines.length !== requests.length || inv.fileIds?.length !== 1
      || !inv.intakeSourceSha256 || hashes.get(String(inv.fileIds[0])) !== inv.intakeSourceSha256) return false;
  const prices: number[] = [];
  const byId = new Map(requests.map((r, i) => [String(r._id), { r, line: current.lines[i] }]));
  try {
    const lines = inv.intakeLines.map(({ requestId, rowKey }: { requestId: string; rowKey: string }) => {
      const pair = byId.get(String(requestId));
      const row = pair?.r;
      if (!pair || !row || row.deletedAt || row.status === 'cancelled' || !row.title || !row.unit
        || !Number.isFinite(row.priceHint) || row.clientUid !== intakeLineUid(inv.intakeUid, rowKey)
        || row.invoiceNo !== inv.no || !(row.invoiceDate instanceof Date) || !(inv.date instanceof Date)
        || row.invoiceDate.getTime() !== inv.date.getTime() || String(row.companyId) !== String(inv.payerCompanyId)
        || String(row.supplierId) !== String(inv.supplierId)) throw new Error('Изменилась строка');
      prices.push(row.priceHint);
      byId.delete(String(requestId));
      const meta = inv.financialLines[String(requestId)];
      return { rowKey, title: pair.line.title, qty: pair.line.quantity, unit: pair.line.unit,
        unitPrice: meta.sourceUnitPrice, amount: meta.sourceLineAmount };
    });
    const data = prepareInvoiceIntake({
      uid: inv.intakeUid, sourceSha256: inv.intakeSourceSha256, fileId: String(inv.fileIds[0]),
      supplierId: String(inv.supplierId), payerCompanyId: current.companyId, no: current.number,
      date: current.date, currency: inv.currency, gross: inv.amount, vatMode: inv.vatMode,
      vatRate: inv.vatRate ?? undefined, vatAmount: inv.declaredVatAmount ?? undefined, lines,
      materialPlan: restoreIntakeMaterialPlan(inv.intakeLines, requests.map(r => ({ ...r, _id: r._id }))),
    });
    return data.businessKey === inv.intakeBusinessKey && data.payloadHash === inv.intakePayloadHash
      && prices.every((price, i) => cents(price) === cents(data.pricesRub[i]));
  } catch {
    return false;
  }
}

export async function readImports(models: Models, user: AuthenticatedUser, scope: StockScope | null,
  session?: ClientSession, ids?: string[], sourceId?: string, summaryOnly = false): Promise<ReturnType<typeof newImportViews>> {
  const { db, invoices, requests, queue } = models;
  const views = newImportViews();
  const companies = await allowedCompanies(db, user);
  const allowUnknown = user.role === 'admin' && !user.organizationId && !scope;
  const companyFilter = { 'input.companyId': { $in: [...companies.keys(), ...(allowUnknown ? [null] : [])] } };
  const filter = ids ? { invoiceId: { $in: ids.map(id => oid(id)) } } : sourceId ? { _id: oid(sourceId) } : {};
  const initial = await queue.find({ ...companyFilter, ...filter }).session(session || null).lean().exec();
  const keys = initial.flatMap(q => q.businessKey ? [q.businessKey] : []);
  const sha = initial.flatMap(q => q.input.sha256 ? [q.input.sha256] : []);
  const entries = (ids || sourceId) && initial.length ? await queue.find({ ...companyFilter, $or: [
    { _id: { $in: initial.map(q => q._id) } }, { 'input.sha256': { $in: sha } }, { businessKey: { $in: keys } },
  ] }).session(session || null).lean().exec() : initial;
  const payers = [...companies.keys()].map(id => oid(id));
  const supplierIds = initial.flatMap(q => q.input.supplierId ? [oid(q.input.supplierId)] : []);
  const originalFiles = sha.length ? await db.db!.collection('photos').find({ sha256: { $in: sha } },
    { projection: { _id: 1, sha256: 1 }, session }).toArray() : [];
  // На маленьком наборе (счётчик, подтверждение, сверка) не загружаем все счета поставщика.
  // Дату для бизнес-ключа берём за те же сутки UTC, что и invoiceKey, включая старые записи со временем.
  const legacy: FinancialRecord[] = ids || sourceId ? initial.flatMap(({ input, businessKey }) => {
    if (!businessKey || !input.date || !input.supplierId || !input.companyId) return [];
    const day = new Date(input.date);
    return [{ supplierId: oid(input.supplierId), payerCompanyId: oid(input.companyId),
      date: { $gte: day, $lt: new Date(day.getTime() + 86400000) } }];
  }) : [{ supplierId: { $in: supplierIds } }];
  const alternatives: FinancialRecord[] = [
    { _id: { $in: initial.flatMap(q => q.invoiceId ? [q.invoiceId] : []) } },
    ...legacy, { intakeSourceSha256: { $in: sha } }, { intakeBusinessKey: { $in: keys } },
    { fileIds: { $in: originalFiles.map(f => f._id) } },
  ];
  if (!sourceId) alternatives.push({ intakeUid: { $type: 'string' }, ...(ids ? { _id: { $in: ids.map(id => oid(id)) } } : {}) });
  const headers = await invoices.find({ payerCompanyId: { $in: payers }, $or: alternatives })
    .setOptions({ includeSoftDeleted: true }).session(session || null)
    .select('no date createdAt createdBy updatedAt supplierId payerCompanyId amount currency exchangeRate confirmedAmountRub vatMode vatRate declaredVatAmount financialLines deliveryAmount status version fileIds paymentAccountingVersion paymentSnapshot reconciliationRequired reconciliationReason undatedPaymentEvidence deletedAt +maxOrderConfirmedAt +intakeUid +intakeSourceSha256 +intakeLines +intakePayloadHash +intakeBusinessKey maxHistory orderInWork paidAt paidAmount sourcePaidAmount receiptBoundaryAt paymentAdjustments.operation undatedPaymentCommands.action')
    .lean().exec();
  const wanted = new Set(keys);
  const needed = new Set(initial.map(q => String(q.invoiceId)));
  const originals = new Set(originalFiles.map(p => String(p._id)));
  const shas = new Set(sha);
  const relevant = headers.filter(inv => wanted.has(invoiceKey(inv) || '') || wanted.has(inv.intakeBusinessKey || '') || needed.has(String(inv._id))
    || shas.has(inv.intakeSourceSha256 || '') || inv.fileIds?.some(f => originals.has(String(f)))
    || (!sourceId && inv.intakeUid && (!ids || ids.includes(String(inv._id)))));
  const live = relevant.filter(i => !i.deletedAt);
  const invoiceIds = live.map(i => i._id);
  const suppliers = await db.db!.collection('organizations').find({
    _id: { $in: [...supplierIds, ...live.flatMap(i => i.supplierId ? [i.supplierId] : [])] },
    deletedAt: null, isOurCompany: { $ne: true }, type: 'supplier',
  }, { projection: { shortName: 1, name: 1 }, session }).toArray();
  const names = new Map(suppliers.map(s => [String(s._id), String(s.shortName || s.name || '')]));
  const files = relevant.flatMap(i => i.fileIds || []);
  const photos = files.length ? await db.db!.collection('photos').find({ _id: { $in: files } },
    { projection: { sha256: 1, deletedAt: 1 }, session }).toArray() : [];
  const hashes = new Map(photos.map(p => [String(p._id), String(p.sha256 || '')]));
  const originalsLive = new Map(photos.filter(p => !p.deletedAt).map(p => [String(p._id), String(p.sha256 || '')]));
  const rows = invoiceIds.length ? await requests.find({ deletedAt: null, invoiceId: { $in: invoiceIds } })
    .select('invoiceId invoiceNo invoiceDate companyId supplierId materialId article color title unit qty priceHint categoryId status receiptOrderedQty receivedQty receivedAt updatedAt clientUid maxHistory orderInWork paid paidAt receivedTo +receiveUid')
    .sort({ _id: 1 }).session(session || null).lean().exec() : [];
  const lines = byInvoice(rows);
  const materialIds = rows.flatMap(r => r.materialId ? [new Types.ObjectId(String(r.materialId))] : []);
  const materials = materialIds.length ? await sharedFind(db.db!.collection('materials'), 'materials',
    { _id: { $in: materialIds } }, { projection: { name: 1, invoiceName: 1, unit: 1, colors: 1, categoryId: 1, article: 1, deletedAt: 1 },
      includeDeleted: true, findOptions: { session } }).toArray() : [];
  const cards = new Map(materials.map(m => [String(m._id), m]));
  const payments = byInvoice(invoiceIds.length ? await db.db!.collection('supplyinvoicepayments').find({
    invoiceId: { $in: invoiceIds }, deletedAt: null,
  }, { projection: { invoiceId: 1, state: 1, amount: 1, sourceAmount: 1, updatedAt: 1 }, session }).sort({ _id: 1 }).toArray() : []);
  const visible = new Map<string, ImportInvoice>();
  const canReadGoods = sectionOpen(openSectionsFor(user), 'stock');
  const historyCandidates = new Set<string>();
  const candidates = new Set<string>();
  for (const inv of live) {
    const id = String(inv._id);
    const positions = lines.get(id) || [];
    if (!canReadGoods && inv.intakeLines?.some(line => line.plan)) continue;
    if (!wholeInvoice(inv, positions, cards, scope)) continue;
    if (!summaryOnly && !sourceId && canReadGoods && !scope && user.role === 'admin'
        && historyAllowed(inv, positions, payments.get(id) || [])) historyCandidates.add(id);
    const current = invoiceSnapshot(inv, positions, cards, payments.get(id) || [],
      companies.get(String(inv.payerCompanyId))!, names.get(String(inv.supplierId)) || '');
    // Недействительная квитанция блокирует и повторную привязку через очередь другого источника.
    if (inv.intakeUid) {
      if (!verifiedReceipt(inv, positions, current, originalsLive)) {
        current.reason = [current.reason, 'Изменились реквизиты или позиции подтверждённого импорта'].filter(Boolean).join('. ');
      }
      if (!inv.maxOrderConfirmedAt && !inv.maxHistory
        && ['draft', 'issued'].includes(inv.status) && positions.length > 0
        && positions.every(p => p.status === 'ordered' && !p.paid && !p.receivedQty)
        && eligibleForOrder(current)) candidates.add(id);
      if (!sourceId) nativeImport(views, inv, current);
    }
    visible.set(id, current);
  }
  // После смены плательщика исходный ключ C169 сохраняется, даже если у
  // повторного скана другой SHA. Из чужих счетов нужны только признаки совпадения.
  const unavailable = new Set<string>();
  const unavailableKeys = new Set<string>();
  if (sha.length) {
    const hidden = await queue.find({ 'input.sha256': { $in: sha }, 'input.companyId': { $nin: companyFilter['input.companyId'].$in } })
      .select('input.sha256 -_id').session(session || null).lean().exec();
    for (const q of hidden) if (q.input.sha256) unavailable.add(q.input.sha256);
  }
  if (sha.length || keys.length) {
    const outside = await invoices.find({ payerCompanyId: { $nin: payers }, $or: [
      { intakeBusinessKey: { $in: keys } }, { intakeSourceSha256: { $in: sha } }, { fileIds: { $in: originalFiles.map(f => f._id) } },
    ] }).setOptions({ includeSoftDeleted: true }).select('+intakeBusinessKey +intakeSourceSha256 fileIds -_id').session(session || null).lean().exec();
    const digest = new Map(originalFiles.map(f => [String(f._id), String(f.sha256)]));
    for (const inv of outside) {
      if (inv.intakeBusinessKey && wanted.has(inv.intakeBusinessKey)) unavailableKeys.add(inv.intakeBusinessKey);
      if (inv.intakeSourceSha256) unavailable.add(inv.intakeSourceSha256);
      for (const file of inv.fileIds || []) {
        const hash = digest.get(String(file));
        if (hash) unavailable.add(hash);
      }
    }
  }
  const auditMax = allowUnknown && (!user.keyScope || user.keyScope.access === 'max-invoices')
    && !session && !ids && !sourceId && !summaryOnly;
  addQueue(views, entries, relevant, visible, companies, names, !scope, hashes, !scope && user.role === 'admin',
    unavailable, unavailableKeys, auditMax, candidates);
  if (!sourceId && !summaryOnly && views.maxSources.size) await prepareMaxHistory(db, views, historyCandidates, session);
  return views;
}
