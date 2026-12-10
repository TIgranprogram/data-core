/**
 * Иерархия ролей (решение пользователя 2026-10-20): старшая роль получает всё, что есть у младших.
 *   директор → бухгалтер → менеджер → наблюдатель (user).
 * Администратор — отдельно: всё, плюс пользователи и настройки (как и раньше, только явным @Roles('admin')).
 * Деньги (суммы, оплаты, платёжный календарь) видят администратор, директор, бухгалтер и менеджер; ФОТ и ставки — только admin/director/accountant (canSeePayroll).
 *
 * SK-8c — свои роли (`roles` с `baseRole`, код `r-…`): права = права `baseRole`
 * (+ иерархия ниже неё). Соответствие «код → baseRole» держит кэш в памяти
 * процесса: заполняет RoleService при старте и обновляет при создании/правке/
 * удалении роли. Все проверки прав идут через effectiveRoles / baseRoleOf.
 */
export const ROLE_INHERITS: Record<string, string[]> = {
  admin: ['director', 'accountant', 'manager', 'user'],
  director: ['accountant', 'manager', 'user'],
  accountant: ['manager', 'user'],
  manager: ['user'],
};

/** Встроенные роли (код не меняется, смысл задан ROLE_INHERITS). */
export const BUILTIN_ROLES = ['user', 'manager', 'accountant', 'director', 'admin'] as const;

/** На что может опираться своя роль — любая встроенная, кроме администратора. */
export const BASE_ROLES = ['user', 'manager', 'accountant', 'director'] as const;

/** Русские названия встроенных ролей (если в `roles.label` осталось английское из сида). */
export const BUILTIN_ROLE_LABELS: Record<string, string> = {
  admin: 'Администратор',
  director: 'Директор',
  accountant: 'Бухгалтер',
  manager: 'Менеджер',
  user: 'Наблюдатель',
};

export function isBuiltinRole(role: string | undefined | null): boolean {
  return (BUILTIN_ROLES as readonly string[]).includes(String(role));
}

export function isBaseRole(role: string | undefined | null): boolean {
  return (BASE_ROLES as readonly string[]).includes(String(role));
}

/** SK-8c: кэш «код своей роли → baseRole». Только допустимые baseRole (не admin). */
const customRoleBase = new Map<string, string>();

/** Полностью заменить кэш (старт приложения). */
export function setCustomRoleBases(roles: Array<{ name: string; baseRole?: string | null }>): void {
  customRoleBase.clear();
  for (const r of roles) setCustomRoleBase(r.name, r.baseRole);
}

/** Записать/убрать одну роль (baseRole пусто или недопустимо — убрать). Встроенные в кэш не попадают. */
export function setCustomRoleBase(name: string, baseRole: string | null | undefined): void {
  if (!name || isBuiltinRole(name)) return;
  if (baseRole && isBaseRole(baseRole)) customRoleBase.set(name, baseRole);
  else customRoleBase.delete(name);
}

/**
 * Базовая роль для проверок прав: встроенная — она сама; своя — её baseRole;
 * незнакомая — сама строка (как раньше, прав по иерархии у неё нет).
 */
export function baseRoleOf(role: string | undefined | null): string | null {
  if (!role) return null;
  return customRoleBase.get(role) ?? role;
}

/** Роль + все младшие. Своя роль: [код, baseRole, ...младшие baseRole]. */
export function effectiveRoles(role: string | undefined | null): string[] {
  if (!role) return [];
  const base = customRoleBase.get(role);
  if (base) return [role, base, ...(ROLE_INHERITS[base] ?? [])];
  return [role, ...(ROLE_INHERITS[role] ?? [])];
}

/** Галочка «Деньги» своей/встроенной роли (решение 2026-11-01): имя роли → money. Нет записи — решает MONEY_ROLES. */
const roleMoney = new Map<string, boolean>();

export function setRoleMoneyAll(roles: Array<{ name: string; money?: boolean | null }>): void {
  roleMoney.clear();
  for (const r of roles) setRoleMoney(r.name, r.money);
}

/** Записать/убрать галочку одной роли (не boolean — убрать). */
export function setRoleMoney(name: string, money: boolean | null | undefined): void {
  if (!name) return;
  if (typeof money === 'boolean') roleMoney.set(name, money);
  else roleMoney.delete(name);
}

export const MONEY_ROLES = ['admin', 'director', 'accountant', 'manager'];
export const PAYROLL_ROLES = ['admin', 'director', 'accountant'];

