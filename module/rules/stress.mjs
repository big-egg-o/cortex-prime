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

/** Whether any visible trauma type on the PC has a die (p. 41: the PC "has taken trauma"). */
function hasTrauma(config, system) {
  return trackSets(config, system, "trauma").some(set =>
    (system.traits[set.id]?.entries ?? []).some(entry => entry.dice?.length && visibleEntry(set, entry)));
}

/**
 * The trauma type paired with a stress type name (ADR-061): the first visible Trauma set with that
 * name. In a fixed set the type may have no stored entry yet.
 * @returns {{set: object, stored: object[], def: object|null, entry: object|undefined}|null}
 */
function traumaOfType(config, system, name) {
  for ( const set of trackSets(config, system, "trauma") ) {
    const own = system.traits[set.id]?.entries ?? [];
    if ( set.list === "fixed" ) {
      const def = set.traits.find(d => d.name.trim().toLocaleLowerCase() === name);
      if ( def ) return { set, stored: own, def, entry: own.find(e => e.defId === def.id) };
    } else {
      const entry = own.find(e => typeName(set, e) === name);
      if ( entry ) return { set, stored: own, def: null, entry };
    }
  }
  return null;
}

/** The track's entries with the found type set to a new die, marked taken out past d12. */
function patchTrack({ stored, def, entry }, { die, pastD12 }, makeId) {
  const patch = { dice: [die], ...(pastD12 ? { takenOut: true } : {}) };
  return entry ? stored.map(e => e === entry ? { ...e, ...patch } : e)
    : [...stored, { id: makeId(), defId: def.id, name: def.name, dice: [], ...patch }];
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
 * d12 for more stress (p. 40), so without trauma nothing changes. Once the PC has trauma, more stress
 * goes to the trauma of the same type and follows the stress rule there (p. 41; RQ-069 size A, type A).
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @param {{setId: string, typeId: string, incoming: number}} hit
 * @param {() => string} makeId - id for a new entry
 * @returns {import("./types.mjs").EngineResult<{traits: object, outcome: object}>}
 */
export function takeStressChanges(config, system, { setId, typeId, incoming }, makeId) {
  if ( !modEnabled(config, "stress") ) return fail("STRESS_OFF");
  if ( !DIE_SIZES.includes(incoming) ) return fail("INVALID_STRESS_DIE");
  const type = stressType(config, system, setId, typeId);
  if ( !type.ok ) return type;
  const { set, def, entry, stored } = type.value;

  const trauma = modEnabled(config, "trauma");
  const status = harmStatus(config, system);
  if ( status.outOfGame ) return fail("OUT_OF_GAME");
  if ( status.stressedOut ) {
    if ( !trauma || !hasTrauma(config, system) ) return ok({ traits: {}, outcome: { unchanged: true, stressedOut: true } });
    const found = traumaOfType(config, system, typeName(set, entry ?? { defId: def.id }));
    if ( !found ) return fail("NO_MATCHING_TRAUMA");
    const before = trackDie(found.entry);
    if ( before === undefined ) return fail("INVALID_STRESS_RATING");
    const next = stressAfterHit(before, incoming);
    if ( !next.ok ) return next;
    return ok({
      traits: { [found.set.id]: { entries: patchTrack(found, next.value, makeId) } },
      outcome: { stress: null, stressedOut: true, toTrauma: true, trauma: next.value.die, outOfGame: next.value.pastD12 }
    });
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

  return withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId);
}

/**
 * Add the trauma a stress-out brings (p. 41) to a stress update: d6 of the same type, or one step
 * up, paired by name (ADR-061). Without the Trauma mod the update is returned as it is.
 */
function withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId) {
  if ( !outcome.stressedOut || !modEnabled(config, "trauma") ) return ok({ traits, outcome });
  const found = traumaOfType(config, system, typeName(set, entry ?? { defId: def.id }));
  if ( !found ) return fail("NO_MATCHING_TRAUMA");
  const before = trackDie(found.entry);
  if ( before === undefined ) return fail("INVALID_STRESS_RATING");
  const next = traumaAfterStressOut(before);
  if ( !next.ok ) return next;
  traits[found.set.id] = { entries: patchTrack(found, next.value, makeId) };
  return ok({ traits, outcome: { ...outcome, trauma: next.value.die, outOfGame: next.value.pastD12 } });
}

