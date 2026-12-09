/**
 * The pure half of the GM's handler for the temporary trait store (Decisions ADR-057, step 4.8a).
 * Every asset and complication of the world lives in one store: a revision, the traits, the scene
 * boosts of signature assets, the GM's table-visible notes by trait id, and the actions already
 * done, so a retried request gets its first answer instead of a second change. The Foundry side
 * (module/assets/) receives a request as a user query, builds the plain inputs below, calls
 * dispatchTraitStoreRequest and writes what it returns: the new store and, for an action that
 * costs plot points, one balance change. A refusal writes nothing.
 *
 * Nothing here reads a Foundry document. The handler passes in:
 * - the sender, `{userId, isGM}`, from the user the query came from (never from the request);
 * - the request as sent, `{action, actionId, revision, payload}`;
 * - the store as stored;
 * - for each actor the request names, by actor key (its UUID): whether the sender owns it, whether
 *   it holds its own plot points (a PC, P1) and its balance;
 * - for an action on a roll card, what the card holds (RollFacts), read from the card, never from
 *   the request; for an action on a test or contest card, likewise (CardFacts).
 *
 * The checks, in order, stopping at the first that fails (ADR-025):
 * 1. STORE_INVALID: the stored data doesn't pass the engine's checks.
 * 2. MALFORMED_REQUEST: the request's shape.
 * 3. A request whose actionId is already done returns that first answer, `replayed: true`, with
 *    nothing to write; ACTION_ID_REUSED when another user sent it.
 * 4. UNSUPPORTED_ACTION.
 * 5. The sender: GM_ONLY for the tracker's actions; for a player's action TRAIT_NOT_FOUND,
 *    NOT_A_CHARACTER_ASSET, ACTOR_NOT_FOUND, then NOT_YOUR_CHARACTER. For an action on a roll card,
 *    ROLL_NOT_FOUND first; activating hitches is the GM's, except that the card's owner may finish
 *    a roll with no hitch left to activate, or the bank's roll, whose hitches are opportunities (it
 *    removes the roller's used d4 complications, rule 18). For an action on a test or contest card,
 *    CARD_NOT_FOUND first; a consequence is applied by a GM, or by the winner's owner when the loser
 *    is a GMC (PA5); an asset from an effect die is made by a GM.
 * 6. STALE_REVISION: the request was made against another revision.
 * 7. The action's own checks and the engine's codes.
 * 8. The payment: a character who holds plot points pays (PP_INSUFFICIENT). No spend on a trait has
 *    a bank price (RQ-043), so for any other character a GM's action costs nothing and warns
 *    BANK_SPEND_NOT_LISTED, and anyone else's is PP_GM_ONLY. A hitch's plot point waits on the roll
 *    card until it is settled; on a card already settled it is paid at once.
 * @module rules/trait-store
 */

import {
  actThroughOption, applyComplications, applyHitches, applyOpportunities, checkTemporaryTrait, contestComplications,
  createAsset, createSessionRelationship, endScene, endSession, loseSignatureAsset, recoverSignatureAsset,
  removeUsedD4Complications, stepTemporaryTrait, temporaryTraitPoolEntry, upgradeAsset
} from "./assets.mjs";
import { changeBalance } from "./plot-points.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/**
 * The store's actions and who may send each: "gm" for the tracker, "owner" for a character's owner
 * or a GM, "roll" for activating hitches on a roll card (see the checks above).
 */
export const TRAIT_STORE_ACTIONS = Object.freeze({
  addComplication: "gm",
  addAsset: "gm",
  step: "gm",
  assign: "gm",
  setNote: "gm",
  remove: "gm",
  endScene: "gm",
  endSession: "gm",
  buyAsset: "owner",
  keepAsset: "owner",
  openAsset: "owner",
  activateHitches: "roll",
  useOpportunities: "owner",
  applyConsequence: "card",
  createEffectAsset: "gm",
  giveClue: "owner",
  actThrough: "owner",
  loseSignatureAsset: "owner",
  recoverSignatureAsset: "owner",
  createRelationship: "owner",
  borrowSignatureAsset: "owner",
  makeSignatureAsset: "gm"
});

/** The actions whose character is named by `payload.actorKey`. */
const ACTOR_KEY_ACTIONS = ["useOpportunities", "loseSignatureAsset", "recoverSignatureAsset", "createRelationship", "borrowSignatureAsset"];

/** The actions that act on a test or contest card and read it (CardFacts). */
const CARD_ACTIONS = ["applyConsequence", "createEffectAsset", "actThrough"];

/**
 * The warnings of a temporary trait in a pool that a roll card stores and shows as a nonstandard
 * selection (ADR-029). A d4 complication that goes to its holder is the card's plot point section's.
 */
export const TEMP_TRAIT_CARD_WARNINGS = Object.freeze(["ASSET_NOT_AVAILABLE", "OWN_COMPLICATION", "COMPLICATION_BEYOND_D12"]);

/** The longest table-visible note, in characters. */
export const MAX_NOTE_LENGTH = 500;

/** How many done actions the store remembers for retries. */
export const COMPLETED_ACTIONS_KEPT = 50;

const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const ID_PATTERN = /^[a-zA-Z0-9]{16}$/;

/**
 * The stored data (ADR-057).
 * @typedef {Object} TraitStore
 * @property {number} revision - raised by one on every write
 * @property {import("./assets.mjs").TemporaryTrait[]} traits
 * @property {import("./assets.mjs").SceneBoost[]} sceneBoosts
 * @property {Object<string, string>} notes - trait id to its table-visible note
 * @property {{actionId: string, userId: string, revision: number}[]} completedActions - oldest first
 */

/**
 * What the handler reads from the roll card an action names.
 * @typedef {Object} RollFacts
 * @property {import("./types.mjs").RolledDie[]} rolled
 * @property {"player"|"gm"} side - "gm" for a roll the bank pays for, whose hitches are opportunities
 * @property {boolean} hitchesDone - the GM's hitch choice for this roll is made
 * @property {boolean} settled - the roll's plot points are settled
 * @property {string[]} usedD4Ids - the d4 complications the roller put in the pool from their own
 * @property {string|null} payerKey - the actor key of the character the roll pays, or null
 * @property {boolean} senderOwnsCard - the sender may change the card
 * @property {number[]|null} [doom] - the doom pool's dice when the Doom Pool mod is on, else null
 * @property {boolean} [doomFed] - the roll's hitches already fed the doom pool (RQ-065: once per roll)
 * @property {number} [pushedSteps] - hitches already activated against the roll's pushed stress
 */

