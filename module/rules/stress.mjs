/**
 * Stress (MOD), Handbook pp. 39–40, and Trauma (MOD), p. 41. Tracks use ordinary trait entries
 * (storage option A). A stress entry marked `takenOut` has stressed the character out of the
 * scene; a trauma entry marked `takenOut` has taken the character out of the game (ADR-061).
 *
 * PCs and GMCs take stress by the same rules (RQ-075 A). A PC's tracks are the stress and trauma
 * sets of the PC layout; a GMC's are the stress and trauma sets the GM put on it as blocks
 * (ADR-055). A GMC's system data is told apart by its `blocks` list, which a PC's doesn't have.
 * Extras, mobs and bosses turn stress larger than their die into a lost die or a take-out
 * (pp. 116–118; Codex, Defeating a Boss): see gmcThreat.
 */
import { DEFAULT_MOB_SET, actorLayout } from "./actor-layout.mjs";
import { stepDie } from "./dice.mjs";
import { modEnabled } from "./mods.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** Whether system data is a GMC's: only a GMC has a list of blocks (ADR-055). */
function isGmc(system) {
  return Array.isArray(system?.blocks);
}

/** The visible sets of one track feature on a PC or a GMC, in configuration order. */
function trackSets(config, system, feature) {
  const layout = actorLayout(isGmc(system) ? "gmc" : "pc", system, config);
  return config.traitSets.filter(set => set.features?.[feature] && layout?.traitSetIds.includes(set.id));
}

/** The GMC blocks whose die stress can exceed, in the order gmcThreat looks for them. */
export const THREAT_BLOCKS = Object.freeze(["boss", "mob", "extra"]);

/**
 * The die that stress on a GMC is measured against (RQ-075): a boss's trait (p. 118), a mob's
 * trait (p. 117) or an extra's single die (p. 116), looked for in that order among the GMC's
 * blocks. A mob trait is the mob block's trait, or else the one rated entry of the Mob trait set
 * when that set is a block. Null for a PC, and for a GMC with none of these blocks.
 * @param {object} system - the actor's system data
 * @returns {{kind: "boss"|"mob"|"extra", setId: string|null, entry: object}|{kind: "mob", ambiguous: true}|null}
 *   setId is null for a free trait
 */
export function gmcThreat(system) {
  if ( !isGmc(system) ) return null;
  const free = Array.isArray(system.freeTraits) ? system.freeTraits : [];
  for ( const kind of THREAT_BLOCKS ) {
    if ( !system.blocks.includes(kind) ) continue;
    const entry = free.find(e => e.id === system[`${kind}TraitId`]);
    if ( entry ) return { kind, setId: null, entry };
  }
  if ( system.blocks.includes(DEFAULT_MOB_SET) ) {
    const rated = (system.traits?.[DEFAULT_MOB_SET]?.entries ?? []).filter(e => e.dice?.length);
    if ( rated.length === 1 ) return { kind: "mob", setId: DEFAULT_MOB_SET, entry: rated[0] };
    if ( rated.length > 1 ) return { kind: "mob", ambiguous: true };
  }
  return null;
}

/**
 * Whether a GMC may hold types of its own in a set: a fixed Stress or Trauma set, which for a PC
 * holds only the types the game configuration defines. A GMC's own types are entries with no
 * definition and a name, such as a "Chained down" stress for one creature (RQ-075 A; Stress, MOD,
 * p. 39; minor GMCs' free-form traits, p. 115). An open set takes any type anyway.
 * @param {object} system - the actor's system data
 * @param {object} set - the set's definition
 * @returns {boolean}
 */
export function holdsOwnTrackTypes(system, set) {
  return isGmc(system) && (set?.list === "fixed") && ((set.features?.stress === true) || (set.features?.trauma === true));
}

/**
 * Whether a stored entry is a GMC's own type in a fixed Stress or Trauma set (holdsOwnTrackTypes):
 * no definition, and a name that isn't blank.
 * @param {object} system - the actor's system data
 * @param {object} set - the set's definition
 * @param {object} entry - a stored entry of that set
 * @returns {boolean}
 */
