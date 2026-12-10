/**
 * The pool builder: an ApplicationV2 tool for assembling a dice pool by hand, independent of
 * any sheet (Decisions ADR-012, ADR-015), and the pool the character sheet's roll buttons fill
 * (ADR-016, ADR-049). Building, doubling and stepping dice all go through module/rules/;
 * removing a die or clearing a source is plain list editing, not a rule (nothing in the Dice &
 * Pools spec governs discarding a die that was never rolled).
 *
 * Traits come from character sheets through addTraitToPool: a trait is never in the pool twice,
 * and adding it again with another choice replaces its dice (Character Sheets CS-D8). The builder
 * shows what the pool's traits cost and warn of, works them out again when the pool is rolled and
 * stores them on the roll message (ADR-029, ADR-047), and once a challenged statement is rolled,
 * steps its trait down (ADR-048). A pool empties once it is rolled (Dice & Pools DP-PT1). The decisions are the
 * pure functions of module/rules/pool-traits.mjs; this module reads and writes Foundry data.
 * @module apps/pool-builder
 */

import {
  DIE_SIZES, DIFFICULTY_LEVELS, addTraitDice, appendToPool, challengedPoolTraits, difficultyLevelOfPool, doubleDie,
  expectedRoll, groupPoolTraitsByActor, mayActFor, poolDieGroupKey, poolTraitReport, poolTraits, rollablePool,
  setDifficultyDice, specialtyPoolDice, stepDownsAfterChallenge, stepPoolDie, traitPoolDice
} from "../rules/index.mjs";
import { getGameConfig } from "../config/settings.mjs";
import { actorLayout } from "../rules/actor-layout.mjs";
import { contestRecordOf, sideActor, sideSpeaker } from "../contest/records.mjs";
import { openStartDialog } from "../contest/start-dialog.mjs";
import { postPoolRoll } from "../dice/post-pool-roll.mjs";
import { prepareNonstandard } from "../dice/pool-roll-card.mjs";
import { poolPpPreview, rollPpData } from "../plot-points/roll-pp.mjs";
import { TEMP_TRAIT_CARD_WARNINGS, poolTraitChoices, usedD4ComplicationIds } from "../rules/trait-store.mjs";
import { PUSHED_STRESS_KIND, opposingGmcKeys, pushedStressPoolDie, stressPoolChoices, stressedOutRoll } from "../rules/stress.mjs";
import { DOOM_KIND, doomPoolChoices, doomSpendForContest } from "../rules/doom-pool.mjs";
import { changeDoomPool, getDoomPool } from "../plot-points/doom-pool.mjs";
import { modEnabled } from "../rules/mods.mjs";
import { isSceneDistinction, sceneDistinctionChoices, sceneDistinctionSets } from "../rules/scene-distinctions.mjs";
import { recoveryPoolDice } from "../rules/recovery.mjs";
import { announce } from "../assets/roll-traits.mjs";
import { actorFromKey, getTraitStore, rollerKeyOf, sendTraitStoreRequest } from "../assets/trait-store.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const FLAG_SCOPE = "cortex-prime";
const FLAG_KEY = "pool";
const TEMPLATE = "systems/cortex-prime/templates/apps/pool-builder.hbs";
// Queue local edits and rolls together so a later trait pick reads any step-down caused by the roll.
const poolWrites = new foundry.utils.Semaphore(1);

async function changePool(transform) {
  return poolWrites.add(async () => {
    const next = transform(userPool());
    if ( next ) await game.user.setFlag(FLAG_SCOPE, FLAG_KEY, next);
  });
}

/** @returns {import("../rules/types.mjs").PoolDie[]} the current user's pool (ADR-012) */
function userPool() {
  return game.user.getFlag(FLAG_SCOPE, FLAG_KEY) ?? [];
}

/**
 * The actor a pool trait belongs to: by its reference (the actor's uuid, which tells an unlinked
 * token's actor apart from its base actor), else by its id among the world's actors.
 * @param {{actorRef: string|null, actorId: string|null}} trait - from poolTraits
 * @returns {Actor|null}
 */
function findPoolActor({ actorRef, actorId }) {
  let actor = null;
  if ( actorRef?.includes(".") ) {
    try {
      actor = fromUuidSync(actorRef);
    }
    catch {
      actor = null;
    }
  } else if ( actorId ) actor = game.actors.get(actorId) ?? null;
  return (actor?.documentName === "Actor" && actor.system?.toObject) ? actor : null;
}

/**
 * The kind and stored trait data of every character whose traits are in a pool, by the pool's
 * actor reference, as poolTraitReport reads them. A character that can't be found is left out,
 * and its traits count without flags.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {import("../rules/types.mjs").GameConfig} config
 * @returns {Record<string, {traitSetIds: string[], traits: object}>}
 */
function poolActorData(pool, config) {
  const data = {};
  const listed = poolTraits(pool);
  if ( !listed.ok ) return data;
  for ( const trait of listed.value ) {
    if ( !trait.actorRef || (trait.actorRef in data) ) continue;
    const actor = findPoolActor(trait);
    if ( !actor || !["pc", "gmc", "character"].includes(actor.type) ) continue;
    const system = actor.system.toObject();
    data[trait.actorRef] = { traitSetIds: actorLayout(actor.type, system, config)?.traitSetIds ?? [], traits: system.traits };
  }
  return data;
}

/**
 * What a pool's traits cost and warn of now (poolTraitReport), or null when that can't be worked
 * out, for example when the game configuration can't be read; the pool can still be rolled, with
 * no warnings stored, and the console says why.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @returns {ReturnType<typeof poolTraitReport>["value"]|null}
 */
function currentPoolReport(pool) {
  let config;
  try {
    config = getGameConfig();
  }
  catch( err ) {
    console.error(err);
    return null;
  }
  const report = poolTraitReport(pool, poolActorData(pool, config), config);
  if ( report.ok ) return report.value;
  console.warn(`cortex-prime | The pool's traits couldn't be costed: ${report.code}`);
  return null;
}

/** Shows why a trait wasn't added or stepped down; always returns false. */
function refusePoolTrait(code) {
  const key = `CORTEX.Builder.Errors.${code}`;
  ui.notifications.warn(game.i18n.has(key) ? game.i18n.localize(key) : code);
  return false;
}