/**
 * What the handler reads from the test or contest card an action names (step 4.8c), never from the
 * request.
 * @typedef {Object} CardFacts
 * @property {"test"|"contest"} type
 * @property {{key: string, size: number, cause: string, required: boolean}[]} offered - the
 *   consequence's complications (consequenceComplications)
 * @property {string|null} holderKey - the actor key of the side that takes them: the loser, or the
 *   test's roller; null for a side with no actor
 * @property {string[]} appliedKeys - the offered keys already given
 * @property {boolean} winnerOwnedBySender - the sender owns the winning side's actor
 * @property {boolean} loserIsBank - the losing side's plot points are the bank's (a GMC, P1)
 * @property {{id: string, size: number}[]} assetEffects - the effect dice that can make an asset (effectAssetDice)
 * @property {string|null} assetHolderKey - the actor key of the side those dice belong to
 * @property {string[]} assetsMade - the effect ids that already made an asset
 * @property {{key: string, actorKey: string|null}[]} [sides] - each side and its character
 * @property {string[]} [actedThrough] - the sides that paid to act through a complication on this card
 * @property {boolean} [open] - the card still waits for a roll
 */

/**
 * What the handler knows of one actor a request names. `marked` holds the entries of the actor's
 * sets that carry a mark (ADR-058), by set id; End session needs it for every actor.
 * @typedef {{ownedBySender: boolean, holdsPlotPoints: boolean, balance: number|null,
 *   marked?: Object<string, {mark: "signatureAssets"|"sessionRelationships", entries: MarkedEntry[]}>}} StoreActorFacts
 */

/**
 * An entry of a marked set as the actor stores it.
 * @typedef {{id: string, name: string, dice: number[], lost?: object|null, sessionOnly?: boolean}} MarkedEntry
 */

/**
 * A change to an entry of an actor's marked set: the whole new entry, or null to remove it. A null
 * set names a free trait, as when a mob or boss loses a die to stress (RQ-075).
 * @typedef {{actorKey: string, setId: string|null, entryId: string, entry: MarkedEntry|null}} ActorEntryChange
 */

/**
 * One balance change a request makes. The account names the actor by its key.
 * @typedef {Object} StorePayment
 * @property {{kind: "actor", actorKey: string}} account
 * @property {number} delta
 * @property {number} balance - the balance after the change
 * @property {import("./types.mjs").PpLine} line - the first line
 * @property {import("./types.mjs").PpLine[]} lines - every line, all of one reason
 */

/** @returns {TraitStore} the store of a world that has none yet */
export function emptyTraitStore() {
  return { revision: 0, traits: [], sceneBoosts: [], notes: {}, completedActions: [] };
}

/** @returns {boolean} whether value is a plain object, not an array, class instance or null */
function isPlainObject(value) {
  if ( (value === null) || (typeof value !== "object") ) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype) || (proto === null);
}

/** @returns {boolean} whether value is a whole number of at least 0 */
function isWhole(value) {
  return Number.isInteger(value) && (value >= 0);
}

/**
 * Checks the stored data and returns a copy.
 * @param {unknown} store
 * @returns {import("./types.mjs").EngineResult<TraitStore>}
 */
export function checkTraitStore(store) {
  if ( !isPlainObject(store) || !isWhole(store.revision) || !Array.isArray(store.traits)
    || !Array.isArray(store.sceneBoosts) || !isPlainObject(store.notes) || !Array.isArray(store.completedActions) ) {
    return fail("STORE_INVALID");
  }
  const ended = endScene({ traits: store.traits, sceneBoosts: store.sceneBoosts });
  if ( !ended.ok ) return fail("STORE_INVALID");
  const traits = [];
  for ( const trait of store.traits ) traits.push(checkTemporaryTrait(trait).value);
  const notes = {};
  for ( const [id, note] of Object.entries(store.notes) ) {
    if ( !traits.some(t => t.id === id) || (typeof note !== "string") || (note.length > MAX_NOTE_LENGTH) ) {
      return fail("STORE_INVALID");
    }
    notes[id] = note;
  }
  const completedActions = [];
  for ( const done of store.completedActions ) {
    if ( !isPlainObject(done) || !ACTION_ID_PATTERN.test(done.actionId) || (typeof done.userId !== "string")
      || !isWhole(done.revision) ) return fail("STORE_INVALID");
    completedActions.push({ actionId: done.actionId, userId: done.userId, revision: done.revision });
  }
  return ok({
    revision: store.revision, traits, sceneBoosts: store.sceneBoosts.map(b => ({ ...b })), notes, completedActions
  });
}

/** @returns {boolean} whether the request has the shape every request needs */
function requestWellFormed(request) {
  return isPlainObject(request) && (typeof request.action === "string") && (typeof request.actionId === "string")
    && ACTION_ID_PATTERN.test(request.actionId) && isWhole(request.revision) && isPlainObject(request.payload);
}

/** @returns {string|null} the actor key a holder names, or null */
function holderKey(holder) {
  return (isPlainObject(holder) && (holder.kind === "actor") && (typeof holder.actorId === "string")) ? holder.actorId : null;
}

/**
 * The character a player's action is for: the holder of the new asset, or of the asset acted on.
 * @returns {import("./types.mjs").EngineResult<string>} the actor key
 */
function ownerActionActor(action, payload, store, card) {
  if ( action === "actThrough" ) {
    const side = Array.isArray(card.sides) ? card.sides.find(s => s.key === payload.side) : null;
    if ( !side ) return fail("INVALID_INPUT");
    return side.actorKey ? ok(side.actorKey) : fail("ACTOR_NOT_FOUND");
  }
  if ( ACTOR_KEY_ACTIONS.includes(action) ) {
    return (typeof payload.actorKey === "string") ? ok(payload.actorKey) : fail("ACTOR_NOT_FOUND");
  }
  if ( action === "buyAsset" ) {
    const key = holderKey(payload.holder);
    return key ? ok(key) : fail("NOT_A_CHARACTER_ASSET");
  }
  const trait = store.traits.find(t => t.id === payload.traitId);
  if ( !trait ) return fail("TRAIT_NOT_FOUND");
  const key = holderKey(trait.holder);
  return ((trait.kind === "asset") && key) ? ok(key) : fail("NOT_A_CHARACTER_ASSET");
}

/** @returns {import("./types.mjs").EngineResult<true>} ACTOR_NOT_FOUND unless every actor a holder names is known */
function holderKnown(holder, actors) {
  const key = holderKey(holder);
  return ((key === null) || isPlainObject(actors[key])) ? ok(true) : fail("ACTOR_NOT_FOUND");
}

/** @returns {import("./types.mjs").EngineResult<{traits: object[], ppLines: object[], removedIds: string[]}>} */
function changed(traits, ppLines = [], removedIds = []) {
  return ok({ traits, ppLines, removedIds });
}

