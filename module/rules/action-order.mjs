/**
 * Action Order (Handbook p. 98, Prime Core; RQ-078 reading C): the turn order of a combat. There
 * is no initiative roll. The GM picks who goes first, every character gets one turn a round,
 * whoever just acted picks the next character to act, and the last to act in a round picks who
 * opens the next round, themselves included. Characters who have acted are shown as such (turn
 * markers). Taking Initiative (MOD, p. 99) and Dramatic Order (MOD, p. 98) are not built here.
 * Pure: no Foundry.
 * @module rules/action-order
 */
import { fail, ok } from "./result.mjs";

/**
 * @typedef {object} OrderEntry
 * @property {string} id - the combatant's id
 * @property {boolean} acted - whether it has taken its turn this round
 * @property {boolean} defeated - whether it is out of the fight, so it gets no turn
 */

/**
 * Who the current actor may hand the turn to. While someone still waits for a turn this round,
 * only they can be picked. Once everyone has acted, the pick opens a new round and anyone still
 * in the fight can be picked, the last actor included. With no current actor (the start of the
 * combat, or the actor was removed), the same lists apply to the GM's pick.
 * @param {OrderEntry[]} entries
 * @param {string|null} currentId - the combatant whose turn it is
 * @returns {{newRound: boolean, ids: string[]}}
 */
export function handOffChoices(entries, currentId) {
  const live = entries.filter(entry => !entry.defeated);
  const waiting = live.filter(entry => !entry.acted && (entry.id !== currentId));
  if ( waiting.length ) return { newRound: false, ids: waiting.map(entry => entry.id) };
  return { newRound: true, ids: live.map(entry => entry.id) };
}

/**
 * The turn handed from the current actor to the next one.
 * Check order: (1) the combat has started (round 1 or later), else NOT_STARTED; (2) the next
 * actor is one of handOffChoices, else NOT_A_CHOICE.
 * @param {OrderEntry[]} entries
 * @param {{round: number, currentId: string|null, nextId: string}} turn
 * @returns {import("./types.mjs").EngineResult<{round: number, nextId: string, actedId: string|null}>}
 *   round is the round the next actor acts in; actedId is the actor whose turn ends, if any
 */
export function handOff(entries, { round, currentId, nextId }) {
  if ( !Number.isInteger(round) || (round < 1) ) return fail("NOT_STARTED");
  const choices = handOffChoices(entries, currentId);
  if ( !choices.ids.includes(nextId) ) return fail("NOT_A_CHOICE");
  return ok({ round: choices.newRound ? round + 1 : round, nextId, actedId: currentId ?? null });
}