/**
 * Writes the step-down of every challenged statement in a pool that has just been rolled
 * (ADR-048). All of
 * one actor's step-downs go into one Actor#update, where the character model's backstop checks
 * them: Foundry 14.369 keeps only the last update of an unlinked token whose delta has no name of
 * its own, so one roll must not become several updates of one actor (ADR-054). An actor that
 * can't be found, or that the user may no longer update, isn't stepped down and the user is told
 * once; a trait whose step-down is refused is told of and the actor's others are still written.
 * @param {import("../rules/types.mjs").PoolDie[]} pool - the pool as it was rolled
 * @returns {Promise<boolean>} whether the pool had challenged traits
 */
async function stepDownChallenges(pool) {
  const challenged = challengedPoolTraits(pool);
  if ( !challenged.ok || !challenged.value.length ) return false;
  const config = getGameConfig();
  for ( const traits of groupPoolTraitsByActor(challenged.value).value ) {
    const actor = findPoolActor(traits[0]);
    if ( !actor ) {
      refusePoolTrait("ACTOR_NOT_FOUND");
      continue;
    }
    if ( !actor.isOwner || actor.compendium?.locked ) {
      refusePoolTrait("CHALLENGE_NEEDS_OWNER");
      continue;
    }
    const result = stepDownsAfterChallenge(actor.system.toObject(), config, traits);
    if ( !result.ok ) {
      refusePoolTrait(result.code);
      continue;
    }
    for ( const { code } of result.value.refused ) refusePoolTrait(code);
    if ( !result.value.stepped.length ) continue;
    const update = {};
    for ( const [setId, entries] of Object.entries(result.value.sets) ) update[`system.traits.${setId}.entries`] = entries;
    if ( !(await actor.update(update)) ) continue;
    for ( const trait of result.value.stepped ) {
      ui.notifications.info(game.i18n.format("CORTEX.Builder.SteppedDown", { trait: trait.label }));
    }
  }
  return true;
}

/**
 * Adds one custom die to a pool, continuing the pool's own id sequence through appendToPool, so
 * ids are continued in one place (Step 4.4 S3 proposal review).
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {import("../rules/types.mjs").DieSize} size
 * @param {string} label
 * @returns {import("../rules/types.mjs").EngineResult<import("../rules/types.mjs").PoolDie[]>}
 */
function appendCustomDie(pool, size, label) {
  return appendToPool(pool, [{ size, source: { kind: "custom", label } }]);
}

/**
 * The test or contest a builder target is aimed at, and whether the target still fits it: the
 * roll that test or contest waits for has the target's side and turn (expectedRoll), and the
 * current user may act for that side (mayActFor), the same rules the relay applies.
 * @param {{messageId: string, side: string, rollIndex: number}} target
 * @returns {{record: import("../rules/contest-request.mjs").ContestRecord, toBeat: number|null}|null}
 *   null when the target no longer fits
 */
function targetFit(target) {
  const record = contestRecordOf(game.messages.get(target.messageId))?.record ?? null;
  const expected = expectedRoll(record);
  if ( !expected || (expected.side !== target.side) || (expected.rollIndex !== target.rollIndex) ) return null;
  if ( !mayActFor({ userId: game.user.id, isGM: game.user.isGM }, record, target.side) ) return null;
  return { record, toBeat: expected.toBeat };
}

/**
 * Groups a pool for display, in first-seen order: a trait's dice by their trait (so two actors'
 * traits of one name stay apart, RQ-031), any other dice by their label. A trait's group also
 * shows how it was added (Hinder or a challenge), Hinder's plot point, the hint for a distinction
 * already at d4 and whether its die is a fallback, and, when the pool holds traits of more than
 * one actor, its actor's current name.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @returns {{key: string, label: string, dice: import("../rules/types.mjs").PoolDie[],
 *   actorName?: string|null, option?: string|null, ppGained?: string|null, hint?: string|null,
 *   fallback?: boolean}[]}
 */
function groupBySource(pool, { sheetActorRef } = {}) {
  const listed = poolTraits(pool);
  const traits = new Map((listed.ok ? listed.value : []).map(trait => [`trait:${trait.key}`, trait]));
  const severalActors = new Set([...traits.values()].map(trait => trait.actorRef)).size > 1;
  const groups = new Map();
  for ( const die of pool ) {
    const key = poolDieGroupKey(die);
    if ( !groups.has(key) ) groups.set(key, { key, label: die.source.label, dice: [] });
    groups.get(key).dice.push(die);
  }
  return Array.from(groups.values(), group => {
    const trait = traits.get(group.key);
    if ( !trait ) return group;
    return {
      ...group,
      actorName: (severalActors || (sheetActorRef && trait.actorRef !== sheetActorRef)) ? (findPoolActor(trait)?.name ?? null) : null,
      option: trait.option ? game.i18n.localize(`CORTEX.Builder.Option.${trait.option}`) : null,
      ppGained: (trait.ppGained > 0) ? `+${trait.ppGained} PP` : null,
      hint: trait.hint ? game.i18n.localize(`CORTEX.Builder.Hints.${trait.hint}`) : null,
      fallback: trait.isFallback
    };
  });
}

/**
 * The builder's summary of what the pool's traits cost and warn of, with the same nonstandard
 * section the roll card will show (ADR-029, RQ-030): the cost in plot points, Hinder's plot points,
 * the reasons, and the payer's balance with what the pool's lines would change (P4; paid only by
 * the card's Settle). A pool of dice from no trait has none, and a pool whose only further traits
 * have no defined price shows no bare "0 PP" (RQ-030).
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {object} [speaker] - the roll's speaker, whose actor pays
 * @returns {{cost: string|null, hinderGain: string|null,
 *   nonstandard: ReturnType<typeof prepareNonstandard>, pp: ReturnType<typeof poolPpPreview>}|null}
 */
function poolSummary(pool, speaker) {
  const report = currentPoolReport(pool);
  if ( !report || (report.traitCount === 0) ) return null;
  const unpricedOnly = (report.unpricedTraits.length > 0) && (report.ppCost === 0);
  const pp = poolPp(pool, report, speaker);
  // The bank has no price for an extra trait (RQ-043): its preview warns instead, so a GMC's pool
  // shows no trait cost.
  const bank = pp.payer?.kind === "bank";
  // A free pool whose plot point preview has lines (a push, d4 stress, Hinder) shows only the
  // preview's net change, not "Cost: 0 PP" next to it.
  const freeWithLines = (report.ppCost === 0) && (pp.poolLines.length > 0);
  return {
    cost: (unpricedOnly || bank || freeWithLines) ? null : game.i18n.format("CORTEX.Builder.Cost", { cost: report.ppCost }),
    hinderGain: report.ppGained ? game.i18n.format("CORTEX.Builder.HinderGain", { pp: report.ppGained }) : null,
    nonstandard: prepareNonstandard({ pool, warnings: report.warnings, unpricedTraits: report.unpricedTraits }),
    pp: poolPpPreview(pp)
  };
}

