/**
 * Stress (MOD), Handbook pp. 39–40, and Trauma (MOD), p. 41. Tracks use ordinary trait entries
 * (storage option A). A stress entry marked `takenOut` has stressed the character out of the
 * scene; a trauma entry marked `takenOut` has taken the character out of the game (ADR-061).
 */
import { actorLayout } from "./actor-layout.mjs";
import { stepDie } from "./dice.mjs";
import { modEnabled } from "./mods.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** The visible sets of one track feature on a PC, in configuration order. */
function trackSets(config, system, feature) {
  const layout = actorLayout("pc", system, config);
  return config.traitSets.filter(set => set.features?.[feature] && layout?.traitSetIds.includes(set.id));
}

/** Whether a stored entry belongs to a type the set still defines (an orphaned entry is left alone). */
function visibleEntry(set, entry) {
  return set.list !== "fixed" || set.traits.some(def => def.id === entry.defId);
}

/** The type name an entry shows, used to pair a stress type with its trauma type (ADR-061). */
function typeName(set, entry) {
  const name = set.list === "fixed" ? set.traits.find(def => def.id === entry.defId)?.name : entry.name;
  return (name ?? "").trim().toLocaleLowerCase();
}

/** A single stored die, or null for an unaffected type; undefined when the rating is not a track rating. */
function trackDie(entry) {
  const dice = entry?.dice ?? [];
  if ( !dice.length ) return null;
  if ( dice.length !== 1 || !DIE_SIZES.includes(dice[0]) ) return undefined;
  return dice[0];
}

/**
 * Stress of one type after an effect die hits it (Handbook p. 39). No stress, or a smaller die,
 * becomes the incoming die; an equal or larger die steps up once. Past d12 the character is
 * stressed out (p. 40) and the die stays at d12.
 * @param {number|null} current - the type's stress die, or null
 * @param {number} incoming - the effect die
 * @returns {import("./types.mjs").EngineResult<{die: number, pastD12: boolean}>}
 */
export function stressAfterHit(current, incoming) {
  if ( !DIE_SIZES.includes(incoming) ) return fail("INVALID_STRESS_DIE");
  if ( current === null || current === undefined ) return ok({ die: incoming, pastD12: false });
  if ( !DIE_SIZES.includes(current) ) return fail("INVALID_STRESS_RATING");
  if ( current < incoming ) return ok({ die: incoming, pastD12: false });
  const step = stepDie(current, 1);
  return ok({ die: step.size, pastD12: Boolean(step.beyond) });
}

/**
 * Trauma of one type when stress of that type steps past d12 (Handbook p. 41): d6 when there is
 * none, otherwise one step up. Past d12 the character is out of the game.
 * @param {number|null} current - the type's trauma die, or null
 * @returns {import("./types.mjs").EngineResult<{die: number, pastD12: boolean}>}
 */
export function traumaAfterStressOut(current) {
  if ( current === null || current === undefined ) return ok({ die: 6, pastD12: false });
  if ( !DIE_SIZES.includes(current) ) return fail("INVALID_STRESS_RATING");
  const step = stepDie(current, 1);
  return ok({ die: step.size, pastD12: Boolean(step.beyond) });
}

/**
 * Whether the PC is stressed out of the current scene, or out of the game.
 * @returns {{stressedOut: boolean, outOfGame: boolean}}
 */
export function harmStatus(config, system) {
  const marked = feature => trackSets(config, system, feature).some(set =>
    (system.traits[set.id]?.entries ?? []).some(entry => entry.takenOut && visibleEntry(set, entry)));
  const stress = modEnabled(config, "stress");
  return {
    stressedOut: stress && marked("stress"),
    outOfGame: stress && modEnabled(config, "trauma") && marked("trauma")
  };
}

/**
 * Partial actor update for stress taken from an effect die (Handbook pp. 39–41). The type is a
 * definition id in a fixed set or an entry id in an open set. A stressed-out PC already counts as
 * d12 for more stress, so without Trauma nothing changes; with Trauma, where that stress goes is
 * RQ-069 and is refused until decided.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @param {{setId: string, typeId: string, incoming: number}} hit
 * @param {() => string} makeId - id for a new entry
 * @returns {import("./types.mjs").EngineResult<{traits: object, outcome: object}>}
 */