/**
 * Partial actor update after a roll with pushed stress (Pushing Stress, MOD, Handbook p. 40). The
 * pushed type steps up once, plus once for each hitch the GM activated against it (RQ-071 reading
 * A). Past d12 the PC is stressed out with trauma, as for any stress (pp. 40–41).
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @param {{setId: string, typeId: string, hitches?: number}} push - the pushed type and activated hitches
 * @param {() => string} makeId - id for a new trauma entry
 * @returns {import("./types.mjs").EngineResult<{traits: object, outcome: object}>}
 */
export function pushStressChanges(config, system, { setId, typeId, hitches = 0 }, makeId) {
  if ( !Number.isInteger(hitches) || hitches < 0 ) return fail("INVALID_PUSH_HITCHES");
  const check = pushableStress(config, system, { setId, typeId });
  if ( !check.ok ) return check;
  const { set, def, entry, stored, die } = check.value;
  const step = stepDie(die, 1 + hitches);
  const pastD12 = step.beyond > 0;
  const patch = { dice: [step.size], ...(pastD12 ? { takenOut: true } : {}) };
  const traits = { [set.id]: { entries: stored.map(e => e === entry ? { ...e, ...patch } : e) } };
  const outcome = { stress: step.size, stressedOut: pastD12, trauma: null, outOfGame: false };
  return withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId);
}

/**
 * Whether a PC can push one stress type into its own pool (Handbook p. 40): Stress is on, the type
 * has a die, and the PC is still in the scene. The PP cost is paid by the roll, not here.
 * @returns {import("./types.mjs").EngineResult<{set: object, def: object|null, entry: object, stored: object[], die: number}>}
 */
export function pushableStress(config, system, { setId, typeId }) {
  if ( !modEnabled(config, "stress") ) return fail("STRESS_OFF");
  const type = stressType(config, system, setId, typeId);
  if ( !type.ok ) return type;
  const status = harmStatus(config, system);
  if ( status.outOfGame ) return fail("OUT_OF_GAME");
  if ( status.stressedOut ) return fail("STRESSED_OUT");
  const die = trackDie(type.value.entry);
  if ( die === undefined ) return fail("INVALID_STRESS_RATING");
  if ( die === null ) return fail("NO_STRESS_TO_PUSH");
  return ok({ ...type.value, die });
}

/**
 * The stress types a PC can take stress in, in configuration order, for a GM's choice: each with
 * its set, its type id (a fixed set's definition id or an open set's entry id), its name and its
 * current die (null when unaffected). Empty when Stress is off.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @returns {{setId: string, typeId: string, name: string, die: number|null}[]}
 */
export function stressTypes(config, system) {
  return trackTypes(config, system, "stress");
}

/**
 * The trauma types of a PC, shaped like stressTypes, each with its set's name. Empty unless Stress
 * and Trauma are both on.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @returns {{setId: string, setName: string, typeId: string, name: string, die: number|null}[]}
 */
export function traumaTypes(config, system) {
  return modEnabled(config, "trauma") ? trackTypes(config, system, "trauma") : [];
}

/** The types of one track feature, in configuration order (stressTypes, traumaTypes). */
function trackTypes(config, system, feature) {
  if ( !modEnabled(config, "stress") ) return [];
  const out = [];
  for ( const set of trackSets(config, system, feature) ) {
    const stored = system.traits?.[set.id]?.entries ?? [];
    const extra = feature === "trauma" ? { setName: set.name } : {};
    const types = set.list === "fixed"
      ? set.traits.map(def => ({ typeId: def.id, name: def.name, die: trackDie(stored.find(e => e.defId === def.id)) ?? null }))
      : stored.map(entry => ({ typeId: entry.id, name: entry.name ?? "", die: trackDie(entry) ?? null }));
    for ( const type of types ) out.push({ setId: set.id, ...extra, ...type });
  }
  return out;
}