/**
 * Applies one action to the traits (step 7 of the checks).
 * @returns {import("./types.mjs").EngineResult<{traits: object[], ppLines: object[], removedIds: string[],
 *   sceneBoosts?: object[], note?: {traitId: string, text: string}}>}
 */
function applyAction(action, payload, store, actors, roll, card, sender, growth) {
  const { traits } = store;
  const find = () => traits.find(t => t.id === payload.traitId);
  const replace = trait => traits.map(t => (t.id === trait.id ? trait : t));
  switch ( action ) {
    case "addComplication": {
      const known = holderKnown(payload.holder, actors);
      if ( !known.ok ) return known;
      const made = applyComplications(traits, [{
        size: payload.size, cause: "gm", target: { kind: "new", id: payload.id, name: payload.name, holder: payload.holder }
      }]);
      return made.ok ? changed(made.value.complications) : made;
    }
    case "addAsset":
    case "buyAsset": {
      const known = holderKnown(payload.holder, actors);
      if ( !known.ok ) return known;
      if ( traits.some(t => t.id === payload.id) ) return fail("DUPLICATE_TRAIT_ID");
      const input = { id: payload.id, name: payload.name, holder: payload.holder, origin: action === "addAsset" ? "gm" : "pp" };
      if ( action === "addAsset" ) {
        input.size = payload.size;
        input.keepForSession = payload.keepForSession ?? false;
      }
      const made = createAsset(input);
      return made.ok ? changed([...traits, made.value.trait], made.value.ppLines) : made;
    }
    case "giveClue": {
      const known = holderKnown(payload.holder, actors);
      if ( !known.ok ) return known;
      const given = upgradeAsset(find(), { kind: "give", holder: payload.holder });
      return given.ok ? changed(replace(given.value.trait), given.value.ppLines) : given;
    }
    case "actThrough":
      return actThrough(payload, traits, card);
    case "keepAsset":
    case "openAsset": {
      // RQ-073 B: a player pays 1 PP to keep or open an asset the GM made; the GM does it for free.
      const target = find();
      const upgraded = upgradeAsset(target, { kind: action === "keepAsset" ? "keep" : "open" },
        { free: (target?.origin === "gm") && (sender?.isGM === true) });
      return upgraded.ok ? changed(replace(upgraded.value.trait), upgraded.value.ppLines) : upgraded;
    }
    case "step": {
      const trait = find();
      if ( !trait ) return fail("TRAIT_NOT_FOUND");
      const stepped = stepTemporaryTrait(trait, payload.steps);
      if ( !stepped.ok ) return stepped;
      if ( stepped.value.removed ) return changed(traits.filter(t => t.id !== trait.id), [], [trait.id]);
      return changed(replace(stepped.value.trait));
    }
    case "assign": {
      const trait = find();
      if ( !trait ) return fail("TRAIT_NOT_FOUND");
      const known = holderKnown(payload.holder, actors);
      if ( !known.ok ) return known;
      const checked = checkTemporaryTrait({ ...trait, holder: payload.holder });
      return checked.ok ? changed(replace(checked.value)) : checked;
    }
    case "setNote": {
      if ( !find() ) return fail("TRAIT_NOT_FOUND");
      if ( (typeof payload.note !== "string") ) return fail("INVALID_INPUT");
      const text = payload.note.trim();
      if ( text.length > MAX_NOTE_LENGTH ) return fail("NOTE_TOO_LONG");
      return ok({ traits, ppLines: [], removedIds: [], note: { traitId: payload.traitId, text } });
    }
    case "remove":
      if ( !find() ) return fail("TRAIT_NOT_FOUND");
      return changed(traits.filter(t => t.id !== payload.traitId), [], [payload.traitId]);
    case "endScene":
    case "endSession": {
      const state = { traits, sceneBoosts: store.sceneBoosts };
      const ended = action === "endScene" ? endScene(state) : endSession(state);
      if ( !ended.ok ) return ended;
      const actorEntries = action === "endSession"
        ? expiringRelationships(actors).map(({ actorKey, setId, entryId }) => ({ actorKey, setId, entryId, entry: null }))
        : [];
      return ok({ traits: ended.value.traits, ppLines: [], removedIds: ended.value.removedIds, sceneBoosts: [], actorEntries });
    }
    case "loseSignatureAsset":
    case "recoverSignatureAsset": {
      const found = markedEntry(actors[payload.actorKey], payload.setId, "signatureAssets", payload.entryId);
      if ( !found.ok ) return found;
      const result = action === "loseSignatureAsset"
        ? loseSignatureAsset(found.value, { outOfAction: payload.outOfAction, steps: payload.steps })
        : recoverSignatureAsset(found.value, payload.route);
      if ( !result.ok ) return result;
      const entry = action === "loseSignatureAsset" ? result.value : result.value.entry;
      const ppLines = action === "loseSignatureAsset" ? [] : result.value.ppLines;
      return ok({
        traits, ppLines, removedIds: [],
        actorEntries: [{ actorKey: payload.actorKey, setId: payload.setId, entryId: payload.entryId, entry }]
      });
    }
    case "createRelationship": {
      const set = markedSet(actors[payload.actorKey], payload.setId, "sessionRelationships");
      if ( !set.ok ) return set;
      const made = createSessionRelationship({ id: payload.id, name: payload.name });
      if ( !made.ok ) return made;
      if ( set.value.entries.some(e => e.id === payload.id) ) return fail("DUPLICATE_TRAIT_ID");
      return ok({
        traits, ppLines: made.value.ppLines, removedIds: [],
        actorEntries: [{ actorKey: payload.actorKey, setId: payload.setId, entryId: payload.id, entry: made.value.entry }]
      });
    }
    case "borrowSignatureAsset":
      return borrowSignatureAsset(payload, traits, actors);
    case "makeSignatureAsset":
      return makeSignatureAsset(payload, traits, actors, growth);
    case "activateHitches":
      return activateHitches(payload, traits, roll);
    case "useOpportunities":
      return useOpportunities(payload, store, actors, roll);
    case "applyConsequence":
      return applyConsequence(payload, traits, actors, card);
    case "createEffectAsset":
      return createEffectAsset(payload, traits, actors, card);
    default:
      return fail("UNSUPPORTED_ACTION");
  }
}

/**
 * The GM's hitch choice for a player's roll (rules 16 to 18; RQ-045, RQ-050): applyHitches, then,
 * when the choice is finished, removeUsedD4Complications for the roller's d4 complications that are
 * still stored. HITCHES_DONE once the choice is finished. Hitches against the roll's pushed stress
 * add up in `pushedSteps`; a finished choice on a roll with pushed stress names it in
 * `pushedStress`, for the handler to step up once plus those hitches (Pushing Stress, MOD, p. 40).
 * A roll whose hitches already fed the doom pool (`doomFed`) can't feed it again (RQ-065 A).
 */
