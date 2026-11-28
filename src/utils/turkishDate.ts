/**
 * Small Turkish date label helpers used by the compact app header and the
 * Bugün cockpit. Kept dependency-free so they can be unit tested in node.
 */

export const TR_MONTHS_SHORT = [
  'Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz',
  'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara',
] as const;

export const TR_WEEKDAYS_SHORT = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'] as const;

function parseLocalDay(dateStr: string): Date {
  const [y, m, d] = dateStr.split('T')[0].split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

/** `29 Kas` */
export function formatDayMonth(dateStr: string): string {
  const d = parseLocalDay(dateStr);
  return `${d.getDate()} ${TR_MONTHS_SHORT[d.getMonth()]}`;
}

/** `29 Kas · Cmt` */
export function formatDayMonthWeekday(dateStr: string): string {
  const d = parseLocalDay(dateStr);
  return `${formatDayMonth(dateStr)} · ${TR_WEEKDAYS_SHORT[d.getDay()]}`;
}
