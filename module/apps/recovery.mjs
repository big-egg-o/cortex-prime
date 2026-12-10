/**
 * The GM's recovery controls (#105): Recover on a stress or trauma type, now shared by the sheet
 * and the test card, and the result of a recovery test applied to a complication in the trait
 * store. The outcome is the pure module/rules/ functions' (recoverTrackChanges,
 * complicationAfterRecovery); this module asks the GM, writes and tells.
 * @module apps/recovery
 */

import CharacterData from "../data/actor/character.mjs";
import { getGameConfig } from "../config/settings.mjs";
import { complicationAfterRecovery } from "../rules/recovery.mjs";
import { recoverTrackChanges } from "../rules/stress.mjs";
import { checkCharacterUpdate } from "../rules/traits.mjs";
import { DIE_SIZES } from "../rules/types.mjs";
import { getTraitStore, notifyTraitStoreResult, sendTraitStoreRequest } from "../assets/trait-store.mjs";

/** @returns {string} the localized refusal for a character code */
function refusalText(code) {
  const key = `CORTEX.Character.Errors.${code}`;
  return game.i18n.has(key) ? game.i18n.localize(key) : code;
}

/**
 * Asks the GM for a recovery test's result: beaten or not, the effect die (not for trauma) and
 * the hitches, filled in with what the test card knows, if anything.
 * @param {"stress"|"trauma"|"complication"} track
 * @param {{beaten?: boolean, effect?: number|null, hitches?: number|null}} [known]
 * @returns {Promise<{beaten: boolean, effect: number|null, hitches: number}|null>} null when cancelled
 */
export async function askRecoveryResult(track, known = {}) {
  const i18n = game.i18n;
  const label = key => i18n.localize(`CORTEX.Sheet.Recovery.${key}`);
  const effectOn = track !== "trauma";
  const effect = DIE_SIZES.includes(known.effect) ? known.effect : 6;
  const effects = DIE_SIZES.map(size => `<option value="${size}"${size === effect ? " selected" : ""}>d${size}</option>`);
  const effectField = effectOn ? `<div class="form-group"><label>${label("EffectDie")}</label>
      <select name="effect">${effects.join("")}</select><p class="hint">${label("EffectHint")}</p></div>` : "";
  const beaten = known.beaten !== false;
  const titles = { stress: "TitleStress", trauma: "TitleTrauma", complication: "TitleComplication" };
  const hints = { stress: "StressHint", trauma: "TraumaHint", complication: "ComplicationHint" };
  const chosen = await foundry.applications.api.DialogV2.input({
    window: { title: `CORTEX.Sheet.Recovery.${titles[track]}` },
    content: `<p class="hint">${label(hints[track])}</p>
      <div class="form-group"><label>${label("Result")}</label><select name="beaten">
        <option value="true"${beaten ? " selected" : ""}>${label("Beaten")}</option>
        <option value="false"${beaten ? "" : " selected"}>${label("Failed")}</option></select></div>
      ${effectField}
      <div class="form-group"><label>${label("Hitches")}</label>
        <input type="number" name="hitches" value="${Number.isInteger(known.hitches) ? known.hitches : 0}" min="0" step="1"></div>`,
    ok: { label: "CORTEX.Sheet.Recovery.Apply" }
  });
  if ( !chosen ) return null;
  return {
    beaten: (chosen.beaten === "true") || (chosen.beaten === true),
    effect: effectOn ? Number(chosen.effect) : null,
    hitches: Number(chosen.hitches ?? 0)
  };
}

/**
 * Records a recovery test on one stress or trauma type of a PC or GMC (Handbook pp. 40–41;
 * RQ-062 A): asks the GM for the result, writes the change after the character model's check and
 * says what happened. Only a GM who can update the actor may.
 * @param {Actor} actor
 * @param {{track: "stress"|"trauma", setId: string, typeId: string}} type
 * @param {{beaten?: boolean, effect?: number|null, hitches?: number|null}} [known] - from a test card
 * @returns {Promise<{die: number|null}|null>} the outcome, or null when nothing was written
 */