/**
 * The plot points a pool would store when rolled by the speaker's actor (P1, P4).
 * @param {import("../rules/types.mjs").PoolDie[]} pool - the builder's pool, with its trait marks
 * @param {ReturnType<typeof currentPoolReport>} report
 * @param {object|undefined} speaker - the roll's speaker
 * @returns {ReturnType<typeof rollPpData>}
 */
function poolPp(pool, report, speaker) {
  const actor = speaker ? ChatMessage.implementation.getSpeakerActor(speaker) : null;
  const traitCost = report?.extraTraits.length ? { extraTraits: report.extraTraits } : null;
  return rollPpData({ pool, traitCost, actor });
}

/** @returns {string|null} the actor key of the character a roll's speaker names */
function speakerKey(speaker) {
  return speaker ? (ChatMessage.implementation.getSpeakerActor(speaker)?.uuid ?? null) : null;
}

/**
 * The store's temporary traits the roller may add (poolTraitChoices), or an empty list when the
 * store can't be read; the console says why.
 * @param {string|null} rollerKey
 * @returns {ReturnType<typeof poolTraitChoices>["value"]}
 */
function traitChoices(rollerKey, target = null) {
  const choices = poolTraitChoices(getTraitStore(), rollerKey);
  const extra = [...stressChoices(rollerKey, target), ...doomChoices()];
  if ( choices.ok ) return [...choices.value, ...extra];
  console.warn(`cortex-prime | The temporary traits couldn't be listed: ${choices.code}`);
  return extra;
}

/**
 * The doom dice a GM may roll (doomPoolChoices; Doom Pool, MOD, p. 32; RQ-068), when the mod is on.
 * @returns {ReturnType<typeof doomPoolChoices>}
 */
function doomChoices() {
  if ( !game.user.isGM || !modEnabled(getGameConfig(), "doomPool") ) return [];
  return doomPoolChoices(getDoomPool(), size => game.i18n.format("CORTEX.Doom.PoolDie", { die: `d${size}` }));
}

/**
 * The stress dice the roller may add (stressPoolChoices; RQ-059, RQ-075, RQ-076): every world PC,
 * every world GMC this user can observe (all of them for a GM), the GMC opposing the roll without
 * any sheet access (opposingGmcKeys), and the roller's own actor when it is an unlinked token's.
 * Only the stress types of an opposing GMC are read; nothing else of its sheet is shown.
 * @param {string|null} rollerKey
 * @param {{messageId: string, side: string}|null} [target] - the card the pool is aimed at
 * @returns {ReturnType<typeof stressPoolChoices>}
 */
function stressChoices(rollerKey, target = null) {
  const holds = a => (a.type === "pc") || ((a.type === "gmc") && a.testUserPermission(game.user, "OBSERVER"));
  const actors = game.actors.filter(holds);
  if ( !game.user.isGM ) {
    for ( const gmc of opposingGmcs(target) ) if ( !actors.some(a => a.uuid === gmc.uuid) ) actors.push(gmc);
  }
  const roller = rollerKey ? actorFromKey(rollerKey) : null;
  if ( roller && ["pc", "gmc"].includes(roller.type) && !actors.some(a => a.uuid === roller.uuid) ) actors.unshift(roller);
  const holders = actors.map(a => ({ actorKey: a.uuid, name: a.name, system: a.system.toObject() }));
  return stressPoolChoices(getGameConfig(), holders, rollerKey);
}

/**
 * The GMCs opposing a roll (RQ-076 A): the other side's GMC on the card the pool is aimed at, or,
 * where the opposition isn't known, the GMCs of the current scene (a token's own actor for an
 * unlinked token).
 * @param {{messageId: string, side: string}|null} target
 * @returns {Actor[]}
 */
function opposingGmcs(target) {
  const record = target ? contestRecordOf(game.messages.get(target.messageId)) : null;
  const card = record ? {
    side: target.side,
    sides: record.system.sides.map(s => {
      const actor = sideActor(s);
      return { key: s.key, actorKey: actor?.uuid ?? null, gmc: actor?.type === "gmc" };
    })
  } : null;
  const sceneActors = (game.scenes?.viewed?.tokens ?? []).map(t => t.actor).filter(a => a?.type === "gmc");
  const byKey = new Map(sceneActors.map(a => [a.uuid, a]));
  return opposingGmcKeys(card, [...byKey.keys()]).map(key => byKey.get(key) ?? actorFromKey(key)).filter(a => a?.type === "gmc");
}

/**
 * The locations in the viewed scene whose scene distinctions anyone may add (p. 116; #101): the
 * GMCs with a token in the scene, hidden or not, that show a scene distinctions set (a token's own
 * actor for an unlinked token). A hidden token puts a location in the scene without showing it on
 * the map; a location with no token isn't in the scene.
 * @param {import("../rules/types.mjs").GameConfig} config
 * @returns {Actor[]} each once, in token order
 */
function sceneLocations(config) {
  const found = new Map();
  for ( const token of game.scenes?.viewed?.tokens ?? [] ) {
    const actor = token.actor;
    if ( (actor?.type !== "gmc") || found.has(actor.uuid) ) continue;
    if ( sceneDistinctionSets(config, actor.system.toObject()).length ) found.set(actor.uuid, actor);
  }
  return [...found.values()];
}

/**
 * Whether the current user may add a trait as a scene distinction of a location in the viewed
 * scene, with no permission on the location's sheet (sceneLocations, isSceneDistinction).
 * @param {Actor} actor
 * @param {import("../rules/types.mjs").GameConfig} config
 * @param {string|null} setId
 * @param {string} traitId
 * @returns {boolean}
 */
function inSceneDistinction(actor, config, setId, traitId) {
  if ( !sceneLocations(config).some(location => location.uuid === actor.uuid) ) return false;
  return isSceneDistinction(config, actor.system.toObject(), setId, traitId);
}

/**
 * The builder's scene distinctions section (#101): the scene distinctions of the locations in the
 * viewed scene, for every user, each with whether it is in the pool already. Only the scene
 * distinctions are read; nothing else of a location's sheet is shown.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @returns {object[]}
 */