export function takeStressChanges(config, system, { setId, typeId, incoming }, makeId) {
  if ( !modEnabled(config, "stress") ) return fail("STRESS_OFF");
  if ( !DIE_SIZES.includes(incoming) ) return fail("INVALID_STRESS_DIE");
  const set = trackSets(config, system, "stress").find(s => s.id === setId);
  if ( !set ) return fail("NOT_A_STRESS_TYPE");
  const fixed = set.list === "fixed";
  const def = fixed ? set.traits.find(d => d.id === typeId) : null;
  const stored = system.traits[set.id]?.entries ?? [];
  const entry = fixed ? stored.find(e => e.defId === typeId) : stored.find(e => e.id === typeId);
  if ( (fixed && !def) || (!fixed && !entry) ) return fail("NOT_A_STRESS_TYPE");

  const trauma = modEnabled(config, "trauma");
  const status = harmStatus(config, system);
  if ( status.outOfGame ) return fail("OUT_OF_GAME");
  if ( status.stressedOut ) {
    if ( trauma ) return fail("RULING_PENDING");
    return ok({ traits: {}, outcome: { unchanged: true, stressedOut: true } });
  }

  const current = trackDie(entry);
  if ( current === undefined ) return fail("INVALID_STRESS_RATING");
  const hit = stressAfterHit(current, incoming);
  if ( !hit.ok ) return hit;
  const patch = { dice: [hit.value.die], ...(hit.value.pastD12 ? { takenOut: true } : {}) };
  const entries = entry ? stored.map(e => e === entry ? { ...e, ...patch } : e)
    : [...stored, { id: makeId(), defId: def.id, name: def.name, dice: [], ...patch }];
  const traits = { [set.id]: { entries } };
  const outcome = { stress: hit.value.die, stressedOut: hit.value.pastD12, trauma: null, outOfGame: false };
  if ( !hit.value.pastD12 || !trauma ) return ok({ traits, outcome });

  // Trauma of the same type (p. 41), paired by name (ADR-061).
  const name = typeName(set, entry ?? { defId: def.id });
  for ( const target of trackSets(config, system, "trauma") ) {
    const own = system.traits[target.id]?.entries ?? [];
    const fixedTarget = target.list === "fixed";
    const tDef = fixedTarget ? target.traits.find(d => d.name.trim().toLocaleLowerCase() === name) : null;
    const tEntry = fixedTarget ? own.find(e => e.defId === tDef?.id)
      : own.find(e => typeName(target, e) === name);
    if ( fixedTarget && !tDef ) continue;
    if ( !fixedTarget && !tEntry ) continue;
    const before = trackDie(tEntry);
    if ( before === undefined ) return fail("INVALID_STRESS_RATING");
    const next = traumaAfterStressOut(before);
    if ( !next.ok ) return next;
    const tPatch = { dice: [next.value.die], ...(next.value.pastD12 ? { takenOut: true } : {}) };
    traits[target.id] = { entries: tEntry ? own.map(e => e === tEntry ? { ...e, ...tPatch } : e)
      : [...own, { id: makeId(), defId: tDef.id, name: tDef.name, dice: [], ...tPatch }] };
    return ok({ traits, outcome: { ...outcome, trauma: next.value.die, outOfGame: next.value.pastD12 } });
  }
  return fail("NO_MATCHING_TRAUMA");
}

/** Partial actor update that brings a stressed-out PC back for a new scene; ratings are kept. */
export function endStressedOutChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") ) return ok(traits);
  for ( const set of trackSets(config, system, "stress") ) {
    const stored = system.traits[set.id]?.entries ?? [];
    const entries = stored.map(entry => {
      if ( !entry.takenOut || !visibleEntry(set, entry) ) return entry;
      const rest = { ...entry };
      delete rest.takenOut;
      return rest;
    });
    if ( entries.some((entry, i) => entry !== stored[i]) ) traits[set.id] = { entries };
  }
  return ok(traits);
}

/**
 * Partial actor update for a restful scene (Handbook p. 40; RQ-062 reading A). Every visible
 * stress type steps down once; a restful scene is a new scene, so a stressed-out mark ends.
 * Trauma is untouched (p. 41). Keep entry ids and other fields even at zero stress.
 */
export function restStressChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") ) return ok(traits);
  for ( const set of trackSets(config, system, "stress") ) {
    const stored = system.traits[set.id]?.entries ?? [];
    const entries = [];
    let changed = false;
    for ( const entry of stored ) {
      if ( !visibleEntry(set, entry) || (!entry.dice.length && !entry.takenOut) ) {
        entries.push(entry);
        continue;
      }
      const rest = { ...entry };
      delete rest.takenOut;
      if ( !entry.dice.length ) {
        entries.push(rest);
        changed = true;
        continue;
      }
      if ( entry.dice.length !== 1 || !DIE_SIZES.includes(entry.dice[0]) ) return fail("INVALID_STRESS_RATING");
      const next = stepDie(entry.dice[0], -1);
      entries.push({ ...rest, dice: next.removed ? [] : [next.size] });
      changed = true;
    }
    if ( changed ) traits[set.id] = { entries };
  }
  return ok(traits);
}
