import path from 'node:path';
import { exists, jsonAtomic, lock, readJson, sha256 } from './store.mjs';

export const maxGroups = new Map([['СПОРТСТРОЙЮГ счета 2026', 'sportstroyug'], ['СПОРТИН-ЮГ счета 2026', 'sportin-yug']]);
export const cutoff = Date.parse('2026-12-01T00:00:00+03:00');
const hex = /^[a-f0-9]{64}$/;
export const accountingFile = (store,owner,target,hash) => path.join(store.root,'.intake','max-confirmed-'+sha256(JSON.stringify([owner,target,hash]))+'.json');
export async function accountingStatus(store,owner,target,hash) {
  if (!owner || !target || !hex.test(hash)) return null;
  const ack = await readJson(accountingFile(store,owner,target,hash));
  if (!ack || ack.owner !== owner || ack.target !== target || ack.item?.input?.sourceKey !== hash ||
    ack.stamp !== sha256(JSON.stringify([owner,target,ack.item]))) return null;
  if (ack.state === 'pending') return 'pending';
  if (ack.state !== 'sent' || ack.result?.sourceKey !== hash || ack.result.sourceSha256 !== hash || ack.result.stage !== ack.item.stage ||
    !/^[a-f0-9]{24}$/i.test(ack.result.invoiceId)) return null;
  return ['received_direct','awaiting_receipt'].includes(ack.result.stage) ? ack.result.stage : null;
}
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export function sourceTime(value) {
  if (typeof value !== 'string' || !iso.test(value)) return null;
  const timestamp = Date.parse(value);
  const day = Date.parse(value.slice(0,10) + 'T00:00:00Z');
  if (!Number.isFinite(timestamp) || !Number.isFinite(day) || new Date(day).toISOString().slice(0,10) !== value.slice(0,10)) return null;
  return new Date(timestamp).toISOString();
}
const validMessage = value => typeof value === 'string' && value.length > 0 && value.length <= 240;
const min = values => values.filter(Boolean).sort()[0];

// Связь фиксирует именно скачанный файл и сообщение с кнопкой этого вложения.
export function withOccurrence(receipt, observation) {
  const code = maxGroups.get(observation?.group), at = sourceTime(observation?.at);
  if (!code || !at || !validMessage(observation.messageId)) return receipt;
  const earlier = receipt.firstMaxMessage?.[code];
  if (sourceTime(earlier?.at) && validMessage(earlier.messageId) && earlier.at <= at) return receipt;
  return { ...receipt, firstMaxMessage: { ...receipt.firstMaxMessage, [code]: { at, messageId: observation.messageId } } };
}
export function receiptGroups(receipt) {
  return [...new Set((Array.isArray(receipt?.groups) ? receipt.groups : []).map(group => maxGroups.get(group)).filter(Boolean))].sort();
}
const snapshotFile = (store, code) => path.join(store.root, '.intake', 'max-presence-' + code + '.json');
export async function groupEvidence(store, group) {
  const code = maxGroups.get(group);
  if (!code) throw Error('Неизвестная группа MAX.');
  const id = sha256(group).slice(0,12);
  const [snapshot, audit, instances, scan] = await Promise.all([
    readJson(snapshotFile(store, code)), readJson(path.join(store.root, '.intake', 'max-audit-' + id + '.json')),
    readJson(path.join(store.root, '.intake', 'max-instances-' + id + '.json')), readJson(path.join(store.root, '.intake', 'max-' + id + '.json')),
  ]);
  const older = new Map();
  function add(hash, at) {
    const date = sourceTime(at);
    if (hex.test(hash) && date && Date.parse(date) < cutoff) older.set(hash, min([date, older.get(hash)]));
  }
  if (snapshot?.code === code) for (const [hash, at] of Object.entries(snapshot.older || {})) add(hash, at);
  // Старый проход сопоставлял имя внутри группы, считал повторы и сверял SHA локального оригинала.
  if (audit?.group === group && audit.readable === true && sourceTime(audit.listedAt) && sourceTime(audit.listedAt) <= sourceTime(audit.checkedAt)) {
    for (const row of audit.rows || []) {
      if (row.count === 1 && row.state === 'сверено' && row.hashes?.length === 1) add(row.hashes[0], audit.checkedAt);
    }
  }
  if (instances?.group === group && instances.complete === true) {
    for (const row of instances.records || []) if (row.verified && !row.issue) add(row.hash, instances.checkedAt);
  }
  return { code, older, fullyDated: scan?.group === group && Date.parse(sourceTime(scan.completeDatedHistoryThrough)) >= cutoff };
}
export async function preserveOldSnapshot(store, group) {
  const release = await lock(store.root);
  try {
    const { code, older } = await groupEvidence(store, group);
    if (older.size) await jsonAtomic(snapshotFile(store, code), { code, older: Object.fromEntries(older) });
  } finally { await release(); }
}
export async function readMaxHistory(store) {
  return Promise.all([...maxGroups.keys()].map(group => groupEvidence(store, group)));
}
export function resolveAppearance(hash, receipt, history) {
  const groups = receiptGroups(receipt);
  const dates = history.filter(group => groups.includes(group.code)).flatMap(group => {
    const first = receipt?.firstMaxMessage?.[group.code];
    return [group.older.get(hash), validMessage(first?.messageId) && sourceTime(first.at)];
  });
  const at = min(dates);
  if (!at) return null;
  if (Date.parse(at) < cutoff) return { appearedAt: at, stage: 'received_direct' };
  if (history.length === maxGroups.size && history.every(group => group.fullyDated)) return { appearedAt: at, stage: 'awaiting_receipt' };
  return null;
}

export async function readMaxReceipt(store, hash) {
  if (!hex.test(hash)) return null;
  const folder = path.join(store.root, '.max-invoices'), directory = await exists(folder);
  if (!directory || !directory.isDirectory() || directory.isSymbolicLink()) return null;
  const file = path.join(folder, hash + '.json'), stat = await exists(file);
  return stat?.isFile() && !stat.isSymbolicLink() ? readJson(file) : null;
}