function sceneDistinctionSection(pool) {
  let config;
  try {
    config = getGameConfig();
  }
  catch {
    return [];
  }
  const listed = poolTraits(pool);
  const inPool = new Set((listed.ok ? listed.value : []).map(t => JSON.stringify([t.actorRef, t.setId, t.traitId])));
  const locations = sceneLocations(config).map(a => ({ actorKey: a.uuid, name: a.name, system: a.system.toObject() }));
  return sceneDistinctionChoices(config, locations).map(choice => ({
    ...choice,
    label: `${choice.location}: ${choice.name}`,
    rating: choice.dice.map(size => `d${size}`).join(" "),
    inPool: inPool.has(JSON.stringify([choice.actorKey, choice.setId, choice.traitId])),
    addLabel: game.i18n.format("CORTEX.Sheet.Pool.Add", { trait: choice.name }),
    hinderLabel: game.i18n.format("CORTEX.Sheet.Pool.Hinder", { trait: choice.name })
  }));
}

/**
 * @param {import("../rules/types.mjs").PoolDie} die
 * @returns {string|undefined} the key of the choice a die came from: a stress die's PC and type,
 *   or a temporary trait's id
 */
function poolChoiceKey(die) {
  return (die.source?.kind === "stress") ? `${die.source.actorId}#${die.source.traitId}` : die.source?.traitId;
}

/**
 * The builder's temporary-traits section (step 4.8b): the choices by group, each with its die,
 * warnings and whether it is in the pool already.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {string|null} rollerKey
 * @returns {{label: string, traits: object[]}[]}
 */
function traitSection(pool, rollerKey, target = null) {
  const inPool = new Set(pool.map(poolChoiceKey).filter(Boolean));
  const groups = new Map();
  for ( const choice of traitChoices(rollerKey, target) ) {
    if ( !groups.has(choice.group) ) {
      groups.set(choice.group, { label: game.i18n.localize(`CORTEX.Builder.TraitGroups.${choice.group}`), traits: [] });
    }
    groups.get(choice.group).traits.push({
      traitId: choice.traitId, name: choice.name, size: choice.size, inPool: inPool.has(choice.traitId),
      kind: game.i18n.localize(`CORTEX.Assets.Kinds.${choice.trauma ? "trauma" : choice.kind}`),
      gain: choice.d4Gain ? "+1 PP" : null,
      warnings: choice.warnings.map(code => game.i18n.localize(`CORTEX.Builder.TraitWarnings.${code}`))
    });
  }
  return [...groups.values()];
}

/**
 * The warnings a roll card stores for the temporary traits in a pool, worked out for the roller
 * when the pool is rolled.
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {string|null} rollerKey
 * @returns {{code: string, traitId: string, actorId?: string}[]}
 */
function traitWarnings(pool, rollerKey) {
  const ids = new Set(pool.filter(d => ["asset", "complication"].includes(d.source?.kind)).map(d => d.source.traitId));
  const warnings = [];
  for ( const choice of poolTraitChoices(getTraitStore(), rollerKey).value ?? [] ) {
    if ( !ids.has(choice.traitId) ) continue;
    for ( const code of choice.warnings.filter(c => TEMP_TRAIT_CARD_WARNINGS.includes(c)) ) {
      const warning = { code, traitId: choice.traitId };
      if ( choice.source.actorId ) warning.actorId = choice.source.actorId;
      warnings.push(warning);
    }
  }
  return warnings;
}

/** Shows why a doom pool change was refused. */
function notifyDoom(result) {
  const key = `CORTEX.Doom.Errors.${result.code}`;
  ui.notifications.warn(game.i18n.has(key) ? game.i18n.localize(key) : result.code);
}

/** Identifies the request shown when a roll control was rendered. */
function targetKey(target) {
  return target ? `${target.messageId}/${target.side}/${target.rollIndex}` : "";
}

/**
 * Whether the roll's speaker is a stressed-out PC (ST-PT2; p. 40): a player can't roll for it, and a
 * GM may roll anyway. Null when the speaker isn't held back.
 * @param {object} speaker
 * @returns {{blocked: boolean, text: string}|null}
 */
function stressedOutHold(speaker) {
  const actor = speaker ? ChatMessage.implementation.getSpeakerActor(speaker) : null;
  const hold = actor ? stressedOutRoll(getGameConfig(), actor.type, actor.system?.toObject?.() ?? null, game.user.isGM) : null;
  if ( !hold ) return null;
  const blocked = hold === "blocked";
  return { blocked, text: game.i18n.format(blocked ? "CORTEX.Builder.StressedOut" : "CORTEX.Builder.StressedOutGm", { name: actor.name }) };
}

/** Resolve both the visible destination and the speaker from the same pool and request. */
function rollDestination(pool, target) {
  const destination = destinationOf(pool, target);
  if ( !destination.stale ) destination.stressedOut = stressedOutHold(destination.speaker);
  return destination;
}

/**
 * The rolling user as speaker, with no actor or token. ChatMessage.getSpeaker() with no actor would
 * pick a selected token or the user's assigned character, whose plot points, assets and extra-result
 * costs then wrongly apply to a pool that holds no trait of theirs (issue #100).
 * @returns {{scene: string|null, actor: null, token: null, alias: string}}
 */
function userSpeaker() {
  return { scene: canvas.scene?.id ?? null, actor: null, token: null, alias: game.user.name };
}

/** rollDestination without the stressed-out check. */
function destinationOf(pool, target) {
  const fit = target && targetFit(target);
  if ( target && !fit ) return { banner: game.i18n.localize("CORTEX.Builder.StaleTarget"), stale: true };
  if ( fit ) {
    const side = fit.record.sides.find(s => s.key === target.side);
    const speaker = sideSpeaker(side);
    const kind = game.i18n.localize(fit.record.type === "test" ? "CORTEX.Contest.Card.Test" : "CORTEX.Contest.Card.Contest");
    const banner = game.i18n.format(fit.toBeat === null ? "CORTEX.Builder.TargetFirst" : "CORTEX.Builder.TargetToBeat",
      { side: side.label || speaker.alias, total: fit.toBeat });
    const participants = fit.record.sides.map(s => s.label).filter(Boolean).join(" / ");
    return { speaker, banner: `${kind} · ${participants} · ${banner}`, toBeat: fit.toBeat, type: fit.record.type };
  }
  const traits = poolTraits(pool).value ?? [];
  const refs = new Set(traits.map(trait => trait.actorRef));
  // A pool with no trait dice speaks for the PC whose stress was pushed into it, who pays for it.
  const pushed = refs.size ? null : pool.find(d => d.source?.kind === PUSHED_STRESS_KIND);
  const actor = refs.size === 1 ? findPoolActor(traits[0]) : (pushed ? actorFromKey(pushed.source.actorId) : null);
  const speaker = actor ? ChatMessage.getSpeaker({ actor }) : userSpeaker();
  return { speaker, banner: game.i18n.format("CORTEX.Builder.Standalone", { name: speaker.alias }) };
}

