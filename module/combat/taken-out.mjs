/**
 * Marks a character taken out in the combat tracker and on its token (issue #102). When a
 * character's data or the trait store moves it into or out of being taken out (isTakenOut in
 * module/rules/taken-out.mjs), the active GM sets the defeated flag of its combatants in every
 * combat and Foundry's defeated status on the actor, which shows on its tokens. Coming back
 * (back for a new scene, a restful scene, Reinstate, recovery, a complication stepped down or
 * removed) clears both. Only a change across the line acts, so the GM's own toggles in the
 * tracker stay until the character's state changes again.
 * @module combat/taken-out
 */

import { actorFromKey, getTraitStore } from "../assets/trait-store.mjs";
import { getGameConfig } from "../config/settings.mjs";
import { complicationTakenOutKeys, defeatedChange, isTakenOut } from "../rules/taken-out.mjs";

/** The update option that carries each actor's state before the update, by actor uuid. */
const BEFORE_OPTION = "cortexPrimeTakenOut";

/** The actor keys with a complication past d12, as last seen in the trait store. */
let complicationKeys = new Set();

/** @returns {boolean} whether the actor counts as taken out, given the complication keys */
function actorTakenOut(actor, keys = complicationKeys) {
  if ( !["pc", "gmc"].includes(actor?.type) ) return false;
  return isTakenOut(getGameConfig(), actor.system.toObject(), { complicationPastD12: keys.has(actor.uuid) });
}

/** @returns {boolean} whether this client is the one that writes the marks */
function writesMarks() {
  return game.users.activeGM?.isSelf === true;
}

/**
 * Sets or clears the defeated mark of an actor's combatants in every combat, and Foundry's
 * defeated status on the actor (shown on its tokens), as the tracker's own toggle does.
 * @param {Actor} actor
 * @param {boolean} defeated
 * @returns {Promise<void>}
 */
export async function setTakenOutMark(actor, defeated) {
  for ( const combat of game.combats ) {
    const updates = combat.combatants.filter(c => (c.actor?.uuid === actor.uuid) && (c.defeated !== defeated))
      .map(c => ({ _id: c.id, defeated }));
    if ( updates.length ) await combat.updateEmbeddedDocuments("Combatant", updates);
  }
  await actor.toggleStatusEffect(CONFIG.specialStatusEffects.DEFEATED, { active: defeated, overlay: true });
}

/** Applies a mark change, logging a failure instead of throwing from a hook. */
function applyChange(actor, change) {
  if ( change === null ) return;
  setTakenOutMark(actor, change).catch(err => console.error(`cortex-prime | Could not mark ${actor.uuid}`, err));
}

/** Before an actor update, on the client that makes it: records whether the actor is taken out now. */
function onPreUpdateActor(actor, _changes, options) {
  options[BEFORE_OPTION] ??= {};
  options[BEFORE_OPTION][actor.uuid] = actorTakenOut(actor);
}

/** After an actor update, on the active GM: marks or clears the actor when it crossed the line. */
function onUpdateActor(actor, _changed, options) {
  if ( !writesMarks() ) return;
  const before = options?.[BEFORE_OPTION]?.[actor.uuid];
  if ( typeof before !== "boolean" ) return;
  applyChange(actor, defeatedChange(before, actorTakenOut(actor)));
}

/** After the trait store changed, on the active GM: marks or clears the holders whose complications crossed d12. */
function onTraitsChanged() {
  const before = complicationKeys;
  const after = complicationTakenOutKeys(getTraitStore());
  complicationKeys = after;
  if ( !writesMarks() ) return;
  for ( const key of new Set([...before, ...after]) ) {
    if ( before.has(key) === after.has(key) ) continue;
    const actor = actorFromKey(key);
    if ( actor ) applyChange(actor, defeatedChange(actorTakenOut(actor, before), actorTakenOut(actor, after)));
  }
}

/** Registers the hooks. Call during init. */
export function registerTakenOutMarks() {
  Hooks.once("ready", () => {
    complicationKeys = complicationTakenOutKeys(getTraitStore());
  });
  Hooks.on("preUpdateActor", onPreUpdateActor);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("cortexPrimeTraitsChanged", onTraitsChanged);
}