/** Пакетная заявка: явная настройка роли, затем её базы и прежние права менеджера. */
const requestCartOverrides = new Map<string, boolean>();

export function setRequestCartOverride(name: string, value?: boolean | null): void {
  if (typeof value === 'boolean') requestCartOverrides.set(name, value);
  else requestCartOverrides.delete(name);
}

export function setRequestCartOverrides(roles: Array<{ name: string; requestCartCreate?: boolean | null }>): void {
  requestCartOverrides.clear();
  for (const role of roles) setRequestCartOverride(role.name, role.requestCartCreate);
}

export function canCreateRequestCart(user?: { role?: string | null; isOwner?: boolean } | null): boolean {
  if (user?.isOwner === true) return true;
  if (!user?.role) return false;
  const base = baseRoleOf(user.role) || user.role;
  return requestCartOverrides.get(user.role) ?? requestCartOverrides.get(base) ?? effectiveRoles(user.role).includes('manager');
}

export function canSeeMoney(user: { role?: string | null; isOwner?: boolean } | undefined | null): boolean {
  if (!user) return false;
  if (user.isOwner === true || user.role === 'admin' || user.role === 'director') return true;
  const flag = roleMoney.get(String(user.role));
  if (typeof flag === 'boolean') return flag;
  return MONEY_ROLES.includes(String(baseRoleOf(user.role)));
}

/** ФОТ и ставки сотрудников — уже, чем «деньги»: менеджер их не видит. */
export function canSeePayroll(user: { role?: string | null; isOwner?: boolean } | undefined | null): boolean {
  if (!user) return false;
  if (user.isOwner === true) return true;
  if (!canSeeMoney(user)) return false;
  return PAYROLL_ROLES.includes(String(baseRoleOf(user.role)));
}

/**
 * Название роли для людей: своё `label`, если оно по-русски; для встроенной
 * с английским названием из сида — русское из BUILTIN_ROLE_LABELS.
 */
export function roleLabelOf(name: string | undefined | null, label?: string | null): string {
  if (label && /[а-яё]/i.test(label)) return label;
  return BUILTIN_ROLE_LABELS[String(name)] ?? label ?? String(name ?? '');
}

/** Денежные поля, которые скрываются от наблюдателя (в ответах) и не принимаются от них (в запросах). */
/** Суммы КП и их позиций: `total` — ещё и ключ пагинации {items,total,page,limit}, поэтому режется только глубже корня ответа. */
export const MONEY_FIELDS_NESTED = ['total'];

export const MONEY_FIELDS = ['invoiceRequiresPaymentDate', 'invoicePaymentState', 'undatedPaymentEvidence', 'undatedPaymentCommands', 'requiresPaymentDate', 'undatedConfirmedAmountRub', 'legacyClassifications', 'classificationOriginal', 'classificationOverride', 'classificationHistory', 'classificationVersion', 'legacyPaymentMetadata', 'paymentIdentityReceipts', 'paymentReceipts', 'reconciliationRequired', 'reconciliationReason', 'financialLocked', 'financialLockReason', 'currency', 'currencyName', 'vatMode', 'vatRate', 'exchangeRateDate', 'exchangeRateSource', 'conversionNote', 'accountingState', 'balanceEstimated', 'paymentSource', 'paymentsTotal', 'paymentAccountingVersion', 'sourceAmount', 'sourceUnitPrice', 'sourceLineAmount', 'sourceGrossAmount', 'sourceVatAmount', 'deliveryAmount', 'deliveryAmountRub', 'accountingAmountRub', 'accountingLineAmountRub', 'sourcePaidAmount', 'sourceBalance', 'balanceDue', 'exchangeRate', 'confirmedAmountRub', 'calculatedVatAmount', 'declaredVatAmount', 'vatDifference', 'financialLines', 'allocations', 'paymentState', 'paymentSnapshot', 'paymentAdjustments', 'effectiveRate', 'paidAt', 'priceHint', 'unitPrice', 'amountManual', 'amount', 'paidAmount', 'sum', 'paidDate', 'reportDate', 'salaryRate', 'payments', 'debt', 'money',
  // денежные поля счёта и примечание счёта в карточке заявки снабжения
  'invoiceAmount', 'invoiceNote', 'lineAmount', 'resultAmount',
  // цены материалов, изделий, склада, КП, поставщиков
  'pricePerUnit', 'lastPrice', 'lastPriceDate', 'listPrice', 'basePrice', 'costPrice', 'cost', 'unitPriceOverride', 'price', 'priceWithVat'];
