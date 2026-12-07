/**
 * Brazil has no DST since 2019, so a fixed offset is exact. Day boundaries are taken in
 * this zone instead of the server's: the API runs in UTC, and with UTC bounds an order
 * opened at 22:00 local on the 6th would already belong to the 7th and vanish from a
 * filter for "up to the 6th".
 */
const BRAZIL_OFFSET = '-03:00';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Start of the day (00:00:00.000, Brazil time) for a `YYYY-MM-DD` value. A full ISO
 * timestamp is an explicit instant and is used as-is.
 */
export function startOfDay(value: string): Date {
  return DATE_ONLY.test(value)
    ? new Date(`${value}T00:00:00.000${BRAZIL_OFFSET}`)
    : new Date(value);
}

/** End of the day (23:59:59.999, Brazil time) for a `YYYY-MM-DD` value. */
export function endOfDay(value: string): Date {
  return DATE_ONLY.test(value)
    ? new Date(`${value}T23:59:59.999${BRAZIL_OFFSET}`)
    : new Date(value);
}

/** Today's `YYYY-MM-DD` in Brazil time, independent of the server clock. */
export function todayInBrazil(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
