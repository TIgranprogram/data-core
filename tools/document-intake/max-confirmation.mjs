import path from 'node:path';
import { findReview, reviewStatus } from './analysis.mjs';
import { apiAddress, authorize, connectApi, findAutomaticDuplicate, makeInvoicePayload } from './api.mjs';
import { accountingFile, cutoff, readMaxHistory, readMaxReceipt, receiptGroups, resolveAppearance, sourceTime } from './max-origin-date.mjs';
import { cents, supplierTotals } from './proposal.mjs';
import { IntakeError, exists, jsonAtomic, lock, openRoot, readJson, sha256, uid } from './store.mjs';

const oid = value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
const problem = message => new IntakeError('QUESTION', message);
const signature = value => sha256(JSON.stringify(value));
const batchFile = (store, owner, target) => path.join(store.root, '.intake', 'max-preview-' + signature([owner,target]) + '.json');
const exactText = s => typeof s === 'string' && s.normalize('NFC').trim();
function lineKey(title, unit, qty, unitPrice, amount) {
  if (!exactText(title) || !exactText(unit) || ![qty,unitPrice,amount].every(Number.isFinite) || qty <= 0 || unitPrice < 0 || amount < 0) return null;
  return JSON.stringify([exactText(title), exactText(unit), qty, unitPrice, amount]);
}
const agrees = (stored, expected) => stored == null || stored === expected;
function matchingLines(invoice, doc, boundOriginal = false) {
  const { proposal } = doc, id = invoice.id ?? invoice._id;
  if (!oid(id) || invoice.partial !== false || !agrees(invoice.currency,'RUB') || proposal.currency !== 'RUB'
    || !proposal.lines?.length || proposal.lines.length !== invoice.requests?.length) return null;
  if (invoice.requests.some(r => !r || !oid(r.id ?? r._id) || r.invoiceId !== id || r.deletedAt || r.status === 'cancelled')) return null;
  if (new Set(invoice.requests.map(r => r.id ?? r._id)).size !== invoice.requests.length) return null;
  const left = [...proposal.lines], verified = [];
  for (const remote of invoice.requests) {
    const lineId = remote.id ?? remote._id, stored = invoice.financialLines?.[lineId] || {};
    if (!boundOriginal && (stored.sourceUnitPrice == null || stored.sourceLineAmount == null)) return null;
    const candidates = left.filter(line => {
      const {gross,tax} = supplierTotals([line],proposal.vat);
      return exactText(line.title) === exactText(remote.title) && exactText(line.unit) === exactText(remote.unit) && line.qty === remote.qty &&
        remote.priceHint === gross/100 && agrees(stored.sourceUnitPrice,line.unitPrice) && agrees(stored.sourceLineAmount,line.amount) &&
        agrees(stored.vatMode,proposal.vat.mode) && agrees(stored.vatRate,proposal.vat.mode === 'none' ? 0 : proposal.vat.rate) &&
        agrees(stored.declaredVatAmount,tax/100);
    });
    if (!candidates.length || new Set(candidates.map(r => lineKey(r.title,r.unit,r.qty,r.unitPrice,r.amount))).size !== 1) return null;
    const original = candidates[0];
    left.splice(left.indexOf(original),1);
    verified.push({ id:lineId,title:remote.title,qty:remote.qty,unit:remote.unit,priceHint:remote.priceHint,sourceUnitPrice:original.unitPrice,sourceLineAmount:original.amount });
  }
  return verified.sort((a,b) => a.id.localeCompare(b.id));
}