/** The footer reads the same user flag, source groups and PP calculation as Review pool. */
export function sheetPoolContext(sheetActorRef) {
  const pool = userPool();
  const groups = groupBySource(pool, { sheetActorRef }).map(group => {
    const label = group.actorName ? `${group.actorName} · ${group.label}` : group.label;
    return {
      ...group, label,
      dice: group.dice.map(die => ({
        ...die, removeLabel: game.i18n.format("CORTEX.Sheet.Design.RemovePoolDie", { die: `d${die.size}`, label })
      }))
    };
  });
  const destination = rollDestination(pool, instance?.target);
  return { groups, summary: poolSummary(pool, destination.speaker), destination, targetKey: targetKey(instance?.target) };
}

/**
 * Assembles a dice pool by hand: add a custom die, double or step one, clear a source, then
 * roll it. The pool is kept in a flag on the current user (survives reload) rather than in
 * app state, so every action reads it fresh and writes it back.
 * @extends {foundry.applications.api.ApplicationV2}
 * @mixes HandlebarsApplicationMixin
 */
export default class PoolBuilder extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: "cortex-prime-pool-builder",
    tag: "div",
    classes: ["cortex-prime", "pool-builder"],
    window: { title: "CORTEX.Builder.Title", icon: "fa-solid fa-dice-d12", contentClasses: ["standard-form"] },
    position: { width: 400 },
    actions: {
      addDie: PoolBuilder.#onAddDie,
      removeDie: PoolBuilder.#onRemoveDie,
      clearGroup: PoolBuilder.#onClearGroup,
      doubleDie: PoolBuilder.#onDoubleDie,
      stepDie: PoolBuilder.#onStepDie,
      setDifficulty: PoolBuilder.#onSetDifficulty,
      clearTarget: PoolBuilder.#onClearTarget,
      startContest: () => openStartDialog(),
      rollPool: PoolBuilder.#onRollPool,
      addTemporaryTrait: PoolBuilder.#onAddTemporaryTrait,
      addSceneDistinction: PoolBuilder.#onAddSceneDistinction
    }
  };

  /**
   * The roll this builder is aimed at, or null (Step 4.4 S3 proposal review): kept in the app
   * instance, not in a flag.
   * @type {{messageId: string, side: string, rollIndex: number}|null}
   */
  #target = null;

  #rolling = false;

  /** @override */
  static PARTS = {
    body: { template: TEMPLATE, scrollable: [""] },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  /**
   * The pool, read fresh from the user flag every time — there is no cached copy to drift.
   * @returns {import("../rules/types.mjs").PoolDie[]}
   */
  get pool() {
    return userPool();
  }

  /**
   * Writes a new pool to the user flag, then re-renders.
   * @param {Function} transform - compute the next pool when earlier flag writes have completed
   * @returns {Promise<void>}
   */
  async #savePool(transform) {
    await changePool(transform);
    await this.render();
  }

  /** @override */
  async _prepareContext(_options) {
    const pool = this.pool;
    const destination = rollDestination(pool, this.#target);
    const currentLevel = difficultyLevelOfPool(pool).value;
    return {
      groups: groupBySource(pool),
      summary: poolSummary(pool, destination.speaker),
      temporaryTraits: traitSection(pool, speakerKey(destination.speaker), destination.stale ? null : this.#target),
      sceneDistinctions: sceneDistinctionSection(pool),
      sizes: DIE_SIZES,
      initialLevel: currentLevel ?? DIFFICULTY_LEVELS[0],
      levels: DIFFICULTY_LEVELS.map(level => ({
        value: level, label: game.i18n.localize(`CORTEX.Contest.DifficultyLevels.${level}`), selected: level === currentLevel
      })),
      targeted: Boolean(this.#target), targetKey: targetKey(this.#target), destination,
      buttons: [{
        type: "button", action: "rollPool", icon: "fa-solid fa-dice",
        label: destination.stressedOut ? "CORTEX.Builder.RollAnyway"
          : (destination.toBeat != null) ? game.i18n.format("CORTEX.Contest.Card.RollToBeat", { total: destination.toBeat }) : "CORTEX.Builder.Roll",
        disabled: (pool.length === 0) || (destination.stressedOut?.blocked === true)
      }]
    };
  }

  /** Keep unfinished input when a pool, token or request update replaces the body. */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState(partId, newElement, priorElement, state);
    if ( partId !== "body" ) return;
    for ( const name of ["size", "label", "difficultyLevel"] ) {
      const selector = `[name="${name}"]`;
      const prior = priorElement.querySelector(selector);
      if ( name === "difficultyLevel" && prior.value === prior.dataset.initialLevel ) continue;
      newElement.querySelector(selector).value = prior.value;
    }
  }

  /**
   * The roll this builder is aimed at, `{messageId, side, rollIndex}`, or null. Kept in the app
   * instance, not in a flag; after a reload the player clicks the card's button again.
   * @type {{messageId: string, side: string, rollIndex: number}|null}
   */
  get target() {
    return this.#target ? { ...this.#target } : null;
  }

  /** Drops the target without rendering, so the next roll is an ordinary one. */
  clearTarget() {
    if ( !this.#target ) return;
    this.#target = null;
    Hooks.callAll("cortexPrimePoolDestinationChanged");
  }

  /**
   * Aims the builder at one roll of a test or contest and renders it; openPoolBuilderFor calls this.
   * @param {{messageId: string, side: string, rollIndex: number}} target
   * @returns {Promise<void>}
   */
  async aimAt({ messageId, side, rollIndex }) {
    this.#target = { messageId, side, rollIndex };
    Hooks.callAll("cortexPrimePoolDestinationChanged");
    await poolWrites.add(() => {});
    await this.render({ force: true });
  }

  /**
   * Rolls the current pool via postPoolRoll, then empties it so the next roll starts clean
   * (Dice & Pools DP-PT1; leftover dice led to wrong rolls in play). `results`, dev/test only, skips Foundry's dice the same way postPoolRoll's own
   * param does; the click action never passes it. What the pool's traits warn of and which have
   * no defined price are worked out from the actors' data now and stored on the message
   * (ADR-029 consequences, RQ-030, ADR-047); the dice are stored without the pool's trait marks
   * (rollablePool). Once the roll is posted, each challenged statement's trait is stepped down
   * (ADR-048).
   *
   * With a target (Step 4.4 S3 proposal review), the target is checked again first: one that no
   * longer fits (the test or contest moved on, closed or is gone) is dropped with a notification,
   * and nothing is rolled. Otherwise the roll carries the target as the card's flag, is posted in
   * the "public" mode, and is spoken by the target side's actor when it has one; the target is
   * cleared afterwards. A roll that doesn't go out (empty pool, stale target, refused doom
   * spend) leaves the pool as it was.
   * @param {number[]} [results]
   * @param {string} [shownTarget] - the destination on the clicked control
   * @returns {Promise<ChatMessage|void>} nothing if the pool is empty or the target no longer fits
   */
  async rollPool(results, shownTarget = targetKey(this.#target)) {
    if ( this.#rolling ) return;
    this.#rolling = true;
    try {
      const message = await poolWrites.add(() => this.#postRoll(results, shownTarget));
      if ( this.rendered ) await this.render();
      return message;
    } finally {
      this.#rolling = false;
    }
  }

  async #postRoll(results, shownTarget) {
    if ( shownTarget !== targetKey(this.#target) ) {
      ui.notifications.warn(game.i18n.localize("CORTEX.Builder.TargetChanged"));
      return;
    }
    const pool = userPool();
    if ( pool.length === 0 ) return;
    const target = this.#target;
    const destination = rollDestination(pool, target);
    if ( destination.stale ) {
      this.#target = null;
      ui.notifications.warn(game.i18n.localize("CORTEX.Builder.TargetGone"));
      Hooks.callAll("cortexPrimePoolDestinationChanged");
      return;
    }
    if ( destination.stressedOut?.blocked ) {
      ui.notifications.warn(destination.stressedOut.text);
      return;
    }
    // Doom Pool (MOD, p. 32, rule 7): doom dice added to a contest pool leave the doom pool first.
    if ( (destination.type === "contest") && pool.some(d => d.source?.kind === DOOM_KIND) ) {
      const spent = doomSpendForContest(getDoomPool(), pool);
      if ( !spent.ok ) return void notifyDoom(spent);
      for ( const size of spent.value.spent ) {
        const result = await changeDoomPool("spend", { size });
        if ( !result.ok ) return void notifyDoom(result);
      }
    }
    const report = currentPoolReport(pool);
    const rollable = rollablePool(pool);
    const rollerKey = speakerKey(destination.speaker);
    const message = await postPoolRoll({
      pool: rollable.ok ? rollable.value : pool, results,
      warnings: [...(report?.warnings ?? []), ...traitWarnings(pool, rollerKey)], unpricedTraits: report?.unpricedTraits ?? [],
      pp: poolPp(pool, report, destination.speaker),
      speaker: destination.speaker,
      contest: target ?? undefined
    });
    if ( target && this.#target === target ) {
      this.#target = null;
      Hooks.callAll("cortexPrimePoolDestinationChanged");
    }
    await stepDownChallenges(pool);
    await game.user.setFlag(FLAG_SCOPE, FLAG_KEY, []);
    await finishWithoutHitches(message);
    return message;
  }

  /**
   * Adds one temporary trait from the store as one die whose source names it (step 4.8b), at the
   * die the store has now; the card keeps that die whatever happens to the trait later. A trait
   * already in the pool, or one no longer offered, isn't added.
   * @param {string} traitId
   * @returns {Promise<boolean>} whether it was added
   */
  async addTemporaryTrait(traitId) {
    const destination = rollDestination(this.pool, this.#target);
    const rollerKey = speakerKey(destination.speaker);
    const choice = traitChoices(rollerKey, destination.stale ? null : this.#target).find(c => c.traitId === traitId);
    if ( !choice ) return refusePoolTrait("TRAIT_NOT_OFFERED");
    if ( this.pool.some(d => poolChoiceKey(d) === traitId) ) return refusePoolTrait("TRAIT_IN_POOL");
    await this.#savePool(pool => {
      if ( pool.some(d => poolChoiceKey(d) === traitId) ) return null;
      return appendToPool(pool, [{ size: choice.size, source: { ...choice.source } }]).value;
    });
    return true;
  }

  /**
   * Adds a custom die of the chosen size and label (rule 5; any die not tied to a trait or
   * asset rating is "custom" here). Public, and the only thing #onAddDie does beyond reading
   * the form, so Quench calls the exact code path a click does.
   * @param {import("../rules/types.mjs").DieSize} size
   * @param {string} label
   * @returns {Promise<void>}
   */
  async addDie(size, label) {
    const resolvedLabel = label.trim() || game.i18n.localize("CORTEX.Builder.CustomDieDefaultLabel");
    await this.#savePool(pool => appendCustomDie(pool, size, resolvedLabel).value);
  }

  /**
   * Removes one die. Not a rule: nothing in the spec governs discarding an unrolled die.
   * @param {string} dieId
   * @returns {Promise<void>}
   */
  async removeDie(dieId) {
    await removePoolDie(dieId, this);
  }

  /**
   * Removes every die of one group: one trait's dice, or the dice of one label (groupBySource).
   * @param {string} groupKey - from poolDieGroupKey
   * @returns {Promise<void>}
   */
  async clearGroup(groupKey) {
    await this.#savePool(pool => pool.filter(d => poolDieGroupKey(d) !== groupKey));
  }

  /**
   * Doubles one die (rule 7).
   * @param {string} dieId
   * @returns {Promise<void>}
   */
  async doubleDie(dieId) {
    await this.#savePool(pool => doubleDie(pool, dieId));
  }

  /**
   * Steps one die up or down (rule 2; a d4 stepped down is removed, rule 3; a d12 stepped up
   * adds an overflow d6 carrying the same source, rule 4).
   * @param {string} dieId
   * @param {number} steps
   * @returns {Promise<void>}
   */
  async stepDie(dieId, steps) {
    await this.#savePool(pool => stepPoolDie(pool, dieId, steps));
  }

  /**
   * The difficulty helper (TC-01, TC-02): replaces the pool's difficulty dice with the level's
   * pair through setDifficultyDice, labelled with the level's name, for example "Hard difficulty".
   * @param {import("../rules/types.mjs").DifficultyLevel} level
   * @returns {Promise<void>}
   */
  async setDifficulty(level) {
    const name = game.i18n.localize(`CORTEX.Contest.DifficultyLevels.${level}`);
    const label = game.i18n.format("CORTEX.Builder.DifficultyDiceLabel", { level: name });
    await this.#savePool(pool => {
      const result = setDifficultyDice(pool, level, label);
      if ( !result.ok ) ui.notifications.warn(game.i18n.localize(`CORTEX.Contest.Errors.${result.code}`));
      return result.value;
    });
  }

  /**
   * Reads the add-die form and delegates to addDie().
   * @this {PoolBuilder}
   */
  static async #onAddDie() {
    const sizeInput = this.element.querySelector('[name="size"]');
    const labelInput = this.element.querySelector('[name="label"]');
    const label = labelInput.value;
    await this.addDie(Number(sizeInput.value), label);
    const current = this.element?.querySelector('[name="label"]');
    if ( current?.value === label ) current.value = "";
  }

  /**
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onRemoveDie(_event, target) {
    await this.removeDie(target.dataset.dieId);
  }

  /**
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onClearGroup(_event, target) {
    await this.clearGroup(target.dataset.groupKey);
  }

  /**
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onDoubleDie(_event, target) {
    await this.doubleDie(target.dataset.dieId);
  }

  /**
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onStepDie(_event, target) {
    await this.stepDie(target.dataset.dieId, Number(target.dataset.steps));
  }

  /**
   * Reads the difficulty helper's level and delegates to setDifficulty().
   * @this {PoolBuilder}
   */
  static async #onSetDifficulty() {
    await this.setDifficulty(this.element.querySelector('[name="difficultyLevel"]').value);
  }

  /**
   * Drops the target, so the next roll is an ordinary one.
   * @this {PoolBuilder}
   */
  static async #onClearTarget() {
    this.#target = null;
    Hooks.callAll("cortexPrimePoolDestinationChanged");
    await this.render();
  }

  /**
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onAddTemporaryTrait(_event, target) {
    await this.addTemporaryTrait(target.dataset.traitId);
  }

  /**
   * Adds a scene distinction of a location in the viewed scene (#101), plainly or with Hinder.
   * @this {PoolBuilder}
   * @param {PointerEvent} _event
   * @param {HTMLElement} target
   */
  static async #onAddSceneDistinction(_event, target) {
    const { actorKey, setId, traitId, option } = target.dataset;
    await this.addSceneDistinction(actorKey, setId, traitId, option || null);
  }

  /**
   * Adds one scene distinction of a location in the viewed scene to the pool, through
   * addTraitToPool (p. 116; #101). Public, so Quench calls the path a click takes.
   * @param {string} actorKey - the location's actor uuid
   * @param {string} setId
   * @param {string} traitId
   * @param {"hinder"|null} [option]
   * @returns {Promise<boolean>} whether the trait is in the pool afterwards
   */
  async addSceneDistinction(actorKey, setId, traitId, option = null) {
    const actor = actorFromKey(actorKey);
    if ( !actor ) return refusePoolTrait("ACTOR_NOT_FOUND");
    return addTraitToPool(actor, setId, traitId, option === "hinder" ? "hinder" : null, { open: true });
  }

  /**
   * @this {PoolBuilder}
   */
  static async #onRollPool() {
    const shownTarget = this.element.querySelector(".cp-builder-target").dataset.targetKey;
    await this.rollPool(undefined, shownTarget);
  }
}

