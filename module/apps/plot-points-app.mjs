/**
 * The GM's plot point overview (ADR-056; the Plot Points spec's 2026-11-20 layout direction): the
 * bank and every PC's balance in one window that works without tokens on a scene, with the
 * Start session action (P7). Each gain or spend has a ledger entry.
 * @module apps/plot-points-app
 */

import { getGameConfig } from "../config/world-settings.mjs";
import { modEnabled } from "../rules/mods.mjs";
import { changeDoomPool, DOOM_KEEP_SETTING, DOOM_START_SETTING, getDoomPool, getDoomStart } from "../plot-points/doom-pool.mjs";
import { DOOM_SCENE_SPENDS, parseDoomDice } from "../rules/doom-pool.mjs";
import { DIE_SIZES } from "../rules/types.mjs";
import { changePlotPoints, getBank, holdsPlotPoints, sessionCharacters, sessionPlayers, startPlotPointSession } from "../plot-points/accounts.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Shows a refused change as a notification. */
function report(result) {
  if ( result.ok ) return;
  const doomKey = `CORTEX.Doom.Errors.${result.code}`;
  if ( game.i18n.has(doomKey) ) return ui.notifications.warn(game.i18n.localize(doomKey));
  const key = `CORTEX.PlotPoints.Errors.${result.code}`;
  ui.notifications.warn(game.i18n.has(key) ? game.i18n.localize(key) : result.code);
}

/**
 * @extends {foundry.applications.api.ApplicationV2}
 * @mixes HandlebarsApplicationMixin
 */
const SYSTEM_ID = "cortex-prime";

/**
 * Stores the doom pool's starting dice and whether leftover dice are kept (RQ-064), from the GM's
 * Plot points window. Only a GM can write world settings.
 * @param {HTMLElement|null} panel
 * @returns {Promise<boolean>}
 */
async function saveDoomStart(panel) {
  if ( !panel || !game.user.isGM ) return false;
  const parsed = parseDoomDice(panel.querySelector('[name="doomStart"]')?.value ?? "");
  if ( !parsed.ok ) {
    const key = `CORTEX.Doom.Errors.${parsed.code}`;
    ui.notifications.warn(game.i18n.has(key) ? game.i18n.localize(key) : parsed.code);
    return false;
  }
  await game.settings.set(SYSTEM_ID, DOOM_START_SETTING, parsed.value);
  await game.settings.set(SYSTEM_ID, DOOM_KEEP_SETTING, panel.querySelector('[name="doomKeep"]')?.checked === true);
  return true;
}

