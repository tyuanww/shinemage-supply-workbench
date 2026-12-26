import { daysInMonth } from './values/calendar.js';
import { localDate, type LocalDate } from './values/local-date.js';

const ISO_DATE_LENGTH = 10;
const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_WIDTH = 4;
const PAD = 2;
const DAYS_PER_WEEK = 7;
const EPOCH_MONDAY = localDate('2024-01-01');

const MILLISECONDS_PER_DAY = 86_400_000;
const MIN_EPOCH_DAY = Date.parse('0001-01-01') / MILLISECONDS_PER_DAY;
const MAX_EPOCH_DAY = Date.parse('9999-12-31') / MILLISECONDS_PER_DAY;
const MONTHS_IN_YEAR = 12;

let lastFormatter: {
  readonly timeZone: string;
  readonly formatter: Intl.DateTimeFormat;
  readonly isIsoLayout: boolean;
} | undefined;

export function businessDay(instant: string, timeZone: string): LocalDate {
  const parsed = Date.parse(instant);
  if (!Number.isFinite(parsed)) throw new Error('业务日无法从时区算出');
  return localDate(zonedDate(parsed, timeZone));
}

export function addDays(date: LocalDate, days: number): LocalDate {
  if (!Number.isInteger(days)) throw new Error('天数必须是整数');
  const result = toEpochDay(date) + days;
  if (result < MIN_EPOCH_DAY || result > MAX_EPOCH_DAY) {
    throw new Error('业务日超出范围');
  }
  return localDate(new Date(result * MILLISECONDS_PER_DAY).toISOString().slice(0, ISO_DATE_LENGTH));
}

export function diffDays(later: LocalDate, earlier: LocalDate): number {
  return toEpochDay(later) - toEpochDay(earlier);
}

export function compareDates(left: LocalDate, right: LocalDate): -1 | 0 | 1 {
  requireCalendarYear(left);
  requireCalendarYear(right);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function weekStart(date: LocalDate): LocalDate {
  const sinceMonday = mod(diffDays(date, EPOCH_MONDAY), DAYS_PER_WEEK);
  return addDays(date, -sinceMonday);
}

export function recentMonth(today: LocalDate): { readonly from: LocalDate; readonly to: LocalDate } {
  const [yearText, monthText, dayText] = today.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? MONTHS_IN_YEAR : month - 1;
  const previousDay = Math.min(Number(dayText), daysInMonth(previousYear, previousMonth));
  const from = localDate(`${pad(previousYear, YEAR_WIDTH)}-${pad(previousMonth, PAD)}-${pad(previousDay, PAD)}`);
  return { from, to: today };
}

function zonedDate(instant: number, timeZone: string): string {
  try {
    let parts: Intl.DateTimeFormatPart[];
    if (lastFormatter !== undefined && lastFormatter.timeZone === timeZone) {
      const { formatter, isIsoLayout } = lastFormatter;
      const formatted = isIsoLayout ? formatter.format(instant) : undefined;
      if (formatted !== undefined && ISO_DATE_SHAPE.test(formatted)) return formatted;
      parts = formatter.formatToParts(instant);
    } else {
      const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      parts = formatter.formatToParts(instant);
      const layout = parts.map(({ type, value }) => type === 'literal' ? value : type).join('');
      lastFormatter = { timeZone, formatter, isIsoLayout: layout === 'year-month-day' };
    }
    const year = part(parts, 'year');
    const month = part(parts, 'month');
    const day = part(parts, 'day');
    return `${year}-${month.padStart(PAD, '0')}-${day.padStart(PAD, '0')}`;
  } catch (error) {
    if (error instanceof RangeError) throw new Error('业务日无法从时区算出', { cause: error });
    throw error;
  }
}
function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  const found = parts.find((item) => item.type === type)?.value;
  if (found === undefined) throw new Error('业务日无法从时区算出');
  return found;
}

function requireCalendarYear(date: LocalDate): void {
  if (date.startsWith('0000-')) throw new Error('业务日超出范围');
}

function toEpochDay(date: LocalDate): number {
  requireCalendarYear(date);
  return Date.parse(date) / MILLISECONDS_PER_DAY;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