function activateHitches(payload, traits, roll) {
  if ( roll.hitchesDone ) return fail("HITCHES_DONE");
  if ( !Array.isArray(payload.allocations) || (typeof payload.finish !== "boolean") ) return fail("INVALID_INPUT");
  // One doom action per roll (RQ-065 A), also across requests.
  if ( roll.doomFed && payload.allocations.some(a => a?.target?.kind === "doom") ) return fail("DUPLICATE_TARGET");
  // Finishing with no allocations activates nothing, so it suits the GM's own roll too (its d4s).
  const hitched = payload.allocations.length
    ? applyHitches({ rolled: roll.rolled, side: roll.side, allocations: payload.allocations, complications: traits, doom: roll.doom ?? null })
    : ok({ rolled: roll.rolled.map(d => ({ ...d, source: { ...d.source } })), complications: traits, ppLines: [], changes: [], takenOut: [], pushedSteps: 0 });
  if ( !hitched.ok ) return hitched;
  let next = hitched.value.complications;
  let removedIds = [];
  if ( payload.finish ) {
    const used = [...new Set(roll.usedD4Ids)].filter(id => next.some(t => (t.id === id) && (t.kind === "complication")));
    const removed = removeUsedD4Complications(next, used);
    if ( !removed.ok ) return removed;
    next = removed.value.complications;
    removedIds = removed.value.removedIds;
  }
  // Pushing Stress (MOD, p. 40; RQ-071 A): the step-up comes with the finished choice, once.
  const pushedSteps = (Number.isInteger(roll.pushedSteps) ? roll.pushedSteps : 0) + hitched.value.pushedSteps;
  const pushed = roll.rolled.find(die => die.source?.kind === "pushedStress");
  const pushedStress = (payload.finish && pushed)
    ? { actorKey: pushed.source.actorId ?? null, typeId: pushed.source.traitId ?? null, hitches: pushedSteps } : null;
  return ok({
    traits: next, ppLines: hitched.value.ppLines, removedIds, changes: hitched.value.changes, takenOut: hitched.value.takenOut,
    roll: { rolled: hitched.value.rolled, hitchesDone: payload.finish, pending: !roll.settled, pushedSteps, pushedStress },
    ...(hitched.value.doom ? { doom: hitched.value.doom } : {})
  });
}

/**
 * Turns a character's asset into a signature asset (RQ-077 A: an asset lasts past the session only
 * this way, and only through a growth mod: Session Records p. 82, Growth p. 83, Milestones
 * pp. 84-85, all MOD). The asset leaves the store, and an entry with its name and the die the GM
 * chose joins the holder's signature-asset set. The mods rate and price the new signature asset
 * differently, so the die is the GM's choice and its cost is kept by hand.
 *
 * Check order: GROWTH_MOD_OFF; TRAIT_NOT_FOUND; NOT_A_CHARACTER_ASSET (a complication, or an asset
 * no character holds); the holder's set (ACTOR_NOT_FOUND, SET_NOT_MARKED); INVALID_INPUT (the new
 * entry's id); INVALID_DIE_SIZE; DUPLICATE_TRAIT_ID.
 * @param {{traitId: string, setId: string, id: string, size: number}} payload
 * @returns {import("./types.mjs").EngineResult<{traits: object[], ppLines: [], removedIds: string[],
 *   actorEntries: ActorEntryChange[]}>}
 */
function makeSignatureAsset(payload, traits, actors, growth) {
  if ( growth !== true ) return fail("GROWTH_MOD_OFF");
  const trait = traits.find(t => t.id === payload.traitId);
  if ( !trait ) return fail("TRAIT_NOT_FOUND");
  const actorKey = holderKey(trait.holder);
  if ( (trait.kind !== "asset") || !actorKey ) return fail("NOT_A_CHARACTER_ASSET");
  const set = markedSet(actors[actorKey], payload.setId, "signatureAssets");
  if ( !set.ok ) return set;
  if ( (typeof payload.id !== "string") || !ID_PATTERN.test(payload.id) ) return fail("INVALID_INPUT");
  if ( !DIE_SIZES.includes(payload.size) ) return fail("INVALID_DIE_SIZE");
  if ( set.value.entries.some(e => e.id === payload.id) ) return fail("DUPLICATE_TRAIT_ID");
  const entry = { id: payload.id, defId: null, name: trait.name, dice: [payload.size], sfx: [] };
  return ok({
    traits: traits.filter(t => t.id !== trait.id), ppLines: [], removedIds: [trait.id],
    actorEntries: [{ actorKey, setId: payload.setId, entryId: payload.id, entry }]
  });
}

/**
 * The set of an actor that carries the mark (ADR-058): SET_NOT_MARKED for a set the actor doesn't
 * have, or with another mark. ACTOR_NOT_FOUND when nothing is known of the actor.
 * @returns {import("./types.mjs").EngineResult<{mark: string, entries: MarkedEntry[]}>}
 */
function markedSet(facts, setId, mark) {
  if ( !isPlainObject(facts) ) return fail("ACTOR_NOT_FOUND");
  const set = isPlainObject(facts.marked) && (typeof setId === "string") && Object.hasOwn(facts.marked, setId)
    ? facts.marked[setId] : null;
  if ( !isPlainObject(set) || (set.mark !== mark) ) return fail("SET_NOT_MARKED");
  if ( !Array.isArray(set.entries) || !set.entries.every(isPlainObject) ) return fail("INVALID_INPUT");
  return ok(set);
}

/** @returns {import("./types.mjs").EngineResult<MarkedEntry>} an entry of a marked set, TRAIT_NOT_FOUND when absent */
function markedEntry(facts, setId, mark, entryId) {
  const set = markedSet(facts, setId, mark);
  if ( !set.ok ) return set;
  const entry = set.value.entries.find(e => e.id === entryId);
  return entry ? ok(entry) : fail("TRAIT_NOT_FOUND");
}

/**
 * The relationships bought for the session that End session removes (rule 15), from every actor
 * the handler passed, in the order given.
 * @param {Object<string, StoreActorFacts>} actors
 * @returns {{actorKey: string, setId: string, entryId: string, name: string}[]}
 */
function expiringRelationships(actors) {
  const out = [];
  for ( const [actorKey, facts] of Object.entries(actors) ) {
    if ( !isPlainObject(facts?.marked) ) continue;
    for ( const [setId, set] of Object.entries(facts.marked) ) {
      if ( !isPlainObject(set) || (set.mark !== "sessionRelationships") || !Array.isArray(set.entries) ) continue;
      for ( const entry of set.entries ) {
        if ( isPlainObject(entry) && (entry.sessionOnly === true) ) out.push({ actorKey, setId, entryId: entry.id, name: entry.name });
      }
    }
  }
  return out;
}