/** @type {PoolBuilder|null} */
let instance = null;

/**
 * After a roll with none of its dice a hitch, or a roll the bank pays for, whose hitches are
 * opportunities, the roller's own d4 complications in it are removed at once (rule 18, RQ-050):
 * there is no hitch choice for the GM to wait for. Otherwise the GM's choice on the card removes them.
 * @param {ChatMessage|undefined} message
 * @returns {Promise<void>}
 */
async function finishWithoutHitches(message) {
  if ( !message ) return;
  const bank = message.system.pp?.payer?.kind === "bank";
  if ( !bank && message.system.rolled.some(d => d.hitch) ) return;
  const pushed = message.system.rolled.some(d => d.source?.kind === PUSHED_STRESS_KIND);
  if ( !pushed && !usedD4ComplicationIds(message.system.pool, rollerKeyOf(message)).length ) return;
  announce(await sendTraitStoreRequest("activateHitches", { messageId: message.id, allocations: [], finish: true }));
}

/**
 * Pushes one of a PC's stress types into the current user's pool (Pushing Stress, MOD, Handbook
 * p. 40): its die joins the pool, and the roll's PP lines charge the PC 1 PP for it (PUSH_STRESS).
 * The stress steps up when the GM finishes the roll's hitches. One pushed die per pool: pushing
 * another type replaces it. Needs a user who owns the PC.
 * @param {Actor} actor - the PC, a token's synthetic Actor included
 * @param {string} setId - the stress set
 * @param {string} typeId - a fixed set's definition id or an open set's entry id
 * @param {{beside?: foundry.applications.api.ApplicationV2, open?: boolean}} [options]
 * @returns {Promise<boolean>} whether the die is in the pool afterwards
 */
