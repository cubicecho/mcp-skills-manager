// The one order names, paths and other text are sorted in, on the server and in the web app.

/** The locale text is compared in, fixed so the order is the same on every machine. */
const ORDER_LOCALE = 'en';

/**
 * Orders two texts.
 *
 * @param a - The first.
 * @param b - The second.
 * @returns Negative, zero or positive, as `Array.prototype.sort` wants.
 */
export function byText(a: string, b: string): number {
  return a.localeCompare(b, ORDER_LOCALE);
}

/**
 * Orders two named things by name.
 *
 * @param a - The first.
 * @param b - The second.
 * @returns Negative, zero or positive, as `Array.prototype.sort` wants.
 *
 * @remarks
 * This is the one order skills are listed and loaded in, and so the order that decides which of two skills keeps
 * a shared prompt name.
 */
export function byName(a: { name: string }, b: { name: string }): number {
  return byText(a.name, b.name);
}