async function candidate(store, row, history, api, owner, target) {
  const receipt = await readMaxReceipt(store, row.hash);
  if (!receiptGroups(receipt).length) return null;
  const found = await findReview(store, row.arrivalId), { draft, bytes } = found;
  if (draft.owner !== owner || draft.target !== target || receipt.size !== bytes.length) throw problem('Не подтверждена связь владельца, контура и оригинала.');
  const appeared = resolveAppearance(row.hash, receipt, history);
  if (!appeared) throw problem('Не подтверждена дата появления в MAX или охват обеих групп.');
  const p = draft.proposal;
  if (!['checked','existing','uploaded'].includes(draft.state) || draft.issues.length || p?.kind !== 'supplier_invoice' || p.revision
    || !exactText(p.number) || !/^\d{4}-\d{2}-\d{2}$/.test(p.date) || p.currency !== 'RUB' || !Number.isFinite(p.gross) || p.gross <= 0
    || !oid(draft.parties?.supplierId) || !oid(draft.parties?.payerCompanyId) || !p.lines?.length) throw problem('Нужна сверка поставщика, плательщика, суммы и позиций.');
  if (!['none','included','excluded'].includes(p.vat?.mode) ||
    (p.vat.mode !== 'none' && ![0,5,7,10,20,22].includes(p.vat.rate)) ||
    p.lines.some(r => !lineKey(r.title,r.unit,r.qty,r.unitPrice,r.amount) || cents(r.qty * r.unitPrice) !== cents(r.amount))) throw problem('Суммы, НДС или единицы строк требуют проверки.');
  const totals = supplierTotals(p.lines,p.vat);
  if (totals.gross !== cents(p.gross) || (p.vat.amount != null && totals.tax !== cents(p.vat.amount))) throw problem('Итог и НДС не сходятся с исходными строками.');
  const doc = { ...draft, bytes };
  let metadataMatch;
  const matched = await findAutomaticDuplicate(api, doc, (invoice, source) => {
    metadataMatch = !invoice.fileIds?.length && !invoice.files?.length && matchingLines(invoice,source);
    return Boolean(metadataMatch);
  });
  const expectedLines = matched && (metadataMatch || matchingLines(matched,doc,true));
  if (matched && (!expectedLines || matched.intakeSourceSha256 && matched.intakeSourceSha256 !== row.hash
    || matched.reconciliationRequired || matched.paymentState === 'partial' || matched.requiresPaymentDate ||
    (matched.paidAmount > 0 && matched.paidAmount !== p.gross) || (matched.sourcePaidAmount > 0 && matched.sourcePaidAmount !== p.gross))) throw problem('Состав строк, сумма или состояние платежа требуют проверки.');
  const { currency,vatMode,vatRate,vatAmount,lines } = makeInvoicePayload(doc);
  const details = {currency,vatMode,...(vatRate != null && {vatRate}),...(vatAmount != null && {vatAmount})};
  if (!matched) details.lines = lines;
  else {
    if (!Number.isSafeInteger(matched.version) || matched.version < 0 || !agrees(matched.vatMode,vatMode) ||
      !agrees(matched.vatRate,vatMode === 'none' ? 0 : vatRate) || !agrees(matched.declaredVatAmount,totals.tax/100) ||
      (metadataMatch && !agrees(matched.calculatedVatAmount,totals.tax/100)) || !agrees(matched.confirmedAmountRub,p.gross) ||
      (metadataMatch && (matched.currency !== 'RUB' || !matched.vatMode || (vatMode !== 'none' && matched.vatRate == null)))) throw problem('Версия или сведения НДС сайта расходятся с первичным документом.');
    details.expectedVersion = matched.version;
    details.expectedLines = expectedLines;
  }
  return { name: row.name, arrivalId: row.arrivalId, invoiceId: matched ? matched.id ?? matched._id : null, stage: appeared.stage, sourceGroups: receiptGroups(receipt),
    input: { sourceKey: row.hash, sourceSha256: row.hash, appearedAt: appeared.appearedAt, no: p.number, date: p.date,
      gross: p.gross, supplierId: draft.parties.supplierId, payerCompanyId: draft.parties.payerCompanyId, ...details },
    proof: signature([draft.version,p.lines,matched?.requests.map(line => [line.id ?? line._id,line.status,line.qty,line.sourceLineAmount ?? line.lineAmount]).sort()]) };
}

