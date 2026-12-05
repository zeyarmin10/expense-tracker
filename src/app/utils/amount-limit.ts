/**
 * The longest amount any field accepts: nine digits before the decimal point
 * (999,999,999). Past that, a typed number pushed the field off the screen on
 * a phone, and no real expense, debt or price needs more.
 */
export const MAX_AMOUNT_DIGITS = 9;
export const MAX_AMOUNT = 999_999_999.99;

/**
 * Trims typed amount text (digits and at most one '.') to MAX_AMOUNT_DIGITS
 * whole digits, after dropping leading zeros so "000123" isn't cut short.
 */
export function clampAmountDigits(raw: string): string {
  const dot = raw.indexOf('.');
  const intPart = (dot === -1 ? raw : raw.slice(0, dot)).replace(/^0+(?=\d)/, '').slice(0, MAX_AMOUNT_DIGITS);
  return dot === -1 ? intPart : `${intPart}${raw.slice(dot)}`;
}