/**
 * Another character's signature asset used as an ordinary d6 asset for 1 PP (rule 13): origin
 * "borrowed", held by the borrower, its name the payload's or the signature asset's. The owner's
 * entry doesn't change.
 */
function borrowSignatureAsset(payload, traits, actors) {
  const from = payload.from;
  if ( !isPlainObject(from) || (typeof from.actorKey !== "string") ) return fail("INVALID_INPUT");
  if ( from.actorKey === payload.actorKey ) return fail("SAME_HOLDER");
  const found = markedEntry(actors[from.actorKey], from.setId, "signatureAssets", from.entryId);
  if ( !found.ok ) return found;
  if ( traits.some(t => t.id === payload.id) ) return fail("DUPLICATE_TRAIT_ID");
  const made = createAsset({
    id: payload.id, name: payload.name ?? found.value.name, holder: { kind: "actor", actorId: payload.actorKey },
    origin: "borrowed", borrowedFrom: { actorId: from.actorKey, traitId: found.value.id }
  });
  return made.ok ? changed([...traits, made.value.trait], made.value.ppLines) : made;
}

/**
 * A player uses opportunities from the GM's roll on temporary traits or signature assets (rules 14,
 * 19 and 20; RQ-046, RQ-047). A signature target's name and dice are read from its character's
 * marked set, never from the request: TRAIT_NOT_FOUND when it isn't a signature asset there.
 */
function useOpportunities(payload, store, actors, roll) {
  if ( !Array.isArray(payload.uses) ) return fail("INVALID_INPUT");
  const uses = [];
  for ( const use of payload.uses ) {
    if ( !isPlainObject(use) || !isPlainObject(use.target) || (use.target.kind !== "signature") ) {
      uses.push(use);
      continue;
    }
    const entry = signatureEntry(actors[use.target.actorId], use.target.traitId);
    if ( !entry ) return fail("TRAIT_NOT_FOUND");
    uses.push({ ...use, target: { kind: "signature", actorId: use.target.actorId, traitId: entry.id, label: entry.name, dice: entry.dice } });
  }
  const used = applyOpportunities({
    rolled: roll.rolled, side: roll.side, uses, traits: store.traits, sceneBoosts: store.sceneBoosts
  });
  if ( !used.ok ) return used;
  return ok({
    traits: used.value.traits, ppLines: used.value.ppLines, removedIds: used.value.removedIds,
    sceneBoosts: used.value.sceneBoosts, changes: used.value.changes, takenOut: [],
    roll: { rolled: used.value.rolled }
  });
}

/** @returns {MarkedEntry|null} the actor's signature asset with that id, from any set marked for them */
function signatureEntry(facts, entryId) {
  if ( !isPlainObject(facts?.marked) ) return null;
  for ( const set of Object.values(facts.marked) ) {
    if ( !isPlainObject(set) || (set.mark !== "signatureAssets") || !Array.isArray(set.entries) ) continue;
    const entry = set.entries.find(e => isPlainObject(e) && (e.id === entryId));
    if ( entry ) return entry;
  }
  return null;
}

/**
 * Gives the consequence's complications to the side that takes them (rules 21 to 24; PA5): each
 * offered complication once, as a new one or a step-up of one that side has, new by default on the
 * card. The required ones still open (a lost contest's, a stay-in's) go together; the failed test's
 * d6 is the GM's choice. The card keeps the keys given, so a stay-in recorded later adds only its own.
 * With Stress on, the GM may give any of them as stress of one of the side's stress types instead
 * (RQ-070 reading C): those come back as `stressHits` for the handler, which writes them with the
 * rest or refuses the whole request. A failed test's harm (HARM_CAUSE) is stress only (RQ-074 A).
 */
function applyConsequence(payload, traits, actors, card) {
  if ( card.closed === true ) return fail("CARD_CLOSED");
  if ( !Array.isArray(payload.items) ) return fail("INVALID_INPUT");
  if ( payload.items.some(item => isPlainObject(item) && card.appliedKeys.includes(item.key)) ) return fail("CONSEQUENCE_APPLIED");
  const open = card.offered.filter(o => !card.appliedKeys.includes(o.key));
  if ( !open.length ) return fail("NOTHING_TO_APPLY");
  const keys = new Set();
  for ( const item of payload.items ) {
    if ( !isPlainObject(item) || keys.has(item.key) || !open.some(o => o.key === item.key) ) return fail("INVALID_INPUT");
    keys.add(item.key);
  }
  if ( !keys.size ) return fail("NOTHING_TO_APPLY");
  if ( open.some(o => o.required && !keys.has(o.key)) ) return fail("CONSEQUENCE_INCOMPLETE");
  const holder = card.holderKey ? { kind: "actor", actorId: card.holderKey } : { kind: "unassigned" };
  const known = holderKnown(holder, actors);
  if ( !known.ok ) return known;
  const items = [];
  const stressHits = [];
  for ( const item of payload.items ) {
    const offer = card.offered.find(o => o.key === item.key);
    const target = item.target;
    if ( !isPlainObject(target) ) return fail("INVALID_INPUT");
    if ( target.kind === "stress" ) {
      // Stress (MOD, p. 39; RQ-070 reading C): the GM gives the harm as stress of the offered size.
      if ( !card.holderKey ) return fail("STRESS_NEEDS_PC");
      if ( (typeof target.setId !== "string") || (typeof target.typeId !== "string") ) return fail("INVALID_INPUT");
      stressHits.push({ key: item.key, actorKey: card.holderKey, setId: target.setId, typeId: target.typeId, incoming: offer.size });
    }
    else if ( offer.cause === HARM_CAUSE ) return fail("HARM_NEEDS_STRESS");
    else if ( target.kind === "existing" ) {
      const existing = traits.find(t => t.id === target.traitId);
      if ( existing && ((card.holderKey === null) || (holderKey(existing.holder) !== card.holderKey)) ) {
        return fail("NOT_HOLDERS_COMPLICATION");
      }
      items.push({ size: offer.size, cause: offer.cause, target: { kind: "existing", traitId: target.traitId } });
    }
    else items.push({ size: offer.size, cause: offer.cause, target: { kind: target.kind, id: target.id, name: target.name, holder } });
  }
  const applied = items.length ? applyComplications(traits, items) : ok({ complications: traits, changes: [], takenOut: [] });
  if ( !applied.ok ) return applied;
  return ok({
    traits: applied.value.complications, ppLines: [], removedIds: [], changes: applied.value.changes,
    takenOut: applied.value.takenOut, card: { consequenceKeys: [...card.appliedKeys, ...keys] }, stressHits
  });
}

