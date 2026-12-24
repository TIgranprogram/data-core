import { dateRange } from '../../common/list-query';

// dateRange проверяет формат и для «по» уже даёт следующую календарную дату.
// Пояс задаём явно, в том числе для старых движений, когда Москва жила по UTC+4.
const moscow = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});

function midnight(day: Date) {
  // Накануне в 18:00 UTC в Москве ещё тот же день. Берём смещение до ночного перевода часов.
  const evening = new Date(day.getTime() - 6 * 3600_000);
  const [hour, minute] = moscow.format(evening).split(':').map(Number);
  return new Date(day.getTime() - ((hour - 18) * 60 + minute) * 60_000);
}

export function movementDateRange(from?: unknown, to?: unknown) {
  const range = dateRange(from, to);
  if (range?.$gte) range.$gte = midnight(range.$gte);
  if (range?.$lt) range.$lt = midnight(range.$lt);
  return range;
}
