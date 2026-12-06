/**
 * The doom pool in Foundry (Doom Pool (MOD), Handbook p. 32; DRAFT · Doom Pool). The pool is a
 * world setting that only a GM writes, changed through the pure functions in rules/doom-pool.mjs.
 * Each change posts one chat line, so the table sees the pool move and the GM can undo by hand.
 * @module plot-points/doom-pool
 */

import {
  DEFAULT_DOOM_START, doomAdd, doomPoolWellFormed, doomSceneSpend, doomSpend, doomSpendForPlotPoint, doomStart, doomStepUp
} from "../rules/doom-pool.mjs";
import { queueWorldChange, settingOperation, writeCompleteBatch } from "../config/world-settings.mjs";
import { DIE_SIZES } from "../rules/types.mjs";

const SYSTEM_ID = "cortex-prime";
const DOOM_QUERY = "cortex-prime.changeDoomPool";

/** The key of the doom pool setting. */
export const DOOM_POOL_SETTING = "doomPool";

/** The keys of the session start settings (RQ-064): the starting dice, and whether leftover dice are kept. */
export const DOOM_START_SETTING = "doomStart";
export const DOOM_KEEP_SETTING = "doomKeepLeftover";

/** Registers the doom pool settings; called from the `init` hook. */
export function registerDoomPoolSetting() {
  CONFIG.queries[DOOM_QUERY] = handleDoomQuery;
  const { ArrayField, NumberField } = foundry.data.fields;
  game.settings.register(SYSTEM_ID, DOOM_POOL_SETTING, {
    name: "CORTEX.Doom.Title",
    scope: "world",
    config: false,
    type: new ArrayField(new NumberField({ required: true, nullable: false, integer: true, choices: [...DIE_SIZES] })),
    default: [],
    onChange: () => Hooks.callAll("cortexPrimePlotPointsChanged")
  });
  game.settings.register(SYSTEM_ID, DOOM_START_SETTING, {
    name: "CORTEX.Doom.StartDice",
    scope: "world",
    config: false,
    type: new ArrayField(new NumberField({ required: true, nullable: false, integer: true, choices: [...DIE_SIZES] })),
    default: [...DEFAULT_DOOM_START],
    onChange: () => Hooks.callAll("cortexPrimePlotPointsChanged")
  });
  game.settings.register(SYSTEM_ID, DOOM_KEEP_SETTING, {
    name: "CORTEX.Doom.KeepLeftover",
    scope: "world",
    config: false,
    type: new foundry.data.fields.BooleanField({ initial: false }),
    default: false,
    onChange: () => Hooks.callAll("cortexPrimePlotPointsChanged")
  });
}

/** @returns {{dice: number[], keepLeftover: boolean}} how the next session starts the pool (RQ-064) */
export function getDoomStart() {
  const dice = game.settings.get(SYSTEM_ID, DOOM_START_SETTING);
  return {
    dice: (doomPoolWellFormed(dice) && dice.length) ? [...dice].sort((a, b) => a - b) : [...DEFAULT_DOOM_START],
    keepLeftover: game.settings.get(SYSTEM_ID, DOOM_KEEP_SETTING) === true
  };
}

/**
 * The operations that start a session's doom pool (p. 32; RQ-064), for the session start's batch:
 * the new pool and its chat line.
 * @returns {import("../rules/types.mjs").EngineResult<{dice: number[], operations: object[]}>}
 */
export function doomSessionOperations() {
  const { dice: start, keepLeftover } = getDoomStart();
  const result = doomStart(getDoomPool(), start, keepLeftover);
  if ( !result.ok ) return result;
  const key = keepLeftover ? "SessionKept" : "Session";
  const text = game.i18n.format(`CORTEX.Doom.Log.${key}`, { pool: doomText(result.value) });
  return { ok: true, value: { dice: result.value, operations: [
    settingOperation(DOOM_POOL_SETTING, result.value),
    { action: "create", documentName: "ChatMessage", data: [{
      content: `<p class="cp-doom-entry">${foundry.utils.escapeHTML(text)}</p>`,
      speaker: { alias: game.i18n.localize("CORTEX.Doom.Title") }
    }] }
  ] } };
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
export async function changeDoomPool(action, input = {}) {
  const gm = game.users.activeGM;
  if ( !game.user.isGM || !gm ) return { ok: false, code: "GM_REQUIRED" };
  const request = { ...input, action };
  if ( action === "step" || action === "spend" ) request.size ??= getDoomPool()[input.index];
  if ( gm.isSelf ) return handleDoomQuery(request, { user: game.user });
  try {
    return await gm.query(DOOM_QUERY, request, { timeout: 15000 });
  } catch ( error ) {
    console.error(error);
    return { ok: false, code: "DOOM_REPLY_LOST" };
  }
}

/** The query transport supplies the sender. Recheck the active GM when the queued write begins. */
function handleDoomQuery(request, { user }) {
  if ( !user?.isGM ) return { ok: false, code: "GM_REQUIRED" };
  return queueWorldChange(() => {
    if ( !game.users.activeGM?.isSelf ) return { ok: false, code: "GM_REQUIRED" };
    return applyDoomChange(request ?? {});
  });
}

async function applyDoomChange({ action, size, effect, selected }) {
  const before = getDoomPool();
  const index = before.indexOf(size);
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