/** The source kind of a pushed stress die in a pool and on its roll card. */
export const PUSHED_STRESS_KIND = "pushedStress";

/**
 * The die a player pushes into their own pool (Pushing Stress, MOD, Handbook p. 40): the type's
 * current stress die, whose source names the PC and the type. The PP is a line of the roll
 * (PUSH_STRESS), and the step-up comes when the GM finishes the roll's hitches (pushStressChanges).
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @param {{setId: string, typeId: string}} type
 * @param {string} actorKey - the PC's actor key, as a complication's holder is named (ADR-057)
 * @returns {import("./types.mjs").EngineResult<{size: number, source: import("./types.mjs").DieSource}>}
 *   refuses PUSHING_STRESS_OFF, then pushableStress's codes
 */
export function pushedStressPoolDie(config, system, { setId, typeId }, actorKey) {
  if ( !modEnabled(config, "pushingStress") ) return fail("PUSHING_STRESS_OFF");
  const check = pushableStress(config, system, { setId, typeId });
  if ( !check.ok ) return check;
  const { set, def, entry, die } = check.value;
  const label = ((set.list === "fixed" ? def?.name : entry.name) ?? "").trim();
  return ok({ size: die, source: { kind: PUSHED_STRESS_KIND, actorId: actorKey, traitId: typeId, label: label || set.name } });
}

/**
 * The stress set of the PC that holds a type, for a roll card that names only the type.
 * @returns {string|null} the set's id
 */
export function stressSetOfType(config, system, typeId) {
  for ( const set of trackSets(config, system, "stress") ) {
    if ( stressType(config, system, set.id, typeId).ok ) return set.id;
  }
  return null;
}

/** A stress type on the PC: a definition id in a fixed set, or an entry id in an open set. */
function stressType(config, system, setId, typeId) {
  const set = trackSets(config, system, "stress").find(s => s.id === setId);
  if ( !set ) return fail("NOT_A_STRESS_TYPE");
  const fixed = set.list === "fixed";
  const def = fixed ? set.traits.find(d => d.id === typeId) : null;
  const stored = system.traits[set.id]?.entries ?? [];
  const entry = fixed ? stored.find(e => e.defId === typeId) : stored.find(e => e.id === typeId);
  if ( (fixed && !def) || (!fixed && !entry) ) return fail("NOT_A_STRESS_TYPE");
  return ok({ set, def, entry, stored });
}

/**
 * Partial actor update that takes a PC back out of "out of the game" (Trauma, p. 41). The rule makes
 * that state permanent, so this is a table correction for a mistaken click, not a game effect: only
 * the out-of-the-game mark on trauma is cleared. Every rating is kept, so the PC is left stressed
 * out (the GM can step the trauma down in edit mode, or use "Back for a new scene" for the scene).
 * Nothing changes unless Stress and Trauma are both on and a trauma type is marked.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the actor's system data
 * @returns {import("./types.mjs").EngineResult<object>} traits patch keyed by trait set id
 */
