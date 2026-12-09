/** The shared PC layout and the blocks a GM has put on one GMC (ADR-055). */
import { modEnabled } from "./mods.mjs";
import { DIE_SIZES } from "./types.mjs";

export const DEFAULT_PC_KIND = "cpKindPlayerChar";
export const DEFAULT_MOB_SET = "cpSetMobTrait000";
export const GMC_BLOCKS = Object.freeze(["free", "mob", "boss", "extra", "sfx"]);

/** The GMC blocks that hold one special free trait, named by `<block>TraitId` (pp. 116–118). */
export const GMC_TRAIT_BLOCKS = Object.freeze(["mob", "boss", "extra"]);

/**
 * The Mob kind that earlier default configurations had: the mob trait set and free traits. New
 * worlds no longer get it, since a GMC's mob block does the same job; worlds that stored it keep
 * it, and a classic character of this kind still converts with these blocks if the world's
 * configuration no longer has the kind.
 */
export const LEGACY_MOB_KIND = Object.freeze({
  id: "cpKindMob0000000", name: "Mob", traitSetIds: Object.freeze([DEFAULT_MOB_SET]), freeTraits: true
});

/** Older worlds can already have a renamed or customized PC kind with this stable id. */
export function pcLayoutId(config) {
  return config.pcKindId === undefined ? DEFAULT_PC_KIND : config.pcKindId;
}

/** A view of the layout. Reading an Actor never assigns a kind or writes any blocks. */
export function actorLayout(type, system, config) {
  if ( type === "gmc" ) {
    const blocks = system.blocks ?? [];
    // A Stress or Trauma block shows only while its mod is on, as on the PC layout (RQ-075).
    const hidden = new Set(hiddenHarmSets(config).map(set => set.id));
    return {
      id: null, name: "", traitSetIds: blocks.filter(id => !GMC_BLOCKS.includes(id) && !hidden.has(id)),
      freeTraits: blocks.some(id => ["free", ...GMC_TRAIT_BLOCKS].includes(id))
    };
  }
  const id = type === "pc" ? pcLayoutId(config) : system.kindId;
  const kind = config.actorKinds.find(kind => kind.id === id) ?? null;
  if ( !kind || type !== "pc" ) return kind;
  const alternates = modEnabled(config, "statementsAsDistinctionAlternates");
  const hidden = [...config.traitSets.filter(set => alternates && set.role === "distinctions"), ...hiddenHarmSets(config)];
  const hiddenIds = new Set(hidden.map(set => set.id));
  return { ...kind, traitSetIds: kind.traitSetIds.filter(id => !hiddenIds.has(id)) };
}

/** The Stress sets while Stress is off, and the Trauma sets while Stress or Trauma is off. */
function hiddenHarmSets(config) {
  const stress = modEnabled(config, "stress");
  const trauma = stress && modEnabled(config, "trauma");
  return (config.traitSets ?? []).filter(set => (!stress && set.features?.stress) || (!trauma && set.features?.trauma));
}

/** A GMC converted by copying keeps the source kind's visible sets, including empty fixed sets. */
export function blocksFromCharacter(system, config) {
  const kind = actorLayout("character", system, config)
    ?? ((system.kindId === LEGACY_MOB_KIND.id) ? LEGACY_MOB_KIND : null);
  const sets = kind ? kind.traitSetIds : Object.keys(system.traits ?? {});
  return [...sets, ...((kind?.freeTraits ?? Boolean(system.freeTraits?.length)) ? ["free"] : [])];
}

/** Hiding a block changes only membership. Its traits, SFX and shut-down flags survive. */
export function addGmcBlock(system, config, block, makeId, label) {
  if ( system.blocks.includes(block) ) return null;
  if ( !GMC_BLOCKS.includes(block) && !config.traitSets.some(set => set.id === block) ) return null;
  const changes = { blocks: [...system.blocks, block] };
  if ( GMC_TRAIT_BLOCKS.includes(block) ) {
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
 * the set's fallback die (Traits & Trait Sets rule 8, p. 47). Only a PC created without any
 * traits is filled: a copied, converted or imported PC keeps exactly the traits it brings.
 * @param {object} system - the new PC's system data, as plain data
 * @param {object} config - the game configuration
 * @param {() => string} makeId - makes the id of a new entry
 * @returns {Record<string, {entries: object[]}>} the sets to add, by id; empty when none
 */
export function startingFixedTraits(system, config, makeId) {
  const layout = actorLayout("pc", system ?? {}, config);
  const held = system?.traits ?? {};
  if ( Object.keys(held).length ) return {};
  const added = {};
  for ( const setId of layout?.traitSetIds ?? [] ) {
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
