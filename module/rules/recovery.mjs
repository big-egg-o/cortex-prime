/**
 * Recovery tests linked to what they recover (#105): Recovering from Complications (Prime Core,
 * pp. 37–38), Recovering Stress (Stress, MOD, p. 40, which uses the complication procedure) and
 * recovering trauma (Trauma, MOD, p. 41; RQ-061, RQ-062 A).
 *
 * A recovery test is a test against d8 d8 plus the die being recovered. The die joins the GM's
 * difficulty pool with a `recovery` source that names what it recovers, so the test card started
 * from that roll can find it again and apply the result the GM's Recover already computes
 * (trackAfterRecovery, recoverTrackChanges). The source keeps the usual fields: `actorId` is the
 * holder's actor key, and `traitId` is `<track>:<setId>:<typeId>` for stress or trauma, or
 * `complication:<traitId>` for a complication in the temporary trait store.
 * @module rules/recovery
 */
import { trackAfterRecovery } from "./stress.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** The source kind of the die being recovered, in a recovery test's difficulty pool. */
export const RECOVERY_KIND = "recovery";

/** The base difficulty dice of a recovery test (pp. 37–38, 40, 41). */
export const RECOVERY_BASE_DICE = Object.freeze([8, 8]);

/** What a recovery test can be about. */
export const RECOVERY_TARGET_TRACKS = Object.freeze(["stress", "trauma", "complication"]);

const ID_PART = /^[A-Za-z0-9]+$/;

/**
 * @typedef {{track: "stress"|"trauma", actorKey: string, setId: string, typeId: string}
 *   |{track: "complication", actorKey: string|null, traitId: string}} RecoveryTarget
 */

/**
 * The pool die that stands for what a recovery test recovers.
 * @param {RecoveryTarget} target
 * @param {number} size - the die being recovered
 * @param {string} label - what the card shows for it
 * @returns {import("./types.mjs").EngineResult<{size: number, source: import("./types.mjs").DieSource}>}
 *   refuses INVALID_INPUT for a target that isn't one, INVALID_DIE_SIZE
 */
export function recoveryDie(target, size, label) {
  const traitId = encodeTarget(target);
  if ( !traitId ) return fail("INVALID_INPUT");
  if ( !DIE_SIZES.includes(size) ) return fail("INVALID_DIE_SIZE");
  if ( (typeof label !== "string") || !label.trim() ) return fail("INVALID_INPUT");
  return ok({ size, source: { kind: RECOVERY_KIND, actorId: target.actorKey ?? null, traitId, label: label.trim() } });
}

/** @returns {string|null} the target as a source's traitId, or null when it isn't a target */
function encodeTarget(target) {
  if ( !target || !RECOVERY_TARGET_TRACKS.includes(target.track) ) return null;
  if ( target.track === "complication" ) {
    const owner = (target.actorKey === null) || (target.actorKey === undefined) || (typeof target.actorKey === "string");
    return (owner && ID_PART.test(target.traitId ?? "")) ? `complication:${target.traitId}` : null;
  }
  if ( (typeof target.actorKey !== "string") || !target.actorKey ) return null;
  if ( !ID_PART.test(target.setId ?? "") || !ID_PART.test(target.typeId ?? "") ) return null;
  return `${target.track}:${target.setId}:${target.typeId}`;
}

/**
 * What a recovery die's source recovers, or null when it isn't a recovery die's.
 * @param {import("./types.mjs").DieSource} source
 * @returns {RecoveryTarget|null}
 */
export function recoveryTargetOfSource(source) {
  if ( (source?.kind !== RECOVERY_KIND) || (typeof source.traitId !== "string") ) return null;
  const parts = source.traitId.split(":");
  if ( (parts[0] === "complication") && (parts.length === 2) && ID_PART.test(parts[1]) ) {
    return { track: "complication", actorKey: (typeof source.actorId === "string") ? source.actorId : null, traitId: parts[1] };
  }
  if ( ["stress", "trauma"].includes(parts[0]) && (parts.length === 3) && parts.slice(1).every(p => ID_PART.test(p))
    && (typeof source.actorId === "string") && source.actorId ) {
    return { track: parts[0], actorKey: source.actorId, setId: parts[1], typeId: parts[2] };
  }
  return null;
}

/**
 * What a difficulty pool recovers: the target of its recovery die. Null when it has none, or dice
 * for more than one target, since one test recovers one thing.
 * @param {{source: import("./types.mjs").DieSource}[]} dice - a pool or its rolled dice
 * @returns {RecoveryTarget|null}
 */
export function recoveryTargetOf(dice) {
  if ( !Array.isArray(dice) ) return null;
  const targets = dice.map(die => recoveryTargetOfSource(die?.source)).filter(Boolean);
  const keys = new Set(targets.map(t => JSON.stringify(t)));
  return keys.size === 1 ? targets[0] : null;
}

/**
 * The difficulty pool of a recovery test, as pool dice to append: d8 d8 and the recovered die.
 * @param {RecoveryTarget} target
 * @param {number} size - the die being recovered
 * @param {{base: string, die: string}} labels - the base dice's label and the recovered die's
 * @returns {import("./types.mjs").EngineResult<{size: number, source: import("./types.mjs").DieSource}[]>}
 */
export function recoveryPoolDice(target, size, labels) {
  const die = recoveryDie(target, size, labels?.die);
  if ( !die.ok ) return die;
  if ( (typeof labels.base !== "string") || !labels.base.trim() ) return fail("INVALID_INPUT");
  const base = RECOVERY_BASE_DICE.map(s => ({ size: s, source: { kind: "difficulty", label: labels.base.trim() } }));
  return ok([...base, die.value]);
}

/**
 * A recovery test's result as Recover takes it: whether the test beat the difficulty (a tie fails,
 * p. 41), the largest effect die of the roll as it stands after its end choices, and how many
 * hitches the roller's dice show.
 * @param {{success: boolean, effects: {size: number}[]}} result - the test's result (testResult)
 * @param {{hitch: boolean}[]|null} rolled - the roller's rolled dice, or null for a typed total
 * @returns {{beaten: boolean, effect: number|null, hitches: number|null}} hitches is null when
 *   there are no dice to count
 */
export function recoveryTestFacts(result, rolled) {
  const sizes = (result?.effects ?? []).map(e => e?.size).filter(size => DIE_SIZES.includes(size));
  return {
    beaten: result?.success === true,
    effect: sizes.length ? Math.max(...sizes) : null,
    hitches: Array.isArray(rolled) ? rolled.filter(die => die?.hitch === true).length : null
  };
}

/**
 * A complication after a recovery test, as the store's step and remove take it (pp. 37–38): beaten
 * with a larger effect die, it is removed; beaten otherwise, it steps down once; failed, it stays,
 * stepped up once per hitch. Beaten with a hitch, the GM may pay a PP for a new related d6
 * complication (`gmOption`), which this doesn't apply.
 * @param {number} current - the complication's die (d12 for one past d12)
 * @param {{beaten: boolean, effect?: number|null, hitches?: number}} test
 * @returns {import("./types.mjs").EngineResult<{remove: boolean, steps: number, gmOption: boolean}>}
 *   steps is 0 when nothing changes; refuses as trackAfterRecovery does for stress
 */
export function complicationAfterRecovery(current, test) {
  const next = trackAfterRecovery("stress", current, test);
  if ( !next.ok ) return next;
  const { die, gmOption } = next.value;
  if ( test.beaten ) return ok({ remove: die === null, steps: die === null ? 0 : -1, gmOption });
  return ok({ remove: false, steps: test.hitches ?? 0, gmOption });
}
