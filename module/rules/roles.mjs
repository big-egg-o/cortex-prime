/**
 * Roles (MOD), Handbook p. 58: a game may replace skills with three to six roles, each rated
 * d4 to d12, and a starting PC usually rates them with one d10, one d8, one d4 and any others
 * at d6. The usual array is creation guidance only (ADR-029, ADR-041): nothing here refuses or
 * rewrites a rating.
 */

/** The fewest and most roles a game usually uses. */
export const ROLE_COUNT_MIN = 3;
export const ROLE_COUNT_MAX = 6;

/**
 * The usual starting array for a number of roles, highest first, or null outside three to six.
 * @param {number} count
 * @returns {import("./types.mjs").DieSize[]|null}
 */
export function usualRoleArray(count) {
  if ( !Number.isInteger(count) || (count < ROLE_COUNT_MIN) || (count > ROLE_COUNT_MAX) ) return null;
  return [10, 8, ...Array(count - 3).fill(6), 4];
}

/**
 * How a character's roles compare with the usual array. Each role's rating is its stored dice; a
 * role with no single die (unrated, or several dice) never matches.
 * @param {(readonly number[])[]} ratings - one rating per role of the set, in any order
 * @returns {{count: number, usual: import("./types.mjs").DieSize[]|null, countOutside: boolean,
 *   matches: boolean}}
 */
export function roleGuidance(ratings) {
  const list = Array.isArray(ratings) ? ratings : [];
  const count = list.length;
  const usual = usualRoleArray(count);
  if ( usual === null ) return { count, usual, countOutside: true, matches: false };
  const singles = list.map(dice => (Array.isArray(dice) && (dice.length === 1)) ? dice[0] : null);
  const sorted = singles.includes(null) ? null : [...singles].sort((a, b) => b - a);
  const matches = (sorted !== null) && sorted.every((die, i) => die === usual[i]);
  return { count, usual, countOutside: false, matches };
}