export function reinstateChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") || !modEnabled(config, "trauma") ) return ok(traits);
  for ( const set of trackSets(config, system, "trauma") ) {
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

/** The stay-in route that Stress puts in place of paying a PP (Stress, MOD, Handbook p. 39). */
export const STRESS_STAY_IN_ROUTE = "stress";

/**
 * Stress replaces staying in for a PP (Stress, MOD, Handbook p. 39; RQ-070): a PC who has a stress
 * type isn't taken out by a lost contest or a failed high-stakes test, but takes stress instead, and
 * no PP moves. The GM then gives the take-out's dice as stress of a type on the card's consequence
 * dialog. A side the bank holds for (a GMC) keeps the PP routes, as do PCs while Stress is off or
 * while they have no stress type.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object|null} system - the side's PC system data, or null when the side isn't a PC
 * @param {{routes: {route: string, changes: object[]}[]}} stayIn - what staying in would buy and cost
 * @returns {{routes: {route: string, changes: object[]}[], stress: boolean}} the stay-in with its
 *   routes, and whether stress replaced them
 */
export function stressStayIn(config, system, stayIn) {
  if ( !system || !stressTypes(config, system).length ) return { ...stayIn, stress: false };
  return { ...stayIn, routes: [{ route: STRESS_STAY_IN_ROUTE, changes: [] }], stress: true };
}

/** The source kind of a PC's stress die put into a pool against them (RQ-059). */
export const STRESS_KIND = "stress";

/**
 * The stress dice a roller may add to their pool (Stress, MOD, Handbook p. 39; RQ-059 A, RQ-060 B).
 * Stress works like a complication against its holder: another PC's stress of d6 or more goes into
 * the opposing pool when it bears on the action, and the roller's own d4 stress goes into their own
 * pool for 1 PP. The roller's own d4 trauma is offered the same way (RQ-061 A). The roller's larger stress isn't offered (that is Pushing Stress), nor is another
 * PC's d4 stress, which only ever goes into its holder's pool. GMCs hold no stress.
 * @param {import("./types.mjs").GameConfig} config
 * @param {{actorKey: string, name: string, system: object}[]} holders - the PCs, each once
 * @param {string|null} rollerKey
 * @returns {{group: "own"|"stress", traitId: string, name: string, kind: "stress", size: number,
 *   source: {kind: "stress", actorId: string, traitId: string, label: string}, warnings: string[],
 *   d4Gain: boolean}[]} in holder order, the roller's own first
 */
export function stressPoolChoices(config, holders, rollerKey) {
  if ( !Array.isArray(holders) ) return [];
  const own = [];
  const others = [];
  for ( const { actorKey, name, system } of holders ) {
    if ( (typeof actorKey !== "string") || !system ) continue;
    const mine = (rollerKey !== null) && (actorKey === rollerKey);
    // d4 trauma works like d4 stress (RQ-061 A): only ever in its holder's own pool.
    const own4Trauma = mine ? traumaTypes(config, system).filter(type => type.die === 4) : [];
    for ( const type of [...stressTypes(config, system), ...own4Trauma] ) {
      if ( !type.die || (mine !== (type.die === 4)) ) continue;
      const label = type.setName ? `${name}: ${type.setName}: ${type.name}` : `${name}: ${type.name}`;
      (mine ? own : others).push({
        group: mine ? "own" : "stress", traitId: `${actorKey}#${type.typeId}`, name: label, kind: STRESS_KIND, size: type.die,
        source: { kind: STRESS_KIND, actorId: actorKey, traitId: type.typeId, label }, warnings: [], d4Gain: mine
      });
    }
  }
  return [...own, ...others];
}

/** The track a recovery test is about: a stress type or a trauma type (Handbook pp. 40–41). */
export const RECOVERY_TRACKS = Object.freeze(["stress", "trauma"]);

/**
 * A track die after a recovery test (Recovering Stress, MOD, p. 40, which uses the complication
 * procedure of pp. 37–38; Trauma, MOD, p. 41). The roll is against d8 d8 plus the track's die.
 * - Stress beaten with a larger effect die is gone; beaten otherwise, it steps down once.
 * - Trauma beaten steps down once, whatever the effect die (RQ-062 A).
 * - Not beaten: no change, but each hitch steps the die up once; past d12 is reported.
 * - Beaten with a hitch: the GM may pay a PP for a new harm (`gmOption`), which this doesn't apply.
 * A die stepped down from d4 is gone.
 * @param {"stress"|"trauma"} track
 * @param {number} current - the track's die
 * @param {{beaten: boolean, effect?: number|null, hitches?: number}} test - the recovery test's result
 * @returns {import("./types.mjs").EngineResult<{die: number|null, pastD12: boolean, gmOption: boolean}>}
 */
export function trackAfterRecovery(track, current, { beaten, effect = null, hitches = 0 }) {
  if ( !RECOVERY_TRACKS.includes(track) || (typeof beaten !== "boolean") ) return fail("INVALID_INPUT");
  if ( !DIE_SIZES.includes(current) ) return fail("INVALID_STRESS_RATING");
  if ( !Number.isInteger(hitches) || hitches < 0 ) return fail("INVALID_RECOVERY_HITCHES");
  if ( !beaten ) {
    if ( !hitches ) return ok({ die: current, pastD12: false, gmOption: false });
    const up = stepDie(current, hitches);
    return ok({ die: up.size, pastD12: up.beyond > 0, gmOption: false });
  }
  if ( track === "stress" ) {
    if ( !DIE_SIZES.includes(effect) ) return fail("INVALID_EFFECT_DIE");
    if ( effect > current ) return ok({ die: null, pastD12: false, gmOption: hitches > 0 });
  }
  const down = stepDie(current, -1);
  return ok({ die: down.removed ? null : down.size, pastD12: false, gmOption: hitches > 0 });
}

/**
 * Partial actor update for a recovery test on one stress or trauma type (pp. 40–41; RQ-062 A). A
 * stressed-out PC is out of the scene and a PC out of the game is gone, so both are refused
 * (STRESSED_OUT_RECOVERY, OUT_OF_GAME). Stress
 * failed past d12 stresses the PC out with trauma, as any stress does; trauma failed past d12 takes
 * the PC out of the game. A recovered type keeps its entry with no dice.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's system data
 * @param {{track: "stress"|"trauma", setId: string, typeId: string, beaten: boolean,
 *   effect?: number|null, hitches?: number}} test
 * @param {() => string} makeId - id for a new trauma entry
 * @returns {import("./types.mjs").EngineResult<{traits: object, outcome: {track: string, die: number|null,
 *   stressedOut: boolean, trauma: number|null, outOfGame: boolean, gmOption: boolean}}>}
 */
export function recoverTrackChanges(config, system, { track, setId, typeId, beaten, effect = null, hitches = 0 }, makeId) {
  if ( !modEnabled(config, "stress") ) return fail("STRESS_OFF");
  if ( (track === "trauma") && !modEnabled(config, "trauma") ) return fail("TRAUMA_OFF");
  if ( !RECOVERY_TRACKS.includes(track) ) return fail("INVALID_INPUT");
  const set = trackSets(config, system, track).find(s => s.id === setId);
  if ( !set ) return fail("NOT_A_TRACK_TYPE");
  const fixed = set.list === "fixed";
  const def = fixed ? set.traits.find(d => d.id === typeId) : null;
  const stored = system.traits?.[set.id]?.entries ?? [];
  const entry = fixed ? stored.find(e => e.defId === typeId) : stored.find(e => e.id === typeId);
  if ( (fixed && !def) || (!fixed && !entry) ) return fail("NOT_A_TRACK_TYPE");
  if ( !entry ) return fail("NO_HARM_TO_RECOVER");
  const status = harmStatus(config, system);
  if ( status.outOfGame ) return fail("OUT_OF_GAME");
  if ( status.stressedOut ) return fail("STRESSED_OUT_RECOVERY");
  const current = trackDie(entry);
  if ( current === undefined ) return fail("INVALID_STRESS_RATING");
  if ( current === null ) return fail("NO_HARM_TO_RECOVER");
  const next = trackAfterRecovery(track, current, { beaten, effect, hitches });
  if ( !next.ok ) return next;
  const { die, pastD12, gmOption } = next.value;
  const patch = { dice: die === null ? [] : [die], ...(pastD12 ? { takenOut: true } : {}) };
  const traits = { [set.id]: { entries: stored.map(e => e === entry ? { ...e, ...patch } : e) } };
  if ( track === "trauma" ) {
    return ok({ traits, outcome: { track, die, stressedOut: false, trauma: die, outOfGame: pastD12, gmOption } });
  }
  const outcome = { track, die, stressedOut: pastD12, trauma: null, outOfGame: false, gmOption };
  return withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId);
}
