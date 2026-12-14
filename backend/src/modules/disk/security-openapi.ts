import { securityCounters } from './security-tracker';

const count = { type: 'integer', minimum: 0 };
const date = { type: 'string', format: 'date-time' };
const text = { type: 'string' };
const ip = { ...text, description: 'Проверенный адрес IPv4 или IPv6' };
const counts = Object.fromEntries(Object.keys(securityCounters()).map(key => [key, {
  ...count,
  nullable: !['c401', 'c403', 'c404', 'loginFail'].includes(key),
  ...(key === 'requests' ? { description: 'Объём, наблюдаемый приложением. Для адреса — за дни наблюдаемых отказов.' } : {}),
  ...(key === 'c401Authorized' ? { description: '401 при наличии заголовка Authorization. Пересекается со счётчиками маршрутов.' } : {}),
}]));

export const securityReportSchema = {
  type: 'object',
  properties: {
    days: { ...count, minimum: 1, maximum: 30 },
    from: { ...date, description: 'Начало отчёта включительно, по UTC' },
    to: { ...date, description: 'Конец календарного периода исключительно, по UTC' },
    updatedAt: date,
    collectionStartedAt: { ...date, nullable: true },
    recentStartedAt: date,
    totals: { type: 'object', properties: Object.fromEntries(Object.entries(counts)
      .map(([key, field]) => [key, { ...field, nullable: true }])) },
    coverage: { type: 'object', properties: {
      partial: { type: 'boolean' }, reasons: { type: 'array', items: text }, sourcesTruncated: { type: 'boolean' },
    } },
    threshold: { type: 'object', properties: {
      windowMinutes: { ...count, description: 'Календарные минуты UTC, включая текущую' }, attempts: count,
    } },
    overallLoginAlert: { type: 'object', nullable: true, description: '401 при входе по всем адресам в коротком окне. При адресной тревоге отсутствует.', properties: { loginFail: count } },
    alerts: { type: 'array', items: { type: 'object', properties: { ip, loginFail: count, lastFailureAt: date } } },
    items: { type: 'array', items: { type: 'object', properties: {
      ...counts, ip, total: { ...count, description: 'Сумма 401, 403 и 404 для старых клиентов' },
      lastFailureAt: { ...date, nullable: true }, recentLoginFail: count,
      credentialRefusals: { ...count, nullable: true, description: 'Точные отказы входа в новом сборщике' },
    } } },
  },
};
