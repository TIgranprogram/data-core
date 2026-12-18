import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { defaultProjectTemplate, type ProjectTemplate } from './project-template';
import type { ProjectCompany } from './project.dto';

export type SavedCompany = ProjectCompany & {
  pdfEdition?: number;
  approval?: { by: string; username: string; at: Date };
};

// Согласование персональное. Машинная интеграция может подготовить проект.
export function canApprove(user: AuthenticatedUser, companyId: string): boolean {
  return !user.keyScope && (user.isOwner === true || user.role === 'admin') && canSeeMoney(user)
    && (!user.organizationId || user.organizationId === companyId);
}

export function requireApprover(user: AuthenticatedUser, companyId: string) {
  if (!canApprove(user, companyId)) throw new ForbiddenException('Требуется право согласования КП этой фирмы');
}

export function projectTerms(t: ProjectTemplate) {
  const terms = [t.payment.trim() && 'Оплата: ' + t.payment.trim(),
    t.delivery.trim() && 'Поставка: ' + t.delivery.trim(),
    t.warranty.trim() && 'Гарантия: ' + t.warranty.trim()].filter(Boolean).join('\n');
  if (terms.length > 3000) throw new BadRequestException('Условия КП вместе с заголовками должны уместиться в 3000 знаков');
  return terms;
}

// При PATCH предыдущие согласования всегда снимаются. Клиент C337 не передаёт
// шаблон, поэтому у уже выбранной фирмы сохраняем снимок, даже если изменён общий.
export function projectSnapshot(company: ProjectCompany, before?: SavedCompany, saved?: ProjectTemplate) {
  const { companyId, markupPct } = company;
  const template = company.template ?? (before ? before.template : saved) ?? defaultProjectTemplate();
  projectTerms(template);
  return { companyId, markupPct, template };
}
