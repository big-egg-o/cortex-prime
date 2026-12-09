/** The shared PC layout and the blocks a GM has put on one GMC (ADR-055). */
import { modEnabled } from "./mods.mjs";
import { DIE_SIZES } from "./types.mjs";

export const DEFAULT_PC_KIND = "cpKindPlayerChar";
export const DEFAULT_MOB_SET = "cpSetMobTrait000";
export const GMC_BLOCKS = Object.freeze(["free", "mob", "boss", "sfx"]);

/** Older worlds can already have a renamed or customized PC kind with this stable id. */
export function pcLayoutId(config) {
  return config.pcKindId === undefined ? DEFAULT_PC_KIND : config.pcKindId;
}

/** A view of the layout. Reading an Actor never assigns a kind or writes any blocks. */
export function actorLayout(type, system, config) {
  if ( type === "gmc" ) {
    const blocks = system.blocks ?? [];
    return {
      id: null, name: "", traitSetIds: blocks.filter(id => !GMC_BLOCKS.includes(id)),
      freeTraits: blocks.some(id => ["free", "mob", "boss"].includes(id))
    };
  }
  const id = type === "pc" ? pcLayoutId(config) : system.kindId;
  const kind = config.actorKinds.find(kind => kind.id === id) ?? null;
  if ( !kind || type !== "pc" ) return kind;
  const alternates = modEnabled(config, "statementsAsDistinctionAlternates");
  const stress = modEnabled(config, "stress");
  const trauma = stress && modEnabled(config, "trauma");
  const hidden = config.traitSets.filter(set => (alternates && set.role === "distinctions")
    || (!stress && set.features?.stress) || (!trauma && set.features?.trauma));
  const hiddenIds = new Set(hidden.map(set => set.id));
  return { ...kind, traitSetIds: kind.traitSetIds.filter(id => !hiddenIds.has(id)) };
}

/** A GMC converted by copying keeps the source kind's visible sets, including empty fixed sets. */
export function blocksFromCharacter(system, config) {
  const kind = actorLayout("character", system, config);
  const sets = kind ? kind.traitSetIds : Object.keys(system.traits ?? {});
  return [...sets, ...((kind?.freeTraits ?? Boolean(system.freeTraits?.length)) ? ["free"] : [])];
}

/** Hiding a block changes only membership. Its traits, SFX and shut-down flags survive. */
export function addGmcBlock(system, config, block, makeId, label) {
  if ( system.blocks.includes(block) ) return null;
  if ( !GMC_BLOCKS.includes(block) && !config.traitSets.some(set => set.id === block) ) return null;
  const changes = { blocks: [...system.blocks, block] };
  if ( block === "mob" || block === "boss" ) {
    const field = block + "TraitId";
    if ( !system.freeTraits.some(entry => entry.id === system[field]) ) {
      const id = makeId();
      changes[field] = id;
      changes.freeTraits = [...system.freeTraits, { id, name: label, dice: [] }];
    }
  }
  return changes;
}

/**
 * The fixed-set traits a new PC starts with: for every set of the PC layout that is fixed, has
 * dice and a starting rating, and that the new PC holds nothing for yet, one entry per definition
 * at that rating. A set without a starting rating gets nothing, so its traits keep counting as
 * the set's fallback die (Traits & Trait Sets rule 8, p. 47). A set the creation data already
 * holds, even empty, is left as it is, so a copied or imported PC keeps its own traits.
 * @param {object} system - the new PC's system data, as plain data
 * @param {object} config - the game configuration
 * @param {() => string} makeId - makes the id of a new entry
 * @returns {Record<string, {entries: object[]}>} the sets to add, by id; empty when none
 */
export function startingFixedTraits(system, config, makeId) {
  const layout = actorLayout("pc", system ?? {}, config);
  const held = system?.traits ?? {};
  const added = {};
  for ( const setId of layout?.traitSetIds ?? [] ) {
    if ( Object.hasOwn(held, setId) ) continue;
    const set = config.traitSets.find(s => s.id === setId);
    if ( (set?.list !== "fixed") || (set.hasDice !== true) || !DIE_SIZES.includes(set.startingRating) ) continue;
    const defs = (set.traits ?? []).filter(def => typeof def?.id === "string");
    if ( !defs.length ) continue;
    added[setId] = {
      entries: defs.map(def => ({ id: makeId(), defId: def.id, name: def.name, dice: [set.startingRating], sfx: [] }))
    };
  }
  return added;
}

/** Actor types that may still be stored but that no one can create any more. */
export const RETIRED_ACTOR_TYPES = Object.freeze(["character"]);

/** The types a create dialog offers: every registered type but the retired ones and Foundry's "base". */
export function creatableActorTypes(types) {
  return (types ?? []).filter(type => (type !== "base") && !RETIRED_ACTOR_TYPES.includes(type));
}

/**
 * What a classic character becomes when its type is retired. A character of the PC layout's
 * kind becomes a PC. Any other becomes a GMC whose blocks are the sets its kind shows, as a
 * GMC copy gets them. Traits, free traits and SFX are kept as they are. The source is not
 * changed.
 * @param {object} system - the character's system data, as plain data
 * @param {object} config - the game configuration
 * @returns {{type: "pc"|"gmc", system: object}}
 */
export function retiredCharacter(system, config) {
  const data = JSON.parse(JSON.stringify(system ?? {}));
  if ( data.kindId && (data.kindId === pcLayoutId(config)) ) return { type: "pc", system: data };
  data.blocks = blocksFromCharacter(data, config);
  return { type: "gmc", system: data };
}
