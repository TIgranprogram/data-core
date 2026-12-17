import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { defaultProjectTemplate } from './project-template';
import { canApprove, projectSnapshot, projectTerms, requireApprover } from './project-approval';

describe('C339 · согласование КП по фирмам', () => {
  const admin = { id: '1', username: 'admin', role: 'admin' };
  const firm = { companyId: 'А', markupPct: 0 };

  it('требует персональных прав и доступа именно к этой фирме', () => {
    expect(canApprove(admin, 'А')).toBe(true);
    expect(canApprove({ ...admin, role: 'manager', isOwner: true }, 'А')).toBe(true);
    expect(canApprove({ ...admin, role: 'manager' }, 'А')).toBe(false);
    expect(canApprove({ ...admin, keyScope: { access: 'full' } }, 'А')).toBe(false);
    expect(() => requireApprover({ ...admin, isOwner: true, organizationId: 'Б' }, 'А')).toThrow(ForbiddenException);
  });

  it('сбрасывает подпись, сохраняет старый снимок и применяет общий только при новом выборе', () => {
    const template = { ...defaultProjectTemplate(), warranty: 'Год' };
    const before = { ...firm, approval: { by: '1', username: 'admin', at: new Date() } };
    expect(projectSnapshot(firm, before, template)).toEqual({ ...firm, template: defaultProjectTemplate() });
    expect(projectSnapshot(firm, undefined, template)).toEqual({ ...firm, template });
    expect(projectSnapshot(firm, { ...before, template })).toEqual({ ...firm, template });
    const override = { ...template, payment: 'По счёту' };
    expect(projectSnapshot({ ...firm, template: override }, { ...before, template })).toEqual({ ...firm, template: override });
  });

  it('формирует условия карточки без реквизитов и проверяет ограничение 3000 до выпуска', () => {
    const template = { ...defaultProjectTemplate(), details: 'ИНН', warranty: ' 1 год ' };
    expect(projectTerms(template)).toBe('Гарантия: 1 год');
    const text = 'я'.repeat(1000);
    expect(() => projectTerms({ ...template, payment: text, delivery: text, warranty: text })).toThrow(BadRequestException);
  });
});