/**
 * Makes an asset from an effect die of the card for the side it belongs to (rules 5 and 7; AC-06,
 * AC-07, AC-09): a successful test's die, origin "effect" or "clue" and the GM's cap, or a contest
 * winner's die not used against the loser, origin "effect". Each die makes one asset. No lines.
 */
function createEffectAsset(payload, traits, actors, card) {
  if ( card.closed === true ) return fail("CARD_CLOSED");
  const origins = card.type === "test" ? ["effect", "clue"] : ["effect"];
  if ( !origins.includes(payload.origin) || (typeof payload.effectId !== "string") ) return fail("INVALID_INPUT");
  if ( !card.assetHolderKey ) return fail("ACTOR_NOT_FOUND");
  if ( card.assetsMade.includes(payload.effectId) ) return fail("EFFECT_DIE_USED");
  const effect = card.assetEffects.find(e => e.id === payload.effectId);
  if ( !effect ) return fail("EFFECT_DIE_NOT_FOUND");
  const holder = { kind: "actor", actorId: card.assetHolderKey };
  const known = holderKnown(holder, actors);
  if ( !known.ok ) return known;
  if ( traits.some(t => t.id === payload.id) ) return fail("DUPLICATE_TRAIT_ID");
  const input = { id: payload.id, name: payload.name, holder, origin: payload.origin, size: effect.size };
  if ( payload.cap !== undefined ) input.cap = payload.cap;
  const made = createAsset(input);
  if ( !made.ok ) return made;
  return ok({
    traits: [...traits, made.value.trait], ppLines: made.value.ppLines, removedIds: [], card: { assetEffect: effect.id }
  });
}

/**
 * A side whose character is taken out by a complication past d12 acts in this test or contest
 * anyway, keeping one result, for 1 PP (rule 26; PA6). The card records the side; the traits don't
 * change.
 */
function actThrough(payload, traits, card) {
  if ( card.open !== true ) return fail("CARD_CLOSED");
  if ( (card.actedThrough ?? []).includes(payload.side) ) return fail("ALREADY_ACTING_THROUGH");
  const side = card.sides.find(s => s.key === payload.side);
  const option = actThroughOption(traits, side.actorKey);
  if ( !option.ok ) return option;
  return ok({ traits, ppLines: [option.value.ppLine], removedIds: [], card: { actThroughSide: side.key } });
}

/**
 * Who pays an action's lines (P1, P9; RQ-043): the character's own balance when it holds plot
 * points. No trait spend has a bank price, so for any other character a GM pays nothing and gets
 * the warning BANK_SPEND_NOT_LISTED; anyone else is refused.
 * @returns {import("./types.mjs").EngineResult<{payment: StorePayment|null, warnings: string[]}>}
 */
function payment(lines, actorKey, actors, sender) {
  if ( !lines.length ) return ok({ payment: null, warnings: [] });
  const facts = actorKey ? actors[actorKey] : null;
  if ( facts?.holdsPlotPoints !== true ) {
    if ( !sender.isGM ) return fail("PP_GM_ONLY");
    return ok({ payment: null, warnings: lines.some(l => l.direction === "spend") ? ["BANK_SPEND_NOT_LISTED"] : [] });
  }
  const delta = lines.reduce((sum, l) => sum + ((l.direction === "spend") ? -l.amount : l.amount), 0);
  const result = changeBalance(facts.balance, delta);
  if ( !result.ok ) return result;
  const copies = lines.map(l => ({ ...l }));
  return ok({
    payment: { account: { kind: "actor", actorKey }, delta, balance: result.value.balance, line: copies[0], lines: copies },
    warnings: []
  });
}

/**
 * Checks and applies one store request (ADR-057). On success the value holds the store to write
 * (revision raised, the action remembered) and the balance change to make with it, if any.
 * For an action on a roll card the value also holds `roll`: the card's dice after the action, the
 * plot point lines to add to it while they wait for its settlement (`pendingLines`), and whether
 * the hitch choice is finished. `changes` and `takenOut` are the engine's.
 * @param {{sender: {userId: string, isGM: boolean}, request: unknown, store: unknown,
 *   actors?: Object<string, StoreActorFacts>, roll?: RollFacts|null, card?: CardFacts|null,
 *   growth?: boolean}} input - `growth`: whether a growth mod is on (growthModOn)
 * @returns {import("./types.mjs").EngineResult<{store: TraitStore, payment: StorePayment|null, removedIds: string[],
 *   replayed: boolean, warnings: string[], changes: object[], takenOut: string[],
 *   roll: {rolled: object[], pendingLines: object[], hitchesDone?: boolean, pushedSteps?: number,
 *   pushedStress?: {actorKey: string|null, typeId: string|null, hitches: number}}|null,
 *   card: {consequenceKeys?: string[], assetEffect?: string, actThroughSide?: string}|null,
 *   actorEntries: ActorEntryChange[], stressHits: {key: string, actorKey: string, setId: string, typeId: string,
 *   incoming: number}[]}>} `card` is the mark to write on the test or contest card an action named;
 *   `actorEntries` the entries of actors' marked sets to write (ADR-058); `stressHits` the stress a
 *   consequence gives instead of complications, for the handler to apply (RQ-070)
 */