async function operation(options, dependencies, work) {
  const store = await openRoot(options.root, { create:false }), target = apiAddress(options.apiBase);
  const release = await lock(store.root);
  try {
    if (!options.owner) throw new IntakeError('AUTH','Войдите в Пульт.');
    const api = (dependencies.connect || connectApi)(options);
    return await work(store, target, api);
  } finally { await release(); }
}

function validateAck(value, item) {
  return oid(value?.invoiceId) && (!item.invoiceId || value.invoiceId === item.invoiceId) && value.sourceKey === item.input.sourceKey && value.sourceSha256 === item.input.sourceSha256
    && value.appearedAt === item.input.appearedAt && value.stage === item.stage &&
    (item.stage === 'received_direct' ? value.receivedDate === '2026-11-30' : value.receivedDate == null);
}
async function applyOne(store, api, owner, target, item) {
  const file = accountingFile(store, owner, target, item.input.sourceKey), previous = await readJson(file);
  if (previous && previous.state !== 'rejected' && (previous.owner !== owner || previous.target !== target || signature(previous.item) !== signature(item))) throw problem('Состав ранее начатого подтверждения изменился.');
  if (previous?.state === 'sent' && validateAck(previous.result,item)) return;
  const input = item.input;
  const fields = ['sourceKey','sourceSha256','appearedAt','supplierId','payerCompanyId','no','date','gross','currency','vatMode','vatRate','vatAmount'];
  if (!item.invoiceId) fields.push('lines');
  else fields.push('expectedLines','expectedVersion');
  if ((item.invoiceId !== null && !oid(item.invoiceId)) || !/^[a-f0-9]{64}$/.test(input.sourceKey) || input.sourceKey !== input.sourceSha256
    || Object.keys(input).some(key => !fields.includes(key)) || !oid(input.supplierId) || !oid(input.payerCompanyId)
    || typeof input.no !== 'string' || input.no.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)
    || !sourceTime(input.appearedAt) || !Number.isFinite(input.gross) || input.gross <= 0
    || input.currency !== 'RUB' || !['none','included','excluded'].includes(input.vatMode)
    || (item.invoiceId && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || !Array.isArray(input.expectedLines) || !input.expectedLines.length || input.expectedLines.some(line =>
      !line || Object.keys(line).some(key => !['id','title','qty','unit','priceHint','sourceUnitPrice','sourceLineAmount'].includes(key)) || !oid(line.id)
      || !Number.isFinite(line.priceHint) || line.priceHint < 0 || !lineKey(line.title,line.unit,line.qty,line.sourceUnitPrice,line.sourceLineAmount))))
    || item.stage !== (Date.parse(input.appearedAt) < cutoff ? 'received_direct' : 'awaiting_receipt')
    || (!item.invoiceId && (input.currency !== 'RUB' || !Array.isArray(input.lines) || !input.lines.length || input.lines.some((line,i) =>
      !line || Object.keys(line).some(key => !['rowKey','title','unit','qty','unitPrice','amount'].includes(key)) ||
      line.rowKey !== String(i+1) || !lineKey(line.title,line.unit,line.qty,line.unitPrice,line.amount))))) throw problem('Не подтверждены поля сохранённой команды MAX.');
  const command = {owner,target,item,stamp:signature([owner,target,item])};
  await jsonAtomic(file, { ...command,state:'pending' });
  let result;
  try { result = await api.post(item.invoiceId ? '/supply/invoices/' + item.invoiceId + '/max-confirmation' : '/supply/invoices/max-intake', input); }
  catch (error) {
    if (error.code === 'QUESTION') await jsonAtomic(file,{...command,state:'rejected'});
    throw error;
  }
  if (!validateAck(result,item)) throw new IntakeError('API_UNAVAILABLE','Сайт не подтвердил состояние счёта MAX. Повторите сверку.');
  await jsonAtomic(file, { ...command,state:'sent',result: { invoiceId:result.invoiceId, sourceKey:input.sourceKey, sourceSha256:input.sourceSha256, appearedAt:input.appearedAt, stage:result.stage, receivedDate:result.receivedDate } });
}