export async function pushStressToPool(actor, setId, typeId, { beside, open = true } = {}) {
  if ( !actor.isOwner || actor.compendium?.locked ) return refusePoolTrait("PUSH_NEEDS_OWNER");
  let config;
  try {
    config = getGameConfig();
  }
  catch( err ) {
    console.error(err);
    return refusePoolTrait("INVALID_GAME_CONFIG");
  }
  const die = pushedStressPoolDie(config, actor.system.toObject(), { setId, typeId }, actor.uuid);
  if ( !die.ok ) return refusePoolTrait(die.code);
  await changePool(pool => {
    const kept = pool.filter(d => d.source?.kind !== PUSHED_STRESS_KIND);
    return appendToPool(kept, [{ size: die.value.size, source: die.value.source }]).value;
  });
  if ( open ) await openPoolBuilder({ beside });
  else if ( instance?.rendered ) await instance.render();
  return true;
}

/**
 * Starts a recovery test (#105; pp. 37–38, 40, 41): replaces the GM's pool with the test's
 * difficulty, d8 d8 plus the die being recovered, whose source names what it recovers
 * (recoveryPoolDice), and opens the builder. The GM may add other dice, rolls it, and starts the
 * test from that roll card as usual; the test card then offers Apply recovery.
 * @param {import("../rules/recovery.mjs").RecoveryTarget} target
 * @param {number} size - the die being recovered
 * @param {string} label - what the pool and card show for it
 * @param {{beside?: foundry.applications.api.ApplicationV2}} [options]
 * @returns {Promise<boolean>} whether the pool was set
 */
export async function startRecoveryTest(target, size, label, { beside } = {}) {
  if ( !game.user.isGM ) return false;
  const dice = recoveryPoolDice(target, size, { base: game.i18n.localize("CORTEX.Builder.RecoveryDifficulty"), die: label });
  if ( !dice.ok ) return refusePoolTrait(dice.code);
  await changePool(() => appendToPool([], dice.value).value);
  // A recovery test's difficulty is a roll of its own, never one aimed at another card.
  instance?.clearTarget();
  await openPoolBuilder({ beside });
  ui.notifications.info(game.i18n.localize("CORTEX.Builder.RecoveryStarted"));
  return true;
}