export default class PlotPointsApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: "cortex-prime-plot-points",
    classes: ["cortex-prime", "plot-points"],
    window: { title: "CORTEX.PlotPoints.Title", icon: "fa-solid fa-coins", contentClasses: ["standard-form"] },
    position: { width: 340 },
    actions: {
      bankGain: () => changePlotPoints({ account: { kind: "bank" }, delta: 1, reason: "GM_ADJUST" }).then(report),
      bankSpend: () => changePlotPoints({ account: { kind: "bank" }, delta: -1, reason: "GM_ADJUST" }).then(report),
      award: (_e, t) => changePlotPoints({ account: { kind: "actor", actorId: t.dataset.actorId }, delta: 1, reason: "AWARD" })
        .then(report),
      adjustDown: (_e, t) => changePlotPoints({
        account: { kind: "actor", actorId: t.dataset.actorId }, delta: -1, reason: "GM_ADJUST"
      }).then(report),
      startSession: async () => {
        // A second click would start a second session and pay the bank again (playtest PT-7.1).
        const yes = await DialogV2.confirm({
          window: { title: "CORTEX.PlotPoints.StartSession" },
          content: `<p>${game.i18n.localize("CORTEX.PlotPoints.StartSessionConfirm")}</p>`
        });
        if ( yes ) report(await startPlotPointSession());
      },
      doomAdd: (_e, t) => changeDoomPool("add", {
        size: Number(t.closest(".cp-doom-add")?.querySelector("select")?.value)
      }).then(report),
      doomScene: async (_e, target) => {
        if ( target.disabled ) return;
        target.disabled = true;
        const panel = target.closest(".cp-doom-pool");
        const selected = Array.from(panel.querySelectorAll('input[name="sceneDie"]:checked'), input => Number(input.value));
        try {
          report(await changeDoomPool("scene", { effect: panel.querySelector('[name="sceneEffect"]').value, selected }));
        } finally {
          target.disabled = false;
        }
      },
      doomStep: (_e, t) => changeDoomPool("step", { size: Number(t.closest(".cp-doom-die").dataset.size) }).then(report),
      doomSpend: (_e, t) => changeDoomPool("spend", { size: Number(t.closest(".cp-doom-die").dataset.size) }).then(report),
      doomSpendPp: () => changeDoomPool("spendPp").then(report),
      doomStartSave: (_e, target) => saveDoomStart(target.closest(".cp-doom-start"))
    }
  };

  /** @override */
  static PARTS = { body: { template: "systems/cortex-prime/templates/apps/plot-points.hbs" } };

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const players = sessionPlayers();
    const assigned = new Set(sessionCharacters(players).map(a => a.id));
    const pcs = game.actors.filter(holdsPlotPoints)
      .map(a => ({ id: a.id, name: a.name, balance: a.system.plotPoints, assigned: assigned.has(a.id) }))
      .sort((a, b) => (b.assigned - a.assigned) || a.name.localeCompare(b.name));
    const hint = modEnabled(getGameConfig(), "doomPool") ? "CORTEX.Doom.StartSessionHint"
      : modEnabled(getGameConfig(), "startingPlotPoints") ? "CORTEX.PlotPoints.AdditiveSessionHint" : "CORTEX.PlotPoints.StartSessionHint";
    const start = getDoomStart();
    const doom = modEnabled(getGameConfig(), "doomPool") ? {
      start: start.dice.map(size => `d${size}`).join(" "), keepLeftover: start.keepLeftover,
      dice: getDoomPool().map((size, index) => ({ size, index, canStep: size < 12 })),
      effects: DOOM_SCENE_SPENDS.map(id => ({ id, label: game.i18n.localize(`CORTEX.Doom.Effect.${id}`), hint: game.i18n.localize(`CORTEX.Doom.Guidance.${id}`) })),
      sizes: DIE_SIZES.map(size => ({ size, selected: size === 6 }))
    } : null;
    return Object.assign(context, {
      bank: getBank(), pcs, doom, sessionHint: game.i18n.format(hint, { playerCount: players.length })
    });
  }

  /** Keep a pending scene spend through balance refreshes while the displayed pool still matches. */
  _preSyncPartState(partId, next, prior, state) {
    super._preSyncPartState(partId, next, prior, state);
    const dice = [...next.querySelectorAll('input[name="sceneDie"]')];
    const previous = [...prior.querySelectorAll('input[name="sceneDie"]')];
    if ( !dice.length || dice.length !== previous.length || dice.some((die, i) => die.value !== previous[i].value) ) return;
    for ( const [i, die] of dice.entries() ) die.checked = previous[i].checked;
    const select = next.querySelector('[name="sceneEffect"]');
    select.value = prior.querySelector('[name="sceneEffect"]').value;
    next.querySelector(".cp-doom-guidance").textContent = select.selectedOptions[0].dataset.hint;
  }

  /** Show the suggested die size for the chosen effect beside the selector. */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const select = this.element.querySelector('[name="sceneEffect"]');
    select?.addEventListener("change", () => {
      this.element.querySelector(".cp-doom-guidance").textContent = select.selectedOptions[0].dataset.hint;
    });
  }

  /** Renders the open window again after any balance changed. */
  static refresh() {
    const app = foundry.applications.instances.get("cortex-prime-plot-points");
    if ( app?.rendered ) app.render();
  }

  /** Opens the window for a GM. */
  static open() {
    if ( !game.user.isGM ) return;
    const app = foundry.applications.instances.get("cortex-prime-plot-points") ?? new PlotPointsApp();
    return app.render({ force: true });
  }
}