/** Предпросмотр имеет только GET к сайту. Автоматический проход применяет исключительно новые подтверждённые поступления. */
export function processMaxInvoices(options, dependencies = {}) {
  return operation(options, dependencies, async (store,target,api) => {
    const { owner, mode = 'preview' } = options;
    if (!['inspect','preview','apply','automatic'].includes(mode)) throw problem('Неизвестный режим подтверждения.');
    const file = batchFile(store,owner,target);
    const result = { confirmed:0, items:[], problems:[], exempt:[], target };
    if (!(await exists(path.join(store.root,'.max-invoices')))) return result;
    const actor = await authorize(api);
    if (actor.id !== owner) throw new IntakeError('ACTOR','Верните учётную запись владельца разбора.');
    const saved = mode === 'apply' ? await readJson(file) : null;
    if (mode === 'apply' && (!saved || saved.id !== options.confirmationId || saved.owner !== owner || saved.target !== target)) throw problem('Предпросмотр изменился. Подготовьте список ещё раз.');
    const history = await readMaxHistory(store), report = await reviewStatus({ root:store.root,owner,target,collapseCopies:true });
    const rows = new Map(report.items.map(row => [row.hash,row]));
    const selected = saved ? saved.items : [...rows.values()];
    const ready = [];
    for (const item of selected) {
      options.signal?.throwIfAborted();
      const hash = saved ? item.input.sourceKey : item.hash;
      if (!/^[a-f0-9]{64}$/.test(hash)) continue;
      try {
        const ack = await readJson(accountingFile(store,owner,target,hash));
        if (ack && (ack.owner !== owner || ack.target !== target || ack.item?.input?.sourceKey !== hash || !['sent','pending','rejected'].includes(ack.state)
          || ack.stamp !== signature([owner,target,ack.item]) || (saved && ack.state !== 'rejected' && signature(ack.item) !== signature(item)))) throw problem('Квитанция относится к другому документу или решению.');
        if (ack?.state === 'sent' && validateAck(ack.result,ack.item)) { result.exempt.push(hash); continue; }
        // Потерянный ответ повторяется точной неизменной командой. Только сервер подтверждает результат.
        const current = ack?.state === 'pending' ? ack.item : rows.has(hash) && await candidate(store,rows.get(hash),history,api,owner,target);
        if (saved && (!current || signature(current) !== signature(item))) throw problem('Предпросмотр устарел. Обновите состав и реквизиты.');
        if (current) ready.push(current);
      } catch (error) {
        if (saved || !['QUESTION','ORIGINAL','SELECTION','JOURNAL'].includes(error.code)) throw error;
        result.problems.push({name:item.name, message:error.message, hash});
      }
    }
    if (mode === 'inspect') { result.exempt.push(...ready.map(item => item.input.sourceKey)); return result; }
    if (mode === 'preview') {
      result.id = uid();
      await jsonAtomic(file, { id:result.id,owner,target,items:ready });
      result.items = ready.map(({name, invoiceId, input, stage}) => ({name, invoiceId, number:input.no, gross:input.gross, appearedAt:input.appearedAt, stage}));
      return result;
    }
    for (const item of ready) {
      options.signal?.throwIfAborted();
      if (mode === 'automatic' && item.stage === 'received_direct') { result.exempt.push(item.input.sourceKey); continue; }
      try {
        await applyOne(store,api,owner,target,item);
        result.exempt.push(item.input.sourceKey);
        result.confirmed++;
      } catch (error) {
        if (error.code !== 'QUESTION') throw error;
        result.problems.push({name:item.name,message:error.message,hash:item.input.sourceKey});
      }
    }
    return result;
  });
}