export async function recoverTrack(actor, { track, setId, typeId }, known = {}) {
  if ( !game.user.isGM || !actor?.isOwner || !["stress", "trauma"].includes(track) ) return null;
  const chosen = await askRecoveryResult(track, known);
  if ( !chosen ) return null;
  const i18n = game.i18n;
  const config = getGameConfig();
  const system = actor.system.toObject();
  const change = recoverTrackChanges(config, system, { track, setId, typeId, ...chosen }, () => foundry.utils.randomID());
  if ( !change.ok ) {
    ui.notifications.error(refusalText(change.code));
    return null;
  }
  const { traits, outcome } = change.value;
  const checked = checkCharacterUpdate(system, { traits }, config, {
    operatorOf: CharacterData.operatorOf, unlinkedToken: actor.isToken === true
  });
  if ( !checked.ok ) {
    ui.notifications.error(refusalText(checked.code));
    return null;
  }
  if ( !(await actor.update({ system: { traits } })) ) return null;
  const name = actor.name;
  if ( outcome.outOfGame ) ui.notifications.warn(i18n.format("CORTEX.Sheet.Stress.NowOutOfGame", { name }));
  else if ( outcome.stressedOut ) ui.notifications.warn(i18n.format("CORTEX.Sheet.Stress.NowStressedOut", { name }));
  else ui.notifications.info(i18n.format(outcome.die === null ? "CORTEX.Sheet.Recovery.Gone" : "CORTEX.Sheet.Recovery.Now",
    { name, die: outcome.die }));
  if ( outcome.gmOption ) ui.notifications.info(i18n.localize(`CORTEX.Sheet.Recovery.GmOption${track === "stress" ? "Stress" : "Trauma"}`));
  return { die: outcome.die };
}

/**
 * Applies a recovery test to a complication in the trait store (Recovering from Complications,
 * pp. 37–38): asks the GM for the result, then removes the complication or steps it through the
 * store's own requests, so the store checks and records it as usual.
 * @param {string} traitId - the complication's id in the store
 * @param {{beaten?: boolean, effect?: number|null, hitches?: number|null}} [known] - from a test card
 * @returns {Promise<{removed: boolean, steps: number}|null>} null when nothing was changed
 */
export async function recoverComplication(traitId, known = {}) {
  if ( !game.user.isGM ) return null;
  const trait = getTraitStore().traits.find(t => (t.id === traitId) && (t.kind === "complication"));
  if ( !trait ) {
    notifyTraitStoreResult({ ok: false, code: "TRAIT_NOT_FOUND" });
    return null;
  }
  const chosen = await askRecoveryResult("complication", known);
  if ( !chosen ) return null;
  const next = complicationAfterRecovery(trait.dice[0], chosen);
  if ( !next.ok ) {
    ui.notifications.error(refusalText(next.code));
    return null;
  }
  const { remove, steps, gmOption } = next.value;
  const i18n = game.i18n;
  if ( remove || steps ) {
    const sent = await sendTraitStoreRequest(remove ? "remove" : "step", remove ? { traitId } : { traitId, steps });
    notifyTraitStoreResult(sent);
    if ( !sent.ok ) return null;
  }
  const now = getTraitStore().traits.find(t => t.id === traitId);
  if ( !now ) ui.notifications.info(i18n.format("CORTEX.Sheet.Recovery.ComplicationGone", { name: trait.name }));
  else ui.notifications.info(i18n.format("CORTEX.Sheet.Recovery.Now", { name: trait.name, die: now.dice[0] }));
  if ( gmOption ) ui.notifications.info(i18n.localize("CORTEX.Sheet.Recovery.GmOptionStress"));
  return { removed: !now, steps };
}