export function isOwnTrackEntry(system, set, entry) {
  return holdsOwnTrackTypes(system, set) && ((entry?.defId ?? null) === null)
    && (typeof entry?.name === "string") && (entry.name.trim() !== "");
}

/**
 * Whether a stored entry belongs to a type the set still defines, or is a GMC's own type (an
 * orphaned entry is left alone).
 */
function visibleEntry(set, entry, system) {
  return set.list !== "fixed" || set.traits.some(def => def.id === entry.defId) || isOwnTrackEntry(system, set, entry);
}

/** The type name an entry shows, used to pair a stress type with its trauma type (ADR-061). */
function typeName(set, entry) {
  const name = set.list === "fixed" ? (set.traits.find(def => def.id === entry.defId)?.name ?? entry.name) : entry.name;
  return (name ?? "").trim().toLocaleLowerCase();
}

/**
 * One type of a track set on a character: a definition id in a fixed set, or an entry id in an
 * open set or among a GMC's own types (isOwnTrackEntry). Null when the set has no such type.
 * @returns {{def: object|null, entry: object|undefined}|null}
 */
function findTrackType(system, set, stored, typeId) {
  if ( set.list !== "fixed" ) {
    const entry = stored.find(e => e.id === typeId);
    return entry ? { def: null, entry } : null;
  }
  const def = set.traits.find(d => d.id === typeId);
  if ( def ) return { def, entry: stored.find(e => e.defId === typeId) };
  const own = stored.find(e => (e.id === typeId) && isOwnTrackEntry(system, set, e));
  return own ? { def: null, entry: own } : null;
}

/** A single stored die, or null for an unaffected type; undefined when the rating is not a track rating. */
function trackDie(entry) {
  const dice = entry?.dice ?? [];
  if ( !dice.length ) return null;
  if ( dice.length !== 1 || !DIE_SIZES.includes(dice[0]) ) return undefined;
  return dice[0];
}

/** Whether any visible trauma type on the character has a die (p. 41: it "has taken trauma"). */
function hasTrauma(config, system) {
  return trackSets(config, system, "trauma").some(set =>
    (system.traits[set.id]?.entries ?? []).some(entry => entry.dice?.length && visibleEntry(set, entry, system)));
}

/**
 * The trauma type paired with a stress type name (ADR-061): the first visible Trauma set with that
 * name. In a fixed set the type may have no stored entry yet. A GMC's own stress type pairs with
 * its own trauma type of that name, which is added to its first Trauma set when it has none yet
 * (p. 41: trauma of the same type as the stress); a PC's Trauma sets hold only the types they hold.
 * @param {string} name - the type name, trimmed and lower case (typeName)
 * @param {string} [displayName] - the name a new trauma entry of a GMC gets
 * @returns {{set: object, stored: object[], def: object|null, entry: object|undefined, name?: string}|null}
 */
function traumaOfType(config, system, name, displayName = name) {
  const sets = trackSets(config, system, "trauma");
  for ( const set of sets ) {
    const own = system.traits[set.id]?.entries ?? [];
    if ( set.list === "fixed" ) {
      const def = set.traits.find(d => d.name.trim().toLocaleLowerCase() === name);
      if ( def ) return { set, stored: own, def, entry: own.find(e => e.defId === def.id) };
      const entry = own.find(e => isOwnTrackEntry(system, set, e) && (typeName(set, e) === name));
      if ( entry ) return { set, stored: own, def: null, entry };
    } else {
      const entry = own.find(e => typeName(set, e) === name);
      if ( entry ) return { set, stored: own, def: null, entry };
    }
  }
  const first = isGmc(system) ? sets[0] : null;
  if ( !first || !name ) return null;
  return { set: first, stored: system.traits[first.id]?.entries ?? [], def: null, entry: undefined, name: displayName };
}

