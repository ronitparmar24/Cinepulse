/**
 * "1 clash", "3 clashes", "1 open market". Pass `many` when adding "s" is wrong.
 */
export function plural(count: number, one: string, many = /(s|x|z|ch|sh)$/i.test(one) ? `${one}es` : `${one}s`): string {
  return Math.abs(count) === 1 ? one : many;
}

/** The count followed by the right word form: pluralCount(1, 'clash') === '1 clash'. */
export function pluralCount(count: number, one: string, many?: string): string {
  return `${count} ${plural(count, one, many)}`;
}
