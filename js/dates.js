// Date helpers. Dates are stored as local "YYYY-MM-DD" strings, never as UTC timestamps,
// so a task due "today" stays today regardless of time zone or daylight saving changes.

const pad = (n) => String(n).padStart(2, '0');

export const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const todayISO = (now = new Date()) => toISO(now);

export function parseISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function isValidISO(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toISO(parseISO(value)) === value;
}

export function addDays(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

// Clamps to the last day of the target month (Jan 31 + 1 month = Feb 28/29).
export function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const lastDay = new Date(y, m - 1 + n + 1, 0).getDate();
  return toISO(new Date(y, m - 1 + n, Math.min(d, lastDay)));
}

// Whole days from `from` to `to` (positive if `to` is later). Rounding absorbs DST hours.
export function diffDays(from, to) {
  return Math.round((parseISO(to) - parseISO(from)) / 86400000);
}

export function nextDue(iso, repeat) {
  switch (repeat) {
    case 'daily':
      return addDays(iso, 1);
    case 'weekdays': {
      let next = addDays(iso, 1);
      while ([0, 6].includes(parseISO(next).getDay())) next = addDays(next, 1);
      return next;
    }
    case 'weekly':
      return addDays(iso, 7);
    case 'monthly':
      return addMonths(iso, 1);
    case 'yearly':
      return addMonths(iso, 12);
    default:
      return iso;
  }
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmt = (options) => new Intl.DateTimeFormat('pt-BR', options);
const F_WEEKDAY = fmt({ weekday: 'long' });
const F_DAY_MONTH = fmt({ day: 'numeric', month: 'short' });
const F_DAY_MONTH_YEAR = fmt({ day: 'numeric', month: 'short', year: 'numeric' });
const F_LONG = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
const stripDots = (s) => s.replace(/\./g, '');

// Short label for a due date: "Hoje", "Amanhã", "Sexta-feira", "3 de dez".
export function dueLabel(iso, today = todayISO()) {
  const diff = diffDays(today, iso);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Amanhã';
  if (diff === -1) return 'Ontem';
  const d = parseISO(iso);
  if (diff > 1 && diff < 7) return capitalize(F_WEEKDAY.format(d));
  const sameYear = d.getFullYear() === parseISO(today).getFullYear();
  return stripDots((sameYear ? F_DAY_MONTH : F_DAY_MONTH_YEAR).format(d));
}

export const longDate = (iso) => capitalize(F_LONG.format(parseISO(iso)));

export function dayHeading(iso, today = todayISO()) {
  return diffDays(today, iso) === 1 ? `Amanhã · ${longDate(iso)}` : longDate(iso);
}

export function daysAgoLabel(ms, today = todayISO()) {
  const days = diffDays(toISO(new Date(ms)), today);
  if (days <= 0) return 'hoje';
  if (days === 1) return 'ontem';
  return `há ${days} dias`;
}
