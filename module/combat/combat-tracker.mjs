/**
 * The combat tracker for Action Order (Handbook p. 98; RQ-078; issue #99): no initiative column
 * or roll controls. Each row the user may pick shows a button to hand the turn to it, and
 * combatants who have acted this round are greyed out with a marker.
 * @module combat/combat-tracker
 */

import { actionOrderChoices, handOffTurn, hasActed, mayHandOff } from "./action-order.mjs";

const TEMPLATES = "systems/cortex-prime/templates/combat";

/** Context menu entries that only make sense with initiative. */
const INITIATIVE_ENTRIES = new Set(["COMBATANT.ACTIONS.Clear", "COMBATANT.ACTIONS.Reroll", "COMBAT.InitiativeReset"]);

export default class CortexCombatTracker extends foundry.applications.sidebar.tabs.CombatTracker {
  /** @override */
  static DEFAULT_OPTIONS = {
    actions: {
      handOff: CortexCombatTracker.#onHandOff
    }
  };

  /** @override */
  static PARTS = {
    header: { template: "templates/sidebar/tabs/combat/header.hbs" },
    tracker: { template: `${TEMPLATES}/tracker.hbs`, scrollable: [""] },
    footer: { template: `${TEMPLATES}/footer.hbs` }
  };

  /** @inheritDoc */
  async _prepareCombatContext(context, options) {
    await super._prepareCombatContext(context, options);
    context.actionOrder = this.#orderStatus(this.viewed);
  }

  /** @inheritDoc */
  async _prepareTrackerContext(context, options) {
    await super._prepareTrackerContext(context, options);
    const combat = this.viewed;
    if ( !combat ) return;
    const canPick = mayHandOff(combat);
    const choices = actionOrderChoices(combat);
    const i18n = game.i18n;
    const label = !combat.combatant ? (choices.newRound ? "CORTEX.Combat.OpensRound" : "CORTEX.Combat.GoesFirst")
      : (choices.newRound ? "CORTEX.Combat.OpensRound" : "CORTEX.Combat.ActsNext");
    for ( const turn of context.turns ?? [] ) {
      const combatant = combat.combatants.get(turn.id);
      turn.acted = combat.started && !turn.active && hasActed(combat, combatant);
      if ( turn.acted ) turn.css = [turn.css, "cp-acted"].filterJoin(" ");
      turn.handOff = (canPick && choices.ids.includes(turn.id))
        ? i18n.format(label, { name: turn.name, round: combat.round + 1 }) : null;
    }
  }

  /**
   * The line under the tracker that says whose pick it is.
   * @param {Combat|null} combat
   * @returns {string|null}
   */
  #orderStatus(combat) {
    if ( !combat?.started ) return null;
    const i18n = game.i18n;
    const current = combat.combatant;
    if ( !current ) return i18n.localize("CORTEX.Combat.GmPicksFirst");
    const name = current.visible ? current.name : i18n.localize("CORTEX.Combat.Hidden");
    const { newRound, ids } = actionOrderChoices(combat);
    if ( !ids.length ) return i18n.localize("CORTEX.Combat.NoneLeft");
    return i18n.format(newRound ? "CORTEX.Combat.PicksOpener" : "CORTEX.Combat.PicksNext", { name, round: combat.round + 1 });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    // The core header's bulk initiative rolls have nothing to roll.
    for ( const button of this.element.querySelectorAll('[data-action="rollAll"], [data-action="rollNPC"]') ) {
      const spacer = document.createElement("div");
      spacer.className = "spacer";
      button.replaceWith(spacer);
    }
  }

  /** @inheritDoc */
  _getEntryContextOptions() {
    return super._getEntryContextOptions().filter(entry => !INITIATIVE_ENTRIES.has(entry.label));
  }

  /** @inheritDoc */
  _getCombatContextOptions() {
    return super._getCombatContextOptions().filter(entry => !INITIATIVE_ENTRIES.has(entry.label));
  }

  /**
   * Hands the turn to the row's combatant.
   * @this {CortexCombatTracker}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onHandOff(event, target) {
    event.stopPropagation();
    const id = target.closest("[data-combatant-id]")?.dataset.combatantId;
    const combat = this.viewed;
    if ( !combat || !id ) return;
    target.disabled = true;
    try {
      const result = await handOffTurn(combat, id);
      if ( !result.ok ) ui.notifications.warn(game.i18n.localize(`CORTEX.Combat.Errors.${result.code}`));
    }
    finally {
      target.disabled = false;
    }
  }
}