/** Use the same roll path and addressed request even while the builder window is closed. */
export function rollSheetPool(shownTarget) {
  instance ??= new PoolBuilder();
  return instance.rollPool(undefined, shownTarget);
}

/** Update an addressed request when another participant changes or deletes its chat card. */
export function refreshPoolDestination(message) {
  if ( instance?.target?.messageId !== message.id ) return;
  Hooks.callAll("cortexPrimePoolDestinationChanged");
  if ( instance.rendered ) instance.render();
}

/** Remove a single die from the shared pool without opening the builder or changing its target. */
export async function removePoolDie(dieId, builder = instance) {
  await changePool(pool => pool.filter(die => die.id !== dieId));
  if ( builder?.rendered ) await builder.render();
}

/**
 * Renders the open builder again, so its scene distinctions follow the viewed scene: a token
 * placed or removed, another scene viewed, or a location's traits changed (#101).
 */
export function refreshPoolBuilder() {
  if ( instance?.rendered ) instance.render();
}

/** Opens the pool builder, bringing it to front if already open, or closes it if it is. */
export function togglePoolBuilder() {
  if ( instance?.rendered ) {
    instance.close();
    return;
  }
  instance ??= new PoolBuilder();
  instance.render({ force: true });
}

/**
 * Where to open the builder so that it doesn't cover a window: to its right if the screen has
 * room, else to its left, else wherever the builder would open anyway.
 * @param {foundry.applications.api.ApplicationV2} app
 * @returns {{left?: number, top?: number}}
 */
function positionBeside(app) {
  const { left, top, width } = app.position;
  const builderWidth = PoolBuilder.DEFAULT_OPTIONS.position.width;
  const gap = 8;
  if ( ![left, top, width].every(Number.isFinite) ) return {};
  if ( left + width + gap + builderWidth <= window.innerWidth ) return { left: left + width + gap, top };
  if ( left - gap - builderWidth >= 0 ) return { left: left - gap - builderWidth, top };
  return {};
}

/**
 * Opens the pool builder, or renders it again and brings it to front if it is open already.
 * Opened from a sheet, it opens beside that sheet, so the sheet's next button stays in reach.
 * @param {{beside?: foundry.applications.api.ApplicationV2}} [options]
 * @returns {Promise<PoolBuilder>}
 */
export async function openPoolBuilder({ beside } = {}) {
  await poolWrites.add(() => {});
  instance ??= new PoolBuilder();
  const options = { force: true };
  if ( !instance.rendered && beside?.rendered ) options.position = positionBeside(beside);
  await instance.render(options);
  instance.bringToFront();
  return instance;
}

/**
 * Opens the pool builder aimed at one roll of a test or contest: the contest card's button and
 * the start dialog call this. The builder shows a banner and "Roll to beat N"; before rolling it
 * checks the target again with expectedRoll and drops one that no longer fits, with a
 * notification, rolling nothing. A roll for a target is posted in the "public" mode with the
 * card's flag `{messageId, side, rollIndex}`, the target side's actor as speaker, and the target
 * is cleared afterwards, and the pool empties (DP-PT1).
 * @param {{messageId: string, side: string, rollIndex: number}} target
 * @returns {Promise<PoolBuilder>}
 */
export async function openPoolBuilderFor(target) {
  instance ??= new PoolBuilder();
  await instance.aimAt(target);
  return instance;
}

/**
 * Adds a trait to the current user's pool. Classic sheets also open the builder; native sheets
 * leave it behind the sheet until Review pool (ADR-049, ADR-055). The character
 * sheet's add, Hinder and challenge buttons call this. The dice and whether the option exists for
 * the trait come from traitPoolDice; a trait already in the pool is replaced by the new choice,
 * and the same choice again changes nothing (CS-D8). A challenge needs a user who can update the
 * actor, since its step-down is written after the roll (ADR-048). A refusal is shown as a
 * notification and leaves the pool as it was.
 * @param {Actor} actor - the Actor supplying the trait, including a token's synthetic Actor
 * @param {string|null} setId - null for a free trait (TS-22)
 * @param {string} traitId - a fixed set's definition id or an open set's entry id
 * @param {"hinder"|"challenge"|"hinderChallenge"|null} [option]
 * @param {{beside?: foundry.applications.api.ApplicationV2, open?: boolean, subId?: string|null}} [options]
 *   subId: add the skill's specialty with this sub-trait id instead (Specialties MOD,
 *   specialtyPoolDice); the option must then be null
 * @returns {Promise<boolean>} whether the trait is in the pool afterwards
 */
export async function addTraitToPool(actor, setId, traitId, option = null, { beside, open = true, subId = null } = {}) {
  if ( ["challenge", "hinderChallenge"].includes(option) && (!actor.isOwner || actor.compendium?.locked) ) {
    if ( !actor.testUserPermission(game.user, "OBSERVER") ) return false;
    return refusePoolTrait("CHALLENGE_NEEDS_OWNER");
  }
  let config;
  try {
    config = getGameConfig();
  }
  catch( err ) {
    console.error(err);
    if ( !actor.testUserPermission(game.user, "OBSERVER") ) return false;
    return refusePoolTrait("INVALID_GAME_CONFIG");
  }
  // A location's scene distinction is open to anyone while the location is in the viewed scene
  // (p. 116; #101); everything else needs at least Observer on the sheet.
  const sceneOnly = (subId === null) && inSceneDistinction(actor, config, setId, traitId);
  if ( !actor.testUserPermission(game.user, "OBSERVER") && !sceneOnly ) return false;
  const added = await poolWrites.add(async () => {
    // A signature asset's scene boost from opportunities (A&C rules 14 and 20; step 4.9).
    const sceneBoost = getTraitStore().sceneBoosts.find(b => (b.actorId === actor.uuid) && (b.traitId === traitId)) ?? null;
    const dice = (typeof subId === "string")
      ? specialtyPoolDice(actor.system.toObject(), config, setId, traitId, subId, { actorId: actor.id })
      : traitPoolDice(actor.system.toObject(), config, setId, traitId, { actorId: actor.id, option, sceneBoost });
    if ( !dice.ok ) return dice;
    const result = addTraitDice(userPool(), dice.value, { actorRef: actor.uuid });
    if ( result.ok && result.value.changed ) await game.user.setFlag(FLAG_SCOPE, FLAG_KEY, result.value.pool);
    return result;
  });
  if ( !added.ok ) return refusePoolTrait(added.code);
  if ( open ) await openPoolBuilder({ beside });
  else if ( instance?.rendered ) await instance.render();
  return true;
}