/** The track's entries with the found type set to a new die, marked taken out past d12. */
function patchTrack({ stored, def, entry, name }, { die, pastD12 }, makeId) {
  const patch = { dice: [die], ...(pastD12 ? { takenOut: true } : {}) };
  return entry ? stored.map(e => e === entry ? { ...e, ...patch } : e)
    : [...stored, { id: makeId(), defId: def?.id ?? null, name: def?.name ?? name, dice: [], ...patch }];
}

/** A stress type's name as the character shows it, for the trauma entry of a GMC's own type. */
function shownName(entry, def) {
  return ((def?.name ?? entry?.name) ?? "").trim();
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
 * Whether the PC or GMC is stressed out of the current scene (an extra: taken out), or out of the game.
 * @returns {{stressedOut: boolean, outOfGame: boolean}}
 */
export function harmStatus(config, system) {
  const marked = feature => trackSets(config, system, feature).some(set =>
    (system.traits[set.id]?.entries ?? []).some(entry => entry.takenOut && visibleEntry(set, entry, system)));
  const stress = modEnabled(config, "stress");
  return {
    stressedOut: stress && marked("stress"),
    outOfGame: stress && modEnabled(config, "trauma") && marked("trauma")
  };
}

/**
 * Whether a roll for this character is held back because it is stressed out of the scene (Stress,
 * MOD, p. 40; ST-PT2). Only a PC is held back. A GM may roll anyway, since the GM decides when the
 * character returns in a new scene.
 * @param {import("./types.mjs").GameConfig} config
 * @param {string|null} actorType - the roller's actor type, or null when there is none
 * @param {object|null} system - the roller's system data
 * @param {boolean} isGM - whether the user rolling is a GM
 * @returns {"blocked"|"override"|null} blocked for a player, override for a GM, null when the
 *   character isn't stressed out
 */
export function stressedOutRoll(config, actorType, system, isGM) {
  if ( (actorType !== "pc") || !system ) return null;
  if ( !harmStatus(config, system).stressedOut ) return null;
  return isGM ? "override" : "blocked";
}

/**
 * Partial actor update for stress taken from an effect die (Handbook pp. 39–41), for a PC or a GMC
 * (RQ-075 A). The type is a definition id in a fixed set or an entry id in an open set. A
 * stressed-out character already counts as d12 for more stress (p. 40), so without trauma nothing
 * changes. Once it has trauma, more stress goes to the trauma of the same type and follows the
 * stress rule there (p. 41; RQ-069 size A, type A). An extra, a mob or a boss whose stress comes
 * out larger than its die loses a die or is taken out instead (threatHit).
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's or GMC's system data
 * @param {{setId: string, typeId: string, incoming: number}} hit
 * @param {() => string} makeId - id for a new entry
 * @returns {import("./types.mjs").EngineResult<{traits: object, freeTraits?: object[], outcome: object}>}
 *   freeTraits, when present, is the GMC's whole new list of free traits (a mob's or boss's lost die)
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
    const found = traumaOfType(config, system, typeName(set, entry ?? { defId: def.id }), shownName(entry, def));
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
  const threat = gmcThreat(system);
  if ( threat ) {
    const handled = threatHit(system, threat, { set, def, entry, stored }, hit.value, makeId);
    if ( handled ) return handled;
  }
  const patch = { dice: [hit.value.die], ...(hit.value.pastD12 ? { takenOut: true } : {}) };
  const entries = entry ? stored.map(e => e === entry ? { ...e, ...patch } : e)
    : [...stored, { id: makeId(), defId: def.id, name: def.name, dice: [], ...patch }];
  const traits = { [set.id]: { entries } };
  const outcome = { stress: hit.value.die, stressedOut: hit.value.pastD12, trauma: null, outOfGame: false };

  return withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId);
}

/**
 * Stress on an extra, a mob or a boss that comes out larger than its die (RQ-075; Codex, Opposing a
 * Mob and Defeating a Boss). Null when it doesn't, and the stress is taken as usual.
 * - Mob or boss (pp. 117–118): one die is knocked off the trait and the stress of that type is
 *   removed. Stress past d12 counts as larger. With the last die gone the mob is taken out and the
 *   boss defeated (`defeated`); neither is stressed out, since a boss's dice replace the usual
 *   take-out (p. 118).
 * - Extra (p. 116): the extra is taken out of the scene, marked as stressed out. Stress past d12
 *   follows the usual rule instead (stressed out, with trauma when the extra has a trauma type).
 * A trait with no dice left refuses (THREAT_DEFEATED, or NO_THREAT_DIE for an extra). Where the mob
 * trait can't be told (AMBIGUOUS_MOB_TRAIT) or the dice are of mixed sizes and the stress falls
 * between them (MIXED_THREAT_RATING), the GM decides by hand.
 * @returns {import("./types.mjs").EngineResult<{traits: object, freeTraits?: object[], outcome: object}>|null}
 */
function threatHit(system, threat, { set, def, entry, stored }, hit, makeId) {
  if ( threat.ambiguous ) return fail("AMBIGUOUS_MOB_TRAIT");
  const dice = threat.entry.dice ?? [];
  if ( !dice.length ) return fail(threat.kind === "extra" ? "NO_THREAT_DIE" : "THREAT_DEFEATED");
  if ( !dice.every(size => DIE_SIZES.includes(size)) ) return fail("INVALID_STRESS_RATING");
  if ( (threat.kind === "extra") && hit.pastD12 ) return null;
  const larger = size => hit.pastD12 || (hit.die > size);
  const exceeds = dice.map(larger);
  if ( exceeds.every(x => !x) ) return null;
  if ( exceeds.some(x => !x) || dice.some(size => size !== dice[0]) ) return fail("MIXED_THREAT_RATING");

  const put = patch => (entry ? stored.map(e => e === entry ? { ...e, ...patch } : e)
    : [...stored, { id: makeId(), defId: def.id, name: def.name, dice: [], ...patch }]);
  if ( threat.kind === "extra" ) {
    return ok({
      traits: { [set.id]: { entries: put({ dice: [hit.die], takenOut: true }) } },
      outcome: { stress: hit.die, stressedOut: true, takenOut: true, trauma: null, outOfGame: false }
    });
  }
  const cleared = entry ? { ...entry, dice: [] } : null;
  if ( cleared ) delete cleared.takenOut;
  const traits = { [set.id]: { entries: cleared ? stored.map(e => e === entry ? cleared : e) : stored } };
  const left = dice.slice(1);
  const lose = list => list.map(e => (e === threat.entry ? { ...e, dice: left } : e));
  const outcome = {
    stress: null, stressedOut: false, trauma: null, outOfGame: false,
    threat: threat.kind, lostDie: dice[0], defeated: !left.length
  };
  if ( threat.setId === null ) return ok({ traits, freeTraits: lose(system.freeTraits), outcome });
  traits[threat.setId] = { entries: lose(system.traits[threat.setId].entries) };
  return ok({ traits, outcome });
}

/**
 * Add the trauma a stress-out brings (p. 41) to a stress update: d6 of the same type, or one step
 * up, paired by name (ADR-061). Without the Trauma mod the update is returned as it is.
 */
function withStressOutTrauma(config, system, { set, def, entry }, traits, outcome, makeId) {
  if ( !outcome.stressedOut || !modEnabled(config, "trauma") ) return ok({ traits, outcome });
  const found = traumaOfType(config, system, typeName(set, entry ?? { defId: def.id }), shownName(entry, def));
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
 * The stress types a PC or GMC can take stress in, in configuration order, for a GM's choice: each
 * with its set, its type id (a fixed set's definition id or an open set's entry id), its name and
 * its current die (null when unaffected). Empty when Stress is off.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's or GMC's system data
 * @returns {{setId: string, typeId: string, name: string, die: number|null}[]}
 */
export function stressTypes(config, system) {
  return trackTypes(config, system, "stress");
}

/**
 * The trauma types of a PC or GMC, shaped like stressTypes, each with its set's name. Empty unless
 * Stress and Trauma are both on.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's or GMC's system data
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
    const own = entry => ({ typeId: entry.id, name: entry.name ?? "", die: trackDie(entry) ?? null });
    const types = set.list === "fixed"
      ? [
        ...set.traits.map(def => ({ typeId: def.id, name: def.name, die: trackDie(stored.find(e => e.defId === def.id)) ?? null })),
        ...stored.filter(entry => isOwnTrackEntry(system, set, entry)).map(own)
      ]
      : stored.map(own);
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
 * The stress set of the character that holds a type, for a roll card that names only the type.
 * @returns {string|null} the set's id
 */
export function stressSetOfType(config, system, typeId) {
  for ( const set of trackSets(config, system, "stress") ) {
    if ( stressType(config, system, set.id, typeId).ok ) return set.id;
  }
  return null;
}

/**
 * A stress type on the character: a definition id in a fixed set, or an entry id in an open set or
 * among a GMC's own types (findTrackType).
 */
function stressType(config, system, setId, typeId) {
  const set = trackSets(config, system, "stress").find(s => s.id === setId);
  if ( !set ) return fail("NOT_A_STRESS_TYPE");
  const stored = system.traits[set.id]?.entries ?? [];
  const found = findTrackType(system, set, stored, typeId);
  if ( !found ) return fail("NOT_A_STRESS_TYPE");
  return ok({ set, def: found.def, entry: found.entry, stored });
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
      if ( !entry.takenOut || !visibleEntry(set, entry, system) ) return entry;
      const rest = { ...entry };
      delete rest.takenOut;
      return rest;
    });
    if ( entries.some((entry, i) => entry !== stored[i]) ) traits[set.id] = { entries };
  }
  return ok(traits);
}