export function dispatchTraitStoreRequest({ sender, request, store, actors = {}, roll = null, card = null, growth = false } = {}) {
  const checkedStore = checkTraitStore(store);
  if ( !checkedStore.ok ) return checkedStore;
  const current = checkedStore.value;
  if ( !isPlainObject(sender) || (typeof sender.userId !== "string") || !requestWellFormed(request)
    || !isPlainObject(actors) ) return fail("MALFORMED_REQUEST");

  const done = current.completedActions.find(a => a.actionId === request.actionId);
  if ( done ) {
    if ( done.userId !== sender.userId ) return fail("ACTION_ID_REUSED");
    return ok({
      store: current, payment: null, removedIds: [], replayed: true, warnings: [], changes: [], takenOut: [], roll: null, card: null,
      actorEntries: [], doom: null, stressHits: []
    });
  }

  const who = TRAIT_STORE_ACTIONS[request.action];
  if ( !Object.hasOwn(TRAIT_STORE_ACTIONS, request.action) ) return fail("UNSUPPORTED_ACTION");
  const isGM = sender.isGM === true;
  let actorKey = null;
  const onRoll = ["activateHitches", "useOpportunities"].includes(request.action);
  if ( onRoll && !isPlainObject(roll) ) return fail("ROLL_NOT_FOUND");
  if ( CARD_ACTIONS.includes(request.action) && !isPlainObject(card) ) return fail("CARD_NOT_FOUND");
  if ( who === "gm" ) {
    if ( !isGM ) return fail("GM_ONLY");
  }
  else if ( who === "roll" ) {
    if ( !isGM && !ownerMayFinish(request.payload, roll) ) return fail("GM_ONLY");
  }
  else if ( who === "card" ) {
    const winnerApplies = (card.type === "contest") && (card.winnerOwnedBySender === true) && (card.loserIsBank === true);
    if ( !isGM && !winnerApplies ) return fail("GM_ONLY");
  }
  else {
    const actor = ownerActionActor(request.action, request.payload, current, card);
    if ( !actor.ok ) return actor;
    actorKey = actor.value;
    const facts = actors[actorKey];
    if ( !isPlainObject(facts) ) return fail("ACTOR_NOT_FOUND");
    if ( !isGM && (facts.ownedBySender !== true) ) return fail("NOT_YOUR_CHARACTER");
  }
  if ( request.revision !== current.revision ) return fail("STALE_REVISION");

  const applied = applyAction(request.action, request.payload, current, actors, roll, card, sender, growth);
  if ( !applied.ok ) return applied;
  const pending = applied.value.roll?.pending === true;
  const payer = (request.action === "activateHitches") ? roll.payerKey : actorKey;
  const paid = pending ? ok({ payment: null, warnings: [] }) : payment(applied.value.ppLines, payer, actors, { isGM });
  if ( !paid.ok ) return paid;

  const { removedIds } = applied.value;
  const notes = Object.fromEntries(Object.entries(current.notes).filter(([id]) => !removedIds.includes(id)));
  if ( applied.value.note ) {
    if ( applied.value.note.text ) notes[applied.value.note.traitId] = applied.value.note.text;
    else delete notes[applied.value.note.traitId];
  }
  const revision = current.revision + 1;
  const completedActions = [...current.completedActions, { actionId: request.actionId, userId: sender.userId, revision }]
    .slice(-COMPLETED_ACTIONS_KEPT);
  return ok({
    store: {
      revision,
      traits: applied.value.traits,
      sceneBoosts: applied.value.sceneBoosts ?? current.sceneBoosts,
      notes,
      completedActions
    },
    payment: paid.value.payment,
    removedIds,
    replayed: false,
    warnings: paid.value.warnings,
    changes: applied.value.changes ?? [],
    takenOut: applied.value.takenOut ?? [],
    roll: applied.value.roll ? {
      rolled: applied.value.roll.rolled,
      pendingLines: pending ? applied.value.ppLines.map(l => ({ ...l })) : [],
      ...(applied.value.roll.hitchesDone === undefined ? {} : { hitchesDone: applied.value.roll.hitchesDone }),
      ...(applied.value.roll.pushedSteps === undefined ? {} : { pushedSteps: applied.value.roll.pushedSteps }),
      ...(applied.value.roll.pushedStress ? { pushedStress: { ...applied.value.roll.pushedStress } } : {})
    } : null,
    card: applied.value.card ?? null,
    actorEntries: applied.value.actorEntries ?? [],
    doom: applied.value.doom ?? null,
    stressHits: applied.value.stressHits ?? []
  });
}

/** @returns {boolean} whether a card's owner may finish its hitch choice: no allocations, none left to activate */
function ownerMayFinish(payload, roll) {
  return (roll.senderOwnsCard === true) && (payload.finish === true) && Array.isArray(payload.allocations)
    && (payload.allocations.length === 0) && Array.isArray(roll.rolled)
    && ((roll.side === "gm") || !roll.rolled.some(die => die.hitch && (die.state !== "hitch-activated")));
}

/**
 * What End scene or End session would do, for the GM's preview (PA2): the traits that end, the
 * complications that stay for review, and whether scene boosts reset.
 * At the end of a session it also lists the relationships bought for the session (rule 15) of the
 * actors given.
 * @param {unknown} store
 * @param {"scene"|"session"} period
 * @param {Object<string, StoreActorFacts>} [actors]
 * @returns {import("./types.mjs").EngineResult<{removedIds: string[], reviewIds: string[], boostsReset: number,
 *   expiringRelationships: {actorKey: string, setId: string, entryId: string, name: string}[]}>}
 */
export function previewEnd(store, period, actors = {}) {
  const checked = checkTraitStore(store);
  if ( !checked.ok ) return checked;
  if ( !["scene", "session"].includes(period) ) return fail("INVALID_INPUT");
  const state = { traits: checked.value.traits, sceneBoosts: checked.value.sceneBoosts };
  const ended = period === "scene" ? endScene(state) : endSession(state);
  if ( !ended.ok ) return ended;
  if ( !isPlainObject(actors) ) return fail("INVALID_INPUT");
  return ok({
    removedIds: ended.value.removedIds, reviewIds: ended.value.reviewIds, boostsReset: checked.value.sceneBoosts.length,
    expiringRelationships: period === "session" ? expiringRelationships(actors) : []
  });
}

/**
 * The GM tracker's groups (ADR-057): characters by holder in the order given, the scene, the
 * unassigned, and traits whose character is no longer in the world. Traits keep store order.
 * @param {unknown} store
 * @param {{actorKey: string, name: string}[]} known - the actors in the world, in display order
 * @returns {import("./types.mjs").EngineResult<{characters: {actorKey: string, name: string, traits: object[]}[],
 *   scene: object[], unassigned: object[], orphaned: object[]}>} each trait with its note
 */
export function trackerGroups(store, known) {
  const checked = checkTraitStore(store);
  if ( !checked.ok ) return checked;
  if ( !Array.isArray(known) || !known.every(k => isPlainObject(k) && (typeof k.actorKey === "string")) ) {
    return fail("INVALID_INPUT");
  }
  const withNote = t => ({ ...t, note: checked.value.notes[t.id] ?? "" });
  const traits = checked.value.traits.map(withNote);
  const keys = new Set(known.map(k => k.actorKey));
  return ok({
    characters: known.map(k => ({
      actorKey: k.actorKey, name: k.name, traits: traits.filter(t => t.holder.actorId === k.actorKey)
    })).filter(group => group.traits.length > 0),
    scene: traits.filter(t => t.holder.kind === "scene"),
    unassigned: traits.filter(t => t.holder.kind === "unassigned"),
    orphaned: traits.filter(t => (t.holder.kind === "actor") && !keys.has(t.holder.actorId))
  });
}

/** @returns {boolean} whether value is a trait id in the 16-character format */
export function isTraitId(value) {
  return (typeof value === "string") && ID_PATTERN.test(value);
}

/**
 * The temporary traits the pool builder offers a roller (step 4.8b): the roller's own traits, the
 * scene's, other characters' open assets, other characters' complications and the unassigned
 * complications, each with temporaryTraitPoolEntry's die and warnings. Another character's asset
 * that isn't open, and an unassigned asset, aren't offered. Groups and traits keep store order.
 * @param {unknown} store
 * @param {string|null} rollerKey - the rolling character's actor key, or null
 * @returns {import("./types.mjs").EngineResult<{group: "own"|"scene"|"open"|"complications",
 *   traitId: string, name: string, kind: string, size: number, source: object, warnings: string[],
 *   d4Gain: boolean, inPool?: boolean}[]>}
 */
