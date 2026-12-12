import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { LogEntry } from '../audit/audit.service';

export type SupplyReceiveInput = {
  qty?: number;
  clientUid?: string;
  toStock?: boolean;
  costCenter?: string;
  costObject?: string;
  partial?: boolean;
  materialId?: string;
};

export type SupplyReceiveActor = Pick<LogEntry, 'userName' | 'ipAddress'> & { userId: string };

export type SupplyReceiveReplay = {
  version: 1;
  actorId: string;
  qty: number;
  fingerprint: string;
};

export function receiptEvidence(actorId: string, dto: SupplyReceiveInput, qty: number): SupplyReceiveReplay {
  const command = [qty, dto.toStock !== false, Boolean(dto.partial),
    dto.costCenter ?? null, dto.costObject?.trim() ?? null, dto.materialId?.toLowerCase() ?? null];
  return { version: 1, actorId, qty, fingerprint: createHash('sha256').update(JSON.stringify(command)).digest('hex') };
}

export function assertReceiptReplay(receipt: SupplyReceiveReplay | undefined, actorId: string, dto: SupplyReceiveInput): void {
  if (!receipt || receipt.version !== 1 || receipt.actorId !== actorId || !Number.isFinite(receipt.qty) || receipt.qty <= 0 ||
      receipt.fingerprint !== receiptEvidence(actorId, dto, dto.qty ?? receipt.qty).fingerprint) {
    throw new ConflictException('Приёмка с этим ключом не совпадает с исходной операцией — обновите карточку заявки');
  }
}
