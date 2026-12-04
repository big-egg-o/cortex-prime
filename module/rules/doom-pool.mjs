/**
 * Doom Pool (MOD), Handbook p. 32: the GM's pool of dice that replaces the bank and difficulty
 * dice. This module holds the pool arithmetic; the pool itself is a world setting written by the
 * GM. Pools are kept sorted from the smallest die up. Pure: no Foundry.
 * @module rules/doom-pool
 */
import { stepDie } from "./dice.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** @returns {number[]} a sorted copy */
function sorted(dice) {
  return [...dice].sort((a, b) => a - b);
}

/**
 * Whether a stored pool can be used: a list of die sizes.
 * @param {unknown} dice
 * @returns {boolean}
 */
export function doomPoolWellFormed(dice) {
  return Array.isArray(dice) && dice.every(size => DIE_SIZES.includes(size));
}

/**
 * The pool with one more die, such as the die that rolled a hitch the GM activated (p. 32).
 * @param {number[]} dice
 * @param {number} size
 * @returns {import("./types.mjs").EngineResult<number[]>}
 */
export function doomAdd(dice, size) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  if ( !DIE_SIZES.includes(size) ) return fail("INVALID_DIE_SIZE");
  return ok(sorted([...dice, size]));
}

/**
 * The pool with the die at `index` stepped up once (p. 32). A d12 doom die can't be stepped up
 * (RQ-006). Which hitch die may step which doom die is RQ-066; this function takes the GM's choice.
 * @param {number[]} dice
 * @param {number} index - position in the sorted pool
 * @returns {import("./types.mjs").EngineResult<number[]>}
 */
export function doomStepUp(dice, index) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  const pool = sorted(dice);
  if ( !Number.isInteger(index) || (index < 0) || (index >= pool.length) ) return fail("DOOM_DIE_NOT_FOUND");
  const step = stepDie(pool[index], 1);
  if ( step.beyond ) return fail("DOOM_D12_STEP");
  pool[index] = step.size;
  return ok(sorted(pool));
}

/**
 * The pool after the die at `index` is spent: added to a GMC's contest pool, added to a test's
 * total, or spent on a scene effect (p. 32). The die leaves the pool.
 * @param {number[]} dice
 * @param {number} index - position in the sorted pool
 * @returns {import("./types.mjs").EngineResult<{dice: number[], spent: number}>}
 */
export function doomSpend(dice, index) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  const pool = sorted(dice);
  if ( !Number.isInteger(index) || (index < 0) || (index >= pool.length) ) return fail("DOOM_DIE_NOT_FOUND");
  const [spent] = pool.splice(index, 1);
  return ok({ dice: pool, spent });
}

/**
 * The die spent in place of one PP (p. 32): a d6, or, with no d6, the smallest larger die. A pool
 * with only smaller dice can't pay a PP.
 * @param {number[]} dice
 * @returns {import("./types.mjs").EngineResult<{dice: number[], spent: number}>}
 */
export function doomSpendForPlotPoint(dice) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  const pool = sorted(dice);
  const index = pool.findIndex(size => size >= 6);
  if ( index === -1 ) return fail("NO_DOOM_DIE_FOR_PP");
  return doomSpend(pool, index);
}

/** Common scene spends (MOD, Handbook p. 32). Tables choose the sizes of the dice. */
export const DOOM_SCENE_SPENDS = Object.freeze([
  "asset", "complication", "distinction", "interrupt", "extra", "gmc", "split", "endScene"
]);

/** Pay for a narrated effect with the selected die sizes. Repeated sizes require distinct dice. */
export function doomSceneSpend(dice, effect, selected) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  if ( !DOOM_SCENE_SPENDS.includes(effect) ) return fail("INVALID_INPUT");
  const count = effect === "endScene" ? 2 : 1;
  if ( !Array.isArray(selected) || selected.length !== count ) return fail(count === 2 ? "SELECT_TWO_DOOM_DICE" : "SELECT_ONE_DOOM_DIE");
  const pool = sorted(dice);
  for ( const size of selected ) {
    const index = pool.indexOf(size);
    if ( index < 0 ) return fail("DOOM_DIE_NOT_FOUND");
    pool.splice(index, 1);
  }
  return ok(pool);
}