/** Partial actor update that brings a stressed-out PC or GMC back for a new scene; ratings are kept. */
export function endStressedOutChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") ) return ok(traits);
  for ( const set of trackSets(config, system, "stress") ) {
    const stored = system.traits[set.id]?.entries ?? [];
    const entries = stored.map(entry => {
      if ( !entry.takenOut || !visibleEntry(set, entry, system) ) return entry;
      const rest = { ...entry };
      delete rest.takenOut;
      return rest;
    });
    if ( entries.some((entry, i) => entry !== stored[i]) ) traits[set.id] = { entries };
  }
  return ok(traits);
}

/**
 * Partial actor update for a restful scene, for a PC or a GMC (Handbook p. 40; RQ-062 reading A).
 * Every visible stress type steps down once; a restful scene is a new scene, so a stressed-out
 * mark ends. Trauma is untouched (p. 41). Keep entry ids and other fields even at zero stress.
 */
export function restStressChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") ) return ok(traits);
  for ( const set of trackSets(config, system, "stress") ) {
    const stored = system.traits[set.id]?.entries ?? [];
    const entries = [];
    let changed = false;
    for ( const entry of stored ) {
      if ( !visibleEntry(set, entry, system) || (!entry.dice.length && !entry.takenOut) ) {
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
 * Stress replaces staying in for a PP (Stress, MOD, Handbook p. 39; RQ-070): a character who has a
 * stress type isn't taken out by a lost contest or a failed high-stakes test, but takes stress
 * instead, and no PP moves. The GM then gives the take-out's dice as stress of a type on the card's
 * consequence dialog. This holds for GMCs as for PCs (RQ-075 A): a GMC with a stress type takes
 * stress, and the bank pays nothing. A character keeps the PP routes while Stress is off or while it
 * has no stress type, as does a side with no character.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object|null} system - the side's PC or GMC system data, or null when the side has none
 * @param {{routes: {route: string, changes: object[]}[]}} stayIn - what staying in would buy and cost
 * @returns {{routes: {route: string, changes: object[]}[], stress: boolean}} the stay-in with its
 *   routes, and whether stress replaced them
 */
export function stressStayIn(config, system, stayIn) {
  if ( !system || !stressTypes(config, system).length ) return { ...stayIn, stress: false };
  return { ...stayIn, routes: [{ route: STRESS_STAY_IN_ROUTE, changes: [] }], stress: true };
}

/** The source kind of a character's stress die put into a pool against them (RQ-059). */
export const STRESS_KIND = "stress";

/**
 * The stress dice a roller may add to their pool (Stress, MOD, Handbook p. 39; RQ-059 A, RQ-075 A).
 * Stress works like a complication against its holder, a PC or a GMC: another character's stress
 * of d6 or more goes into the opposing pool when it bears on the action, and the roller's own d4
 * stress goes into their own pool for 1 PP. The roller's own d4 trauma is offered the same way
 * (RQ-061 A). The roller's larger stress isn't offered (that is Pushing Stress), nor is another
 * character's d4 stress, which only ever goes into its holder's pool.
 * @param {import("./types.mjs").GameConfig} config
 * @param {{actorKey: string, name: string, system: object}[]} holders - the PCs and GMCs, each once
 * @param {string|null} rollerKey
 * @returns {{group: "own"|"stress", traitId: string, name: string, kind: "stress", size: number,
 *   source: {kind: "stress", actorId: string, traitId: string, label: string}, warnings: string[],
 *   d4Gain: boolean, trauma: boolean}[]} in holder order, the roller's own first; `trauma` marks the
 *   roller's own d4 trauma, which rolls like d4 stress but is named as trauma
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
    const tracks = [...stressTypes(config, system).map(type => [type, false]), ...own4Trauma.map(type => [type, true])];
    for ( const [type, trauma] of tracks ) {
      if ( !type.die || (mine !== (type.die === 4)) ) continue;
      const label = type.setName ? `${name}: ${type.setName}: ${type.name}` : `${name}: ${type.name}`;
      (mine ? own : others).push({
        group: mine ? "own" : "stress", traitId: `${actorKey}#${type.typeId}`, name: label, kind: STRESS_KIND, size: type.die,
        source: { kind: STRESS_KIND, actorId: actorKey, traitId: type.typeId, label }, warnings: [], d4Gain: mine, trauma
      });
    }
  }
  return [...own, ...others];
}

/**
 * The GMCs whose stress a player may add to a pool without access to their sheets (RQ-076 A): the
 * GMC that opposes the roll. On a test or contest card that is the other side's character, when
 * it is a GMC; a PC on the other side means no GMC. Where the opposition isn't known, because the
 * pool isn't aimed at a card or the other side has no character, it is the GMCs in the current
 * scene. A GM sees every GMC anyway, so this only widens what a player is offered.
 * @param {{side: string, sides: {key: string, actorKey: string|null, gmc: boolean}[]}|null} card -
 *   the card the pool is aimed at and the rolling side, or null
 * @param {string[]} sceneGmcKeys - the actor keys of the GMCs in the current scene
 * @returns {string[]} actor keys, each once
 */
export function opposingGmcKeys(card, sceneGmcKeys) {
  const scene = Array.isArray(sceneGmcKeys) ? sceneGmcKeys.filter(k => typeof k === "string") : [];
  const others = (card && Array.isArray(card.sides))
    ? card.sides.filter(s => s && (s.key !== card.side) && (typeof s.actorKey === "string") && s.actorKey) : [];
  const keys = others.length ? others.filter(s => s.gmc === true).map(s => s.actorKey) : scene;
  return [...new Set(keys)];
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
 * Partial actor update for a recovery test on one stress or trauma type of a PC or GMC (pp. 40–41;
 * RQ-062 A). A stressed-out character is out of the scene and one out of the game is gone, so both
 * are refused (STRESSED_OUT_RECOVERY, OUT_OF_GAME). Stress failed past d12 stresses the character
 * out with trauma, as any stress does; trauma failed past d12 takes it out of the game. A recovered
 * type keeps its entry with no dice. Hitches on a recovery test aren't an attack, so they step an
 * extra's, mob's or boss's stress up as usual and never knock off a die.
 * @param {import("./types.mjs").GameConfig} config
 * @param {object} system - the PC's or GMC's system data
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
  const stored = system.traits?.[set.id]?.entries ?? [];
  const found = findTrackType(system, set, stored, typeId);
  if ( !found ) return fail("NOT_A_TRACK_TYPE");
  const { def, entry } = found;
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
