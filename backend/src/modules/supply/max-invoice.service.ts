import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { legalHash } from '../../common/legal/legal-utils';
import type { StockScope } from '../../common/stock-scope';
import { assertDocInScope } from '../../common/supply-scope';
import { cents, type FinancialRecord } from './invoice-financials';
import { MaxInvoiceEvidence, MaxInvoiceInput, MaxInvoiceIntake, MaxInvoiceReceipt, MaxInvoiceStage } from './max-invoice.dto';
import { SupplyInvoiceIntakeService } from './supply-invoice-intake.service';
import { prepareInvoiceMetadata } from './supply-invoice-intake-values';
import { legacyInvoiceKeyMatches, lockInvoiceIdentity } from './supply-invoice-identity';
import { normInvoiceNo } from './supply-invoice-rules';

const conflict = () => new ConflictException('Данные MAX, счёт или его строки расходятся. Передайте документ на разбор.');
const day = (v: unknown) => v instanceof Date ? v.toISOString().slice(0, 10) : null;
const linesHash = (rows: Array<{ id: string; title: string; qty: number; unit: string; priceHint: number }>) =>
  legalHash(rows.map(row => [row.id.toLowerCase(), row.title.trim(), row.qty, row.unit.trim(), row.priceHint])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

@Injectable()
export class MaxInvoiceService {
  constructor(@InjectConnection() private readonly connection: Connection, private readonly intake: SupplyInvoiceIntakeService) {}

  create(input: MaxInvoiceIntake, user: AuthenticatedUser, scope: StockScope | null) {
    const data = prepareInvoiceMetadata({ ...input, uid: 'max-' + input.sourceSha256 });
    const id = legalHash(['max-invoice', input.sourceSha256]).slice(0, 24);
    return this.apply(id, input, user, scope, data);
  }

  confirm(id: string, input: MaxInvoiceInput, user: AuthenticatedUser, scope: StockScope | null) {
    return this.apply(id, input, user, scope, undefined, input);
  }

  private async apply(id: string, input: MaxInvoiceEvidence, user: AuthenticatedUser, scope: StockScope | null,
    metadata?: ReturnType<typeof prepareInvoiceMetadata>, match?: MaxInvoiceInput): Promise<MaxInvoiceReceipt> {
    if (!/^[a-f\d]{24}$/i.test(id)) throw new BadRequestException('Некорректный ID счёта');
    const invoiceId = new Types.ObjectId(id);
    const appearedAt = new Date(input.appearedAt).toISOString();
    const historical = appearedAt < '2026-11-30T21:00:00.000Z';
    const stage: MaxInvoiceStage = { invoiceId: String(invoiceId), stage: historical ? 'received_direct' : 'awaiting_receipt', ...(historical ? { receivedDate: '2026-11-30' } : {}) };
    const { sourceKey, sourceSha256, gross } = input;
    const receipt = { ...stage, sourceKey, sourceSha256, appearedAt };
    const supplierId = new Types.ObjectId(input.supplierId);
    const payerId = new Types.ObjectId(input.payerCompanyId);
    const no = normInvoiceNo(input.no);
    if (!no || supplierId.equals(payerId)) throw conflict();
    const requestHash = legalHash([receipt, no, input.date, gross, String(supplierId), String(payerId), input.fileId?.toLowerCase() || null,
      input.currency, input.vatMode, input.vatRate ?? null, input.vatAmount ?? null]);
    const matchHash = match && legalHash([match.expectedVersion, linesHash(match.expectedLines), match.expectedLines
      .map(line => [line.id.toLowerCase(), line.sourceUnitPrice, line.sourceLineAmount]).sort()]);
    const db = this.connection.db!;
    return this.connection.transaction(async session => {
      await lockInvoiceIdentity(this.connection, session);
      const invoices = db.collection('supplyinvoices');
      const requests = db.collection('supplyrequests');
      const decisions = db.collection('supplymaxconfirmations');
      if (metadata && !await decisions.findOne({ _id: invoiceId }, { session })) {
        await this.intake.writeMaxMetadata(metadata, invoiceId, user.id, scope, session);
      }
      const inv = await invoices.findOne({ _id: invoiceId, deletedAt: null }, { session });
      if (!inv) throw new NotFoundException('Счёт не найден');
      if (!user.isOwner && user.role !== 'admin' && String(inv.createdBy) !== user.id) throw new ForbiddenException('Доступен только собственный счёт');
      const rows = await requests.find({ invoiceId }, { session }).toArray();
      for (const row of rows) await assertDocInScope(this.connection, scope, row, undefined, session);
      if (inv.status === 'cancelled' || inv.duplicateOf || inv.mergedInto || !rows.length || rows.some(r => r.deletedAt || !['ordered', 'received'].includes(r.status))) throw conflict();
      if (String(inv.supplierId) !== String(supplierId) || String(inv.payerCompanyId) !== String(payerId) || day(inv.date) !== input.date
        || normInvoiceNo(inv.no) !== no || (inv.currency || 'RUB') !== 'RUB' || cents(inv.amount) !== cents(gross)) throw conflict();
      const organizations = db.collection('organizations');
      if (!await organizations.findOne({ _id: supplierId, deletedAt: null, isOurCompany: { $ne: true } }, { session })
        || !await organizations.findOne({ _id: payerId, deletedAt: null, isOurCompany: true }, { session })) throw conflict();
      if (rows.some(r => String(r.supplierId) !== String(supplierId) || String(r.companyId) !== String(payerId)
        || normInvoiceNo(r.invoiceNo) !== no || day(r.invoiceDate) !== input.date || !(r.qty > 0) || !Number.isFinite(r.priceHint) || r.priceHint < 0)
        || rows.reduce((sum, row) => sum + cents(row.priceHint), 0) !== cents(gross)) throw conflict();
      const prior = await decisions.findOne({ _id: invoiceId }, { session });
      const rowIds = rows.map(r => String(r._id)).sort().join(',');
      const suppliedLines = match && linesHash(match.expectedLines);
      if (prior) {
        if (prior.requestHash !== requestHash || prior.rowIds !== rowIds || (metadata && prior.metadataHash !== metadata.payloadHash)) throw conflict();
        if (match && matchHash !== prior.matchHash) throw conflict();
        return receipt;
      }
      const actualLines = linesHash(rows.map(r => ({ id:String(r._id), title:String(r.title ?? ''), qty:r.qty, unit:String(r.unit ?? ''), priceHint:r.priceHint })));
      if (match && (suppliedLines !== actualLines || (inv.version ?? 0) !== match.expectedVersion)) throw conflict();
      const supplierMatch = { supplierId: { $in: [supplierId, String(supplierId)] } };
      const peers = invoices.find({ _id: { $ne: invoiceId }, deletedAt: null, status: { $ne: 'cancelled' }, ...supplierMatch },
        { session, projection: { no:1, date:1, payerCompanyId:1 } });
      for await (const peer of peers) {
        if (legacyInvoiceKeyMatches(peer.no, peer.date, peer.payerCompanyId, no, input.date, String(payerId))) throw conflict();
      }
      const unlinked = requests.find({ ...supplierMatch, invoiceId:null, deletedAt:null, status:{$ne:'cancelled'}, invoiceNo:{$type:'string'} },
        { session, projection:{ invoiceNo:1,invoiceDate:1,companyId:1 } });
      for await (const row of unlinked) {
        if (legacyInvoiceKeyMatches(row.invoiceNo, row.invoiceDate, row.companyId, no, input.date, String(payerId))) throw conflict();
      }
      if (await decisions.findOne({ $or: [{ sourceKey }, { sourceSha256 }] }, { session })) throw conflict();
      if (inv.intakeSourceSha256 && inv.intakeSourceSha256 !== sourceSha256) throw conflict();
      const existingFiles = await db.collection('photos').find({ deletedAt:null, sha256:sourceSha256 }, { session, projection:{_id:1} }).toArray();
      if (await invoices.findOne({ _id:{$ne:invoiceId}, $or:[{intakeSourceSha256:sourceSha256}, {fileIds:{$in:existingFiles.map(f => f._id)}}] }, {session,projection:{_id:1}})) throw conflict();
      if (input.fileId || inv.fileIds?.length) {
        const attached = new Set((inv.fileIds || []).map(String));
        const files = existingFiles.filter(f => attached.has(String(f._id)));
        if (files.length !== 1 || (input.fileId && String(files[0]._id) !== input.fileId.toLowerCase())) throw conflict();
      }
      if (match) {
        const boundOriginal = inv.intakeSourceSha256 === sourceSha256 || Boolean(inv.fileIds?.length);
        this.checkSourceAmounts(match, inv, boundOriginal);
      }
      const active = await db.collection('supplyinvoicepayments').find({ invoiceId, state: 'active', deletedAt: null }, { session }).toArray();
      const ledgerTotal = active.reduce((sum, p) => sum + cents(p.amount), 0);
      if ((active.length && ledgerTotal !== cents(gross)) || (inv.paidAmount && cents(inv.paidAmount) !== cents(gross))
        || (inv.paymentSnapshot && cents(inv.paymentSnapshot.amount) !== cents(gross))
        || inv.undatedPaymentEvidence?.state === 'pending' || rows.some(r => r.status !== 'received' && r.receivedQty > 0)
        || rows.some(r => r.status === 'received' && ((historical && r.receivedTo !== 'direct') || !historical))
        || rows.some(r => r.status === 'received') && rows.some(r => r.status !== 'received')) throw conflict();
      await decisions.insertOne({ _id: invoiceId, ...receipt, requestHash, rowIds, linesHash:actualLines,
        ...(metadata && {metadataHash: metadata.payloadHash}), ...(match && {matchHash, expectedVersion:match.expectedVersion}), actor: user.id, verifiedAt: new Date() }, { session });
      const write = await invoices.updateOne({ _id: invoiceId, ...(match && { $expr:{ $eq:[{ $ifNull:['$version',0] },match.expectedVersion] } }) },
        { $set: { maxConfirmation: stage }, $inc: { version: 1 } }, { session });
      if (!write.matchedCount) throw conflict();
      await requests.updateMany({ invoiceId }, { $set: { maxConfirmation: stage } }, { session });
      return receipt;
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true } });
  }

  private checkSourceAmounts(input: MaxInvoiceInput, invoice: FinancialRecord, boundOriginal: boolean) {
    const expected = prepareInvoiceMetadata({ ...input, uid:input.sourceKey, lines:input.expectedLines.map(row => ({
      rowKey:row.id.toLowerCase(), title:row.title, qty:row.qty, unit:row.unit, unitPrice:row.sourceUnitPrice, amount:row.sourceLineAmount,
    })) });
    // Заполненное значение обязательно совпадает даже при наличии того же оригинала.
    const agrees = (stored: unknown, value: unknown) => stored == null || stored === value;
    const rate = input.vatMode === 'none' ? 0 : input.vatRate;
    if (!agrees(invoice.currency,input.currency) || !agrees(invoice.vatMode,input.vatMode)
      || !agrees(invoice.vatRate,rate) || !agrees(invoice.declaredVatAmount,expected.calculatedVat)
      || !agrees(invoice.confirmedAmountRub,input.gross)) throw conflict();
    if (!boundOriginal && (invoice.currency !== input.currency || !invoice.vatMode
      || (input.vatMode !== 'none' && invoice.vatRate == null))) throw conflict();
    for (const [index,row] of input.expectedLines.entries()) {
      const line = invoice.financialLines?.[row.id.toLowerCase()] ?? {};
      if (expected.pricesRub[index] !== row.priceHint || !agrees(line.vatMode,input.vatMode)
        || !agrees(line.vatRate,rate) || !agrees(line.declaredVatAmount,expected.lineVat[index])
        || !agrees(line.sourceUnitPrice,row.sourceUnitPrice) || !agrees(line.sourceLineAmount,row.sourceLineAmount)) throw conflict();
      if (!boundOriginal && (line.sourceUnitPrice == null || line.sourceLineAmount == null)) throw conflict();
    }
  }
}
