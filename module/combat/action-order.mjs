/**
 * Action Order in Foundry's combat tracker (Handbook p. 98; RQ-078; issue #99). A combat has no
 * initiative roll: the GM picks who goes first, the combatant whose turn it is picks who acts
 * next, and the last to act in a round picks who opens the next. The rules live in
 * module/rules/action-order.mjs; this module reads and writes the combat.
 *
 * A combatant has acted when its `actedRound` flag holds the combat's current round, so a new
 * round needs no write to every combatant: a player only ever writes to their own combatant and
 * to the combat's turn and round, which Foundry lets an owner of the current combatant do.
 * @module combat/action-order
 */

import { handOff, handOffChoices } from "../rules/action-order.mjs";

const SYSTEM_ID = "cortex-prime";

/** The combatant flag holding the last round in which it took its turn. */
export const ACTED_FLAG = "actedRound";

/** @returns {boolean} whether the combatant has taken its turn in the combat's current round */
export function hasActed(combat, combatant) {
  return combatant.getFlag(SYSTEM_ID, ACTED_FLAG) === combat.round;
}

/** @returns {import("../rules/action-order.mjs").OrderEntry[]} the combat's turns for the rules */
function orderEntries(combat) {
  return combat.turns.map(c => ({ id: c.id, acted: hasActed(combat, c), defeated: c.isDefeated }));
}

/**
 * Whether the user may pick who acts next: the GM always, once the combat has started; a player
 * only on the turn of a combatant they own.
 * @param {Combat} combat
 * @param {User} [user=game.user]
 * @returns {boolean}
 */
export function mayHandOff(combat, user = game.user) {
  if ( !combat?.started ) return false;
  if ( user.isGM ) return true;
  return combat.combatant?.testUserPermission(user, "OWNER") === true;
}

/**
 * What the tracker shows about the order: who may be picked next and whether that pick opens a
 * new round.
 * @param {Combat} combat
 * @returns {{newRound: boolean, ids: string[]}}
 */
export function actionOrderChoices(combat) {
  return handOffChoices(orderEntries(combat), combat.combatant?.id ?? null);
}

/**
 * Ends the current turn and gives the next one to a combatant: marks the current combatant as
 * having acted, then moves the combat's turn, and its round when the pick opens a new one. Fires
 * the same hooks as Foundry's own turn and round changes.
 * @param {Combat} combat
 * @param {string} nextId - the combatant to act next
 * @param {User} [user=game.user]
 * @returns {Promise<import("../rules/types.mjs").EngineResult<{round: number, nextId: string, actedId: string|null}>>}
 */
export async function handOffTurn(combat, nextId, user = game.user) {
  if ( !mayHandOff(combat, user) ) return { ok: false, code: "NOT_YOUR_PICK" };
  const result = handOff(orderEntries(combat), { round: combat.round, currentId: combat.combatant?.id ?? null, nextId });
  if ( !result.ok ) return result;
  const { round, actedId } = result.value;
  if ( actedId ) await combat.combatants.get(actedId)?.setFlag(SYSTEM_ID, ACTED_FLAG, combat.round);
  const turn = combat.turns.findIndex(c => c.id === nextId);
  const update = { round, turn };
  const options = { direction: 1 };
  Hooks.callAll(round === combat.round ? "combatTurn" : "combatRound", combat, update, options);
  await combat.update(update, options);
  return result;
}

/**
 * The Combat document of the system: Action Order instead of initiative.
 */
export class CortexCombat extends foundry.documents.Combat {
  /**
   * Starts round 1 with no one acting yet: the GM picks who goes first in the tracker.
   * @override
   */
  async startCombat() {
    this._playCombatSound("startEncounter");
    const updateData = { round: 1, turn: null };
    Hooks.callAll("combatStart", this, updateData);
    await this.update(updateData);
    await foundry.documents.ActiveEffect.registry.refresh("combatStart", { combat: this });
    return this;
  }

  /**
   * There is no initiative roll in Action Order (p. 98), so nothing is rolled.
   * @override
   */
  async rollInitiative() {
    ui.notifications.info(game.i18n.localize("CORTEX.Combat.NoInitiative"));
    return this;
  }

  /**
   * A steady order by name, then id, so a turn's index doesn't move when combatants act.
   * @override
   */
  _sortCombatants(a, b) {
    return (a.name ?? "").localeCompare(b.name ?? "", game.i18n.lang) || (a.id > b.id ? 1 : -1);
  }
}
