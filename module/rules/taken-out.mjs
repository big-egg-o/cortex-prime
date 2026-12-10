/**
 * Whether a character is out of the action, for the combat tracker's defeated mark and the
 * token's defeated status (issue #102). Pure: no Foundry.
 *
 * A character counts as out when:
 * - a complication attached to it is past d12 (Prime Core, p. 37);
 * - it is stressed out, or out of the game through trauma (Stress and Trauma, MOD, pp. 40–41),
 *   which also covers an extra taken out by stress (p. 116; RQ-075);
 * - it is a mob or a boss whose trait has lost its last die (pp. 117–118; RQ-075).
 *
 * A take-out by losing a test or contest (p. 22) is settled on its card and leaves nothing on the
 * character, so it isn't covered here.
 * @module rules/taken-out
 */
import { DEFAULT_MOB_SET } from "./actor-layout.mjs";
import { gmcThreat, harmStatus } from "./stress.mjs";

/**
 * Whether the character's own data puts it out of the action.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object|null} system - the character's system data, as plain data
 * @param {{complicationPastD12?: boolean}} [options] - whether a complication on it is past d12
 * @returns {boolean}
 */
export function isTakenOut(config, system, { complicationPastD12 = false } = {}) {
  if ( complicationPastD12 ) return true;
  if ( !system ) return false;
  const harm = harmStatus(config, system);
  if ( harm.stressedOut || harm.outOfGame ) return true;
  const threat = gmcThreat(system);
  if ( threat ) return !threat.ambiguous && (threat.kind !== "extra") && !threat.entry.dice?.length;
  // A mob rated in the Mob set: gmcThreat no longer finds it once its one rated entry has lost every die.
  const mob = system.blocks?.includes(DEFAULT_MOB_SET) ? (system.traits?.[DEFAULT_MOB_SET]?.entries ?? []) : [];
  return (mob.length > 0) && mob.every(entry => !entry.dice?.length);
}

/**
 * The defeated mark to set after a change, or null when the change didn't cross the line. Only a
 * change in or out of being taken out sets the mark, so a GM's own toggle in the tracker stays
 * until the character's state really changes.
 * @param {boolean} before - isTakenOut before the change
 * @param {boolean} after - isTakenOut after the change
 * @returns {boolean|null}
 */
export function defeatedChange(before, after) {
  return before === after ? null : after;
}

/**
 * The actor keys holding a complication past d12 in the trait store (p. 37).
 * @param {{traits: {beyondD12?: boolean, holder: {kind: string, actorId?: string}}[]}} store
 * @returns {Set<string>}
 */
export function complicationTakenOutKeys(store) {
  return new Set((store?.traits ?? []).filter(t => t.beyondD12 && (t.holder?.kind === "actor")).map(t => t.holder.actorId));
}
