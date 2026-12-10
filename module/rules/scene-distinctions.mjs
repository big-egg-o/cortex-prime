/**
 * Scene distinctions (Locations as GMCs and Creating Scene Distinctions, Prime Core, p. 116): a
 * location's distinctions work like a character's, Hinder included, and any character in the scene
 * may use them. A location is a GMC with a block whose set has the `sceneDistinctions` feature
 * (RQ-031 keeps them in their own set). Which locations are in the scene is the caller's: the pool
 * builder takes the GMCs with a token in the viewed scene, hidden or not (#101).
 *
 * Only the scene distinctions are read; nothing else of the location's sheet is offered.
 * @module rules/scene-distinctions
 */
import { actorLayout } from "./actor-layout.mjs";
import { effectiveRating } from "./trait-pool.mjs";

/** @returns {boolean} whether value is a plain object, not an array, class instance or null */
function isPlainObject(value) {
  if ( (value === null) || (typeof value !== "object") ) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype) || (proto === null);
}

/**
 * The scene distinctions sets a GMC shows: the sets of its blocks that have the
 * `sceneDistinctions` feature, in configuration order. Empty for anything but a GMC's data.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the actor's system data
 * @returns {object[]} the sets' definitions
 */
export function sceneDistinctionSets(config, system) {
  if ( !Array.isArray(system?.blocks) || !Array.isArray(config?.traitSets) ) return [];
  const shown = actorLayout("gmc", system, config)?.traitSetIds ?? [];
  return config.traitSets.filter(set => isPlainObject(set) && (set.features?.sceneDistinctions === true) && shown.includes(set.id));
}

/**
 * Whether one trait of a GMC is a scene distinction any character in the scene may add: an entry
 * of one of its scene distinctions sets (sceneDistinctionSets), by entry id in an open set or by
 * definition id in a fixed one.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the GMC's system data
 * @param {string|null} setId
 * @param {string} traitId - an open set's entry id or a fixed set's definition id
 * @returns {boolean}
 */
export function isSceneDistinction(config, system, setId, traitId) {
  const set = sceneDistinctionSets(config, system).find(s => s.id === setId);
  if ( !set || (typeof traitId !== "string") ) return false;
  const entries = system.traits?.[set.id]?.entries ?? [];
  return (set.list === "fixed")
    ? (set.traits ?? []).some(def => def.id === traitId)
    : entries.some(entry => isPlainObject(entry) && (entry.id === traitId));
}

/**
 * The scene distinctions of the locations in a scene, for the pool builder: each rated entry of a
 * location's scene distinctions sets, with its dice and whether it may be added with Hinder. A
 * trait without dice gives no die and isn't listed. Shut-down flags are left to the pool's
 * warnings, as for a trait added from a sheet.
 * @param {import("./types.mjs").GameConfig} config
 * @param {{actorKey: string, name: string, system: object}[]} locations - the GMCs in the scene,
 *   each once
 * @returns {{actorKey: string, location: string, setId: string, traitId: string, name: string,
 *   dice: number[], canHinder: boolean}[]} in location order, then set and entry order
 */
export function sceneDistinctionChoices(config, locations) {
  if ( !Array.isArray(locations) ) return [];
  const choices = [];
  for ( const { actorKey, name, system } of locations ) {
    if ( typeof actorKey !== "string" ) continue;
    for ( const set of sceneDistinctionSets(config, system) ) {
      const entries = (system.traits?.[set.id]?.entries ?? []).filter(isPlainObject);
      const rows = (set.list === "fixed")
        ? (set.traits ?? []).map(def => ({ def, entry: entries.find(e => e.defId === def.id) ?? null }))
        : entries.map(entry => ({ def: null, entry }));
      for ( const { def, entry } of rows ) {
        const rating = effectiveRating(set, def, entry);
        const traitId = def?.id ?? entry?.id;
        if ( !rating.ok || (typeof traitId !== "string") ) continue;
        choices.push({
          actorKey, location: name ?? "", setId: set.id, traitId,
          name: (def?.name ?? entry?.name ?? "").trim(), dice: [...rating.value.dice],
          canHinder: set.features?.hinder === true
        });
      }
    }
  }
  return choices;
}
