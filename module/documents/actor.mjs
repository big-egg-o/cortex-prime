/**
 * The system's Actor document class and the retirement of the classic "character" type. A retired
 * type stays registered so that stored actors of it still load, but the create dialog no longer
 * offers it, and on world load the active GM turns every stored one into a PC or a GMC in place,
 * keeping its id, so tokens, journal links and ownership still point at it. The conversion itself
 * is the pure retiredCharacter (module/rules/actor-layout.mjs).
 * @module documents/actor
 */

import { getGameConfig } from "../config/settings.mjs";
import { creatableActorTypes, RETIRED_ACTOR_TYPES, retiredCharacter } from "../rules/actor-layout.mjs";

/** Actors of the system. Only the create dialog differs from Foundry's own. */
export default class CortexActor extends foundry.documents.Actor {
  /**
   * Offers only the types that may still be created, unless the caller names its own.
   * @override
   */
  static async createDialog(data = {}, createOptions = {}, options = {}) {
    const types = options.types ?? creatableActorTypes(this.TYPES);
    return super.createDialog(data, createOptions, { ...options, types });
  }
}

/**
 * Turns one stored classic character into a PC or a GMC in place.
 * @param {Actor} actor - a world or compendium actor of the "character" type
 * @param {object} config - the game configuration
 * @returns {Promise<Actor>} the updated actor
 */
export async function retireCharacter(actor, config) {
  const { type, system } = retiredCharacter(actor.system.toObject(), config);
  // Foundry 14 changes a type only together with a forced replacement of the whole system data.
  const { ForcedReplacement } = foundry.data.operators;
  await actor.update({ type, system: ForcedReplacement.create(system) });
  return actor;
}

/**
 * Converts every stored classic character: the world's actors and those in the world's unlocked
 * compendiums. Runs only for the active GM, so it runs once per load. A failure is logged and the
 * rest still converted.
 * @param {object} [options]
 * @param {(actor: Actor) => boolean} [options.filter] - limit which characters are converted
 * @param {boolean} [options.packs=true] - also convert characters in the world's unlocked compendiums
 * @returns {Promise<{converted: number, failed: number}>}
 */
export async function retireClassicCharacters({ filter = () => true, packs = true } = {}) {
  const result = { converted: 0, failed: 0 };
  if ( !game.users.activeGM?.isSelf ) return result;
  const config = getGameConfig();
  const retired = actor => RETIRED_ACTOR_TYPES.includes(actor.type) && filter(actor);
  const convert = async actor => {
    try {
      await retireCharacter(actor, config);
      result.converted++;
    } catch ( err ) {
      result.failed++;
      console.error(`cortex-prime | Could not convert ${actor.uuid}`, err);
    }
  };
  for ( const actor of game.actors.filter(retired) ) await convert(actor);
  if ( packs ) {
    for ( const pack of game.packs ) {
      if ( (pack.documentName !== "Actor") || pack.locked || (pack.metadata.packageType !== "world") ) continue;
      const index = await pack.getIndex({ fields: ["type"] });
      for ( const entry of index ) {
        if ( !RETIRED_ACTOR_TYPES.includes(entry.type) ) continue;
        const actor = await pack.getDocument(entry._id);
        if ( actor && retired(actor) ) await convert(actor);
      }
    }
  }
  if ( result.converted ) {
    ui.notifications.info(game.i18n.format("CORTEX.Retire.Converted", { count: result.converted }));
  }
  if ( result.failed ) {
    ui.notifications.error(game.i18n.format("CORTEX.Retire.Failed", { count: result.failed }));
  }
  return result;
}
