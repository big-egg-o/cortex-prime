/**
 * The doom pool in Foundry (Doom Pool (MOD), Handbook p. 32; DRAFT · Doom Pool). The pool is a
 * world setting that only a GM writes, changed through the pure functions in rules/doom-pool.mjs.
 * Each change posts one chat line, so the table sees the pool move and the GM can undo by hand.
 * @module plot-points/doom-pool
 */

import { doomAdd, doomPoolWellFormed, doomSceneSpend, doomSpend, doomSpendForPlotPoint, doomStepUp } from "../rules/doom-pool.mjs";
import { settingOperation, writeCompleteBatch } from "../config/world-settings.mjs";
import { DIE_SIZES } from "../rules/types.mjs";

const SYSTEM_ID = "cortex-prime";

/** The key of the doom pool setting. */
export const DOOM_POOL_SETTING = "doomPool";

/** Registers the doom pool setting; called from the `init` hook. */
export function registerDoomPoolSetting() {
  const { ArrayField, NumberField } = foundry.data.fields;
  game.settings.register(SYSTEM_ID, DOOM_POOL_SETTING, {
    name: "CORTEX.Doom.Title",
    scope: "world",
    config: false,
    type: new ArrayField(new NumberField({ required: true, nullable: false, integer: true, choices: [...DIE_SIZES] })),
    default: [],
    onChange: () => Hooks.callAll("cortexPrimePlotPointsChanged")
  });
}

/** @returns {number[]} the doom pool's dice, smallest first */
export function getDoomPool() {
  const dice = game.settings.get(SYSTEM_ID, DOOM_POOL_SETTING);
  return doomPoolWellFormed(dice) ? [...dice].sort((a, b) => a - b) : [];
}

/** @returns {string} dice as the card and the window show them, such as "d6 d6 d8" */
export function doomText(dice) {
  return dice.length ? dice.map(size => `d${size}`).join(" ") : game.i18n.localize("CORTEX.Doom.Empty");
}

/**
 * Changes the doom pool on the GM's client and posts the change.
 * @param {"add"|"step"|"spend"|"spendPp"|"scene"} action
 * @param {{size?: number, index?: number, effect?: string, selected?: number[]}} [input]
 * @returns {Promise<{ok: boolean, code?: string, value?: object}>}
 */
export async function changeDoomPool(action, { size, index, effect, selected } = {}) {
  if ( !game.user.isGM ) return { ok: false, code: "GM_REQUIRED" };
  const before = getDoomPool();
  let result;
  let detail;
  if ( action === "add" ) {
    result = doomAdd(before, size);
    detail = { die: `d${size}` };
  }
  else if ( action === "step" ) {
    result = doomStepUp(before, index);
    detail = { die: `d${before[index]}` };
  }
  else if ( action === "spend" || action === "spendPp" ) {
    const spent = action === "spend" ? doomSpend(before, index) : doomSpendForPlotPoint(before);
    if ( !spent.ok ) return spent;
    result = { ok: true, value: spent.value.dice };
    detail = { die: `d${spent.value.spent}` };
  }
  else if ( action === "scene" ) {
    result = doomSceneSpend(before, effect, selected);
    if ( !result.ok ) return result;
    detail = { die: doomText(selected), effect: game.i18n.localize(`CORTEX.Doom.Effect.${effect}`) };
  }
  else return { ok: false, code: "INVALID_INPUT" };
  if ( !result.ok ) return result;
  const dice = result.value;
  try {
    const key = { add: "Added", step: "Stepped", spend: "Spent", spendPp: "SpentPp", scene: "Scene" }[action];
    const text = game.i18n.format(`CORTEX.Doom.Log.${key}`, { ...detail, pool: doomText(dice) });
    const message = {
      content: `<p class="cp-doom-entry">${foundry.utils.escapeHTML(text)}</p>`,
      speaker: { alias: game.i18n.localize("CORTEX.Doom.Title") }
    };
    const written = await writeCompleteBatch([
      settingOperation(DOOM_POOL_SETTING, dice),
      { action: "create", documentName: "ChatMessage", data: [message] }
    ]);
    if ( !written ) return { ok: false, code: "WRITE_FAILED" };
  }
  catch( err ) {
    console.error(err);
    return { ok: false, code: "WRITE_FAILED" };
  }
  return { ok: true, value: { dice } };
}