export function poolTraitChoices(store, rollerKey) {
  const checked = checkTraitStore(store);
  if ( !checked.ok ) return checked;
  if ( (rollerKey !== null) && (typeof rollerKey !== "string") ) return fail("INVALID_INPUT");
  const groupOf = t => {
    const holderKey = t.holder.kind === "actor" ? t.holder.actorId : null;
    if ( (holderKey !== null) && (holderKey === rollerKey) ) return "own";
    if ( t.holder.kind === "scene" ) return "scene";
    if ( t.kind === "complication" ) return "complications";
    if ( (holderKey !== null) && (t.access === "open") ) return "open";
    return null;
  };
  const order = ["own", "scene", "open", "complications"];
  const choices = [];
  for ( const group of order ) {
    for ( const trait of checked.value.traits.filter(t => groupOf(t) === group) ) {
      const entry = temporaryTraitPoolEntry(trait, { rollerActorId: rollerKey });
      if ( !entry.ok ) return entry;
      choices.push({
        group, traitId: trait.id, name: trait.name, kind: trait.kind, size: entry.value.size,
        source: entry.value.source, warnings: entry.value.warnings, d4Gain: entry.value.ppGained === 1
      });
    }
  }
  return ok(choices);
}

/**
 * The d4 complications a roller put in a pool from their own (rule 18): the trait ids of the
 * pool's complication dice of size 4 whose holder is the roller, each once, in pool order.
 * @param {{size: number, source: {kind?: string, actorId?: string, traitId?: string}}[]} pool
 * @param {string|null} rollerKey
 * @returns {string[]}
 */
export function usedD4ComplicationIds(pool, rollerKey) {
  if ( !Array.isArray(pool) || (typeof rollerKey !== "string") ) return [];
  const ids = pool.filter(d => isPlainObject(d?.source) && (d.source.kind === "complication") && (d.size === 4)
    && (d.source.actorId === rollerKey) && (typeof d.source.traitId === "string")).map(d => d.source.traitId);
  return [...new Set(ids)];
}

/** The cause of a successful test's consequence for the setter, and the prefix of its keys. */
export const SUCCESS_CAUSE = "successfulTest";

/**
 * The cause of a failed test's harm with Stress on, and the prefix of its key: stress at the
 * opposition's effect die (RQ-074 A). It can only be given as stress.
 */
export const HARM_CAUSE = "failedTestHarm";

/**
 * The complications a test or contest card gives as its consequence (rules 21 to 23), each keyed by
 * its cause and effect die so the card can record which were given: a lost contest's through contestComplications (required); a test's stay-in complications
 * (required); a failed test with no stay-in, the GM's optional d6 (rule 21). A stay-in after a
 * failed test replaces the d6: the card offers one consequence for one failure, and the GM adds
 * anything more in the tracker. A successful test against a character who can take stress offers,
 * for each of its effect dice (`against`), stress or a complication of that size for the setter
 * (p. 18; RQ-075 A), at the GM's choice; an effect die that already made an asset isn't passed.
 * A failed test with no stay-in whose roller can take stress (Stress, MOD) also offers, before the
 * d6, the harm at the opposition's effect die (`harm`), given only as stress and whatever the
 * stakes (RQ-074 A). The d6 stays a separate option for a hindrance that isn't harm.
 * @param {{type: "contest", consequence: import("./types.mjs").Consequence, stayedIn: boolean}
 *   | {type: "test", success: boolean, stayIn: {size: number}[]|null, against?: {id: string, size: number}[],
 *     harm?: {id: string, size: number}|null}} input
 * @returns {import("./types.mjs").EngineResult<{key: string, size: number, cause: string, required: boolean}[]>}
 */
export function consequenceComplications(input) {
  if ( !isPlainObject(input) ) return fail("INVALID_INPUT");
  let list;
  if ( input.type === "contest" ) {
    const given = contestComplications(input.consequence, { stayedIn: input.stayedIn === true });
    if ( !given.ok ) return given;
    list = given.value.map(c => ({ key: `${c.cause}:${c.effectId}`, size: c.size, cause: c.cause, required: true }));
  }
  else if ( input.type === "test" ) {
    if ( typeof input.success !== "boolean" ) return fail("INVALID_INPUT");
    if ( input.success ) {
      list = (Array.isArray(input.against) ? input.against : []).filter(e => isPlainObject(e) && DIE_SIZES.includes(e.size))
        .map(e => ({ key: `${SUCCESS_CAUSE}:${e.id}`, size: e.size, cause: SUCCESS_CAUSE, required: false }));
    }
    else if ( Array.isArray(input.stayIn) ) {
      list = input.stayIn.map((c, i) => ({ key: `stayIn:${c.effectId ?? i}`, size: c.size, cause: "stayIn", required: true }));
    }
    else {
      list = [{ key: "failedTest", size: 6, cause: "failedTest", required: false }];
      const harm = input.harm;
      if ( isPlainObject(harm) && (typeof harm.id === "string") && DIE_SIZES.includes(harm.size) ) {
        list.unshift({ key: `${HARM_CAUSE}:${harm.id}`, size: harm.size, cause: HARM_CAUSE, required: false });
      }
    }
  }
  else return fail("INVALID_INPUT");
  return ok(list);
}

/**
 * The effect dice of a card that can make an asset (rule 5; RQ-011 c): a successful test's, and a
 * won contest's winner dice that weren't used against the loser, once the winner has picked. A die
 * whose overflow took the loser out counts as used. Giving in and declining offer none.
 * @param {{type: "test", success: boolean, effects: {id: string, size: number}[]}
 *   | {type: "contest", consequence: import("./types.mjs").Consequence|null, usedAgainstLoser: string[]|null}} input
 * @returns {{id: string, size: number}[]}
 */
export function effectAssetDice(input) {
  if ( !isPlainObject(input) ) return [];
  if ( input.type === "test" ) {
    return (input.success === true) && Array.isArray(input.effects) ? input.effects.map(({ id, size }) => ({ id, size })) : [];
  }
  const { consequence, usedAgainstLoser } = input;
  if ( (input.type !== "contest") || !isPlainObject(consequence) || (consequence.ending !== "won")
    || !Array.isArray(usedAgainstLoser) ) return [];
  const used = new Set([...usedAgainstLoser, ...(consequence.avoidWithPP ?? []).map(a => a.effectId)]);
  return consequence.winnerEffects.filter(e => !used.has(e.id)).map(({ id, size }) => ({ id, size }));
}
