import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { exists, readJson, sha256 } from './store.mjs';
import { bindInvoiceSupplier, decideInvoice, registerInvoiceSource } from './api.mjs';
import { question } from './proposal.mjs';

const hold = () => question('Не подтверждён источник MAX.', 'Проверьте группу, сообщение, вложение и контрольную сумму в журнале MAX.');

// Папка Пульта может содержать и обычные PDF, и скачанные сборщиком оригиналы MAX.
export async function invoiceOrigins(store, entry, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw hold();
  if (!entry.name.startsWith('MAX-' + hash.slice(0, 16) + '-')
    && !(await exists(path.join(store.root, '.max-invoices', hash + '.json')))) return [];
  const folder = path.join(store.root, '.intake', 'max-origins');
  if (!(await exists(folder))?.isDirectory()) throw hold();
  const result = [];
  for (const file of await readdir(folder, { withFileTypes: true })) {
    if (!file.name.endsWith('.json')) continue;
    if (!file.isFile()) throw hold();
    const meta = await readJson(path.join(folder, file.name));
    if (meta?.conflicts?.includes(hash)) throw hold();
    if (meta?.sha256 !== hash) continue;
    const { source, groupId, messageId, attachmentId } = meta;
    const id = sha256(JSON.stringify([source, groupId, messageId, attachmentId]));
    if (source !== 'MAX' || meta.state !== 'identified' || meta.conflicts?.length
      || meta.sourceId !== id || file.name !== id + '.json'
      || ![groupId, messageId, attachmentId].every(v => typeof v === 'string' && /^[\w:-]{1,160}$/.test(v))) throw hold();
    result.push(meta);
  }
  if (!result.length) throw hold();
  return result.sort((a,b) => a.sourceId.localeCompare(b.sourceId));
}

export async function confirmInvoiceParties(api, doc, bytes, origins) {
  if (sha256(bytes) !== doc.hash) throw hold();
  if (!origins.length && !doc.parties?.pendingSupplier) {
    const { parties } = await decideInvoice(api, doc.proposal);
    if (!parties?.supplierId || parties.supplierId !== doc.parties?.supplierId || parties.payerCompanyId !== doc.parties.payerCompanyId) {
      throw question('Привязка сторон изменилась.', 'Сверьте реквизиты поставщика и плательщика.');
    }
    return doc.parties;
  }
  for (const origin of origins) {
    const receipt = await registerInvoiceSource(api, { ...doc, bytes }, origin);
    if (!/^[0-9a-f]{24}$/i.test(receipt?.id)) throw hold();
    if (receipt.supplierPending) {
      throw question('Поставщик не подтверждён в реестре MAX.', 'Сверьте реквизиты в «Импортированных счетах».');
    }
  }
  return bindInvoiceSupplier(api, doc, { registered: origins.length > 0 });
}
