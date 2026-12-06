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
 * The doom die sizes a hitch could step up (RQ-066 A): not a d12, and none smaller than the
 * smallest hitch still open, because the die that acts is the largest hitch chosen and a smaller
 * die can never be stepped by it.
 * @param {number[]} dice - the pool
 * @param {number[]} hitchSizes - the open hitches' die sizes
 * @returns {number[]} distinct sizes, smallest first
 */
export function doomStepSizes(dice, hitchSizes) {
  if ( !doomPoolWellFormed(dice) || !Array.isArray(hitchSizes) || !hitchSizes.length ) return [];
  const least = Math.min(...hitchSizes);
  return sorted([...new Set(dice)]).filter(size => (size < 12) && (size >= least));
}

/**
 * The pool with the die at `index` stepped up once (p. 32). A d12 doom die can't be stepped up
 * (RQ-006). Which doom dice a hitch may step is doomFromHitch's check (RQ-066).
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
 * What hitches the GM activates on one roll do to the doom pool (p. 32; RQ-065 A, RQ-066 A). The
 * GM gets one doom action per roll. The largest chosen hitch die acts: it adds a die of its size,
 * or, with `stepSize`, steps up one doom die of that size, which must be the same size or larger
 * and smaller than d12. Each further hitch steps that die once more. Steps that would pass d12 are
 * refused (RQ-006), so the GM can activate fewer hitches.
 * @param {number[]} dice - the doom pool
 * @param {number[]} hitchSizes - the sizes of the hitch dice the GM chose, at least one
 * @param {number|null} [stepSize] - the doom die to step up, by size; null adds a die
 * @returns {import("./types.mjs").EngineResult<{dice: number[], die: number, from: number|null}>}
 *   the pool, the doom die's size after the steps, and its size before (null for an added die)
 */
export function doomFromHitch(dice, hitchSizes, stepSize = null) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  if ( !Array.isArray(hitchSizes) || !hitchSizes.length || !hitchSizes.every(size => DIE_SIZES.includes(size)) ) {
    return fail("INVALID_DIE_SIZE");
  }
  const acting = Math.max(...hitchSizes);
  const pool = sorted(dice);
  let from = null;
  let steps = hitchSizes.length - 1;
  if ( stepSize !== null ) {
    if ( !DIE_SIZES.includes(stepSize) ) return fail("INVALID_DIE_SIZE");
    if ( !pool.includes(stepSize) ) return fail("DOOM_DIE_NOT_FOUND");
    if ( stepSize < acting ) return fail("DOOM_STEP_SMALLER");
    from = stepSize;
    pool.splice(pool.indexOf(stepSize), 1);
    steps += 1;
  }
  let die = from ?? acting;
  for ( let i = 0; i < steps; i++ ) {
    const step = stepDie(die, 1);
    if ( step.beyond ) return fail("DOOM_D12_STEP");
    die = step.size;
  }
  return ok({ dice: sorted([...pool, die]), die, from });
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

/** The starting dice when the GM sets none (p. 32): d6 d6. */
export const DEFAULT_DOOM_START = Object.freeze([6, 6]);

/**
 * Reads dice written as text, such as "d6 d6 d8" or "d6, d8", for the starting dice.
 * @param {unknown} text
 * @returns {import("./types.mjs").EngineResult<number[]>} the sizes, smallest first; at least one
 */
export function parseDoomDice(text) {
  if ( typeof text !== "string" ) return fail("INVALID_INPUT");
  const parts = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if ( !parts.length ) return fail("DOOM_START_EMPTY");
  const dice = [];
  for ( const part of parts ) {
    const match = /^d(\d+)$/.exec(part);
    const size = match ? Number(match[1]) : NaN;
    if ( !DIE_SIZES.includes(size) ) return fail("INVALID_DIE_SIZE");
    dice.push(size);
  }
  return ok(sorted(dice));
}

/**
 * The doom pool at the start of a session (p. 32; RQ-064 C with A as the default). By default the
 * pool is the starting dice and leftover dice are lost. With `keepLeftover` the leftover pool is
 * kept, with the starting dice as a floor: each starting die is matched to a different leftover die
 * of its size or larger, and every starting die without a match is added. The pool has no maximum.
 * @param {number[]} leftover - the pool before the session starts
 * @param {number[]} start - the starting dice, at least one
 * @param {boolean} keepLeftover
 * @returns {import("./types.mjs").EngineResult<number[]>}
 */
export function doomStart(leftover, start, keepLeftover) {
  if ( !doomPoolWellFormed(leftover) || !doomPoolWellFormed(start) ) return fail("INVALID_DOOM_POOL");
  if ( !start.length ) return fail("DOOM_START_EMPTY");
  if ( typeof keepLeftover !== "boolean" ) return fail("INVALID_INPUT");
  if ( !keepLeftover ) return ok(sorted(start));
  const unused = sorted(leftover);
  const added = [];
  for ( const size of sorted(start).reverse() ) {
    const index = unused.findIndex(die => die >= size);
    if ( index === -1 ) added.push(size);
    else unused.splice(index, 1);
  }
  return ok(sorted([...leftover, ...added]));
}

/** The source kind of a die rolled from the doom pool (p. 32; RQ-068). */
export const DOOM_KIND = "doom";

/**
 * The doom dice the GM may roll from the pool builder (p. 32; RQ-068 A): one choice per die in the
 * pool, smallest first. A doom roll is a difficulty roll: the GM keeps two results and picks an
 * effect die, and its 1s are the players' opportunities. Rolling a doom die for a test leaves it
 * in the pool (rule 6); for a contest it is spent before the roll (rule 7), which the caller does.
 * @param {number[]} dice - the doom pool
 * @param {(size: number) => string} label - the die's label, such as "Doom d8"
 * @returns {{group: "doom", traitId: string, name: string, kind: "doom", size: number,
 *   source: {kind: "doom", traitId: string, label: string}, warnings: string[], d4Gain: false}[]}
 */
export function doomPoolChoices(dice, label) {
  if ( !doomPoolWellFormed(dice) ) return [];
  return sorted(dice).map((size, index) => {
    const traitId = `doom.${index}`;
    const name = label(size);
    return { group: DOOM_KIND, traitId, name, kind: DOOM_KIND, size, source: { kind: DOOM_KIND, traitId, label: name },
      warnings: [], d4Gain: false };
  });
}

/**
 * The doom dice a pool spends when it is rolled for a contest (p. 32, rule 7): each doom die leaves
 * the pool before the roll. Refused when the pool no longer holds them all.
 * @param {number[]} dice - the doom pool
 * @param {{size: number, source?: {kind?: string}}[]} pool - the dice pool to be rolled
 * @returns {import("./types.mjs").EngineResult<{dice: number[], spent: number[]}>}
 */
export function doomSpendForContest(dice, pool) {
  if ( !doomPoolWellFormed(dice) ) return fail("INVALID_DOOM_POOL");
  const remaining = sorted(dice);
  const spent = [];
  for ( const die of (Array.isArray(pool) ? pool : []).filter(d => d?.source?.kind === DOOM_KIND) ) {
    const index = remaining.indexOf(die.size);
    if ( index === -1 ) return fail("DOOM_DIE_NOT_FOUND");
    spent.push(...remaining.splice(index, 1));
  }
  return ok({ dice: remaining, spent: sorted(spent) });
}
