/**
 * The temporary trait store in Foundry (Decisions ADR-057, step 4.8a). Every asset and complication
 * of the world is one world setting, written only by the active GM: a user sends a request as a
 * user query (ADR-027), the GM's client checks it with the pure dispatchTraitStoreRequest and writes
 * what it returns. Requests run one at a time, each against the revision it was made for. An action
 * that costs plot points writes the store, the balance and the ledger entry in one
 * foundry.documents.modifyBatch call, so a refused write changes none of them; an action on a roll
 * card (hitches, opportunities; step 4.8b) or on a test or contest card (consequence complications
 * and assets from effect dice; step 4.8c) writes that card's mark in the same batch. A retried action
 * (same action id) gets its first answer back and writes nothing. Nothing here decides an outcome.
 *
 * Foundry 14.369 facts this relies on (read from the install, 2026-11-24):
 * - modifyBatch (client/documents/_module.mjs, client/data/client-backend.mjs) dry-runs every
 *   operation on the client and the server before writing, so validation and permission failures
 *   write nothing; it reports server errors as notifications and leaves failed results out of what
 *   it returns, so the caller checks the result's shape.
 * - A world setting is a Setting document keyed "<namespace>.<key>" whose value is a JSON string
 *   (client/helpers/client-settings.mjs #setWorld); only a user with SETTINGS_MODIFY writes it.
 * @module assets/trait-store
 */

import TraitStoreData, { TRAIT_STORE_SCHEMA_VERSION } from "../data/settings/temporary-traits.mjs";
import { dispatchTraitStoreRequest, emptyTraitStore, usedD4ComplicationIds } from "../rules/trait-store.mjs";
import { holdsPlotPoints, ledgerEntryData, readAccount, rollAccount } from "../plot-points/accounts.mjs";
import { ACT_THROUGH_FLAG, ASSET_EFFECTS_FLAG, CONSEQUENCE_FLAG, cardTraitFacts } from "./card-traits.mjs";
import { TRAIT_SET_MARKS, markedTraitSets } from "../rules/game-config.mjs";
import { actorLayout } from "../rules/actor-layout.mjs";
import { getGameConfig, queueWorldChange, settingOperation, writeCompleteBatch } from "../config/world-settings.mjs";
import { growthModOn, modEnabled } from "../rules/mods.mjs";
import { DOOM_POOL_SETTING, doomText, getDoomPool } from "../plot-points/doom-pool.mjs";
import { pushStressChanges, stressSetOfType, takeStressChanges } from "../rules/stress.mjs";

const SYSTEM_ID = "cortex-prime";

/** The key of the store setting. */
export const TRAIT_STORE_SETTING = "temporaryTraits";

/** The query name, registered in `CONFIG.queries`. */
export const TRAIT_STORE_QUERY = "cortex-prime.traitStore";

/** How long a sender waits for the GM's answer, in milliseconds. */
const QUERY_TIMEOUT = 15000;

/** @returns {{ok: false, code: string}} */
function fail(code) {
  return { ok: false, code };
}

/** @returns {object} the stored data of an empty store */
function emptySource() {
  return { schemaVersion: TRAIT_STORE_SCHEMA_VERSION, ...emptyTraitStore() };
}

/** Registers the setting and the GM's query handler; called from the `init` hook. */
export function registerTraitStore() {
  game.settings.register(SYSTEM_ID, TRAIT_STORE_SETTING, {
    name: "CORTEX.Assets.Store",
    scope: "world",
    config: false,
    type: TraitStoreData,
    default: emptySource(),
    onChange: () => Hooks.callAll("cortexPrimeTraitsChanged")
  });
  CONFIG.queries[TRAIT_STORE_QUERY] = handleTraitStoreQuery;
}

/** @returns {import("../rules/trait-store.mjs").TraitStore} the store as plain data */
export function getTraitStore() {
  return game.settings.get(SYSTEM_ID, TRAIT_STORE_SETTING).toStore();
}

/** @returns {string} a new action id, which a retry of the same action reuses */
export function newActionId() {
  return `${foundry.utils.randomID(16)}${Date.now().toString(36)}`;
}

/**
 * Sends one store action to the active GM and returns the answer. A query that throws (a lost
 * reply, the timeout) is sent once more with the same action id, so an action that was done
 * returns its first answer and isn't done twice. Refuses before sending: GM_REQUIRED without an
 * active GM, QUERY_NOT_PERMITTED without the core "query users" permission.
 * @param {string} action - a key of TRAIT_STORE_ACTIONS
 * @param {object} payload
 * @param {{actionId?: string, revision?: number}} [options]
 * @returns {Promise<{ok: boolean, code?: string, value?: object}>}
 */
export async function sendTraitStoreRequest(action, payload, { actionId = newActionId(), revision } = {}) {
  const request = { action, actionId, revision: revision ?? getTraitStore().revision, payload };
  const gm = game.users.activeGM;
  if ( !gm ) return fail("GM_REQUIRED");
  if ( gm.isSelf ) return handleTraitStoreQuery(request, { user: game.user });
  if ( !game.user.hasPermission("QUERY_USER") ) return fail("QUERY_NOT_PERMITTED");
  for ( let attempt = 0; attempt < 2; attempt++ ) {
    try {
      return await gm.query(TRAIT_STORE_QUERY, request, { timeout: QUERY_TIMEOUT });
    }
    catch( err ) {
      console.error(err);
    }
  }
  return fail("REQUEST_FAILED");
}

/**
 * Shows a refused store action to the user who sent it (CORTEX.Assets.Errors.<CODE>, or a plot
 * point string); a code without a string is shown as it is. A done action's warnings, such as
 * BANK_SPEND_NOT_LISTED (RQ-043), are shown as information.
 * @param {{ok: boolean, code?: string}} result
 * @returns {boolean} whether the action went through
 */
export function notifyTraitStoreResult(result) {
  if ( result?.ok ) {
    for ( const code of result.value?.warnings ?? [] ) {
      const key = `CORTEX.PlotPoints.Warnings.${code}`;
      ui.notifications.info(game.i18n.has(key) ? game.i18n.localize(key) : code);
    }
    return true;
  }
  const key = [`CORTEX.Assets.Errors.${result?.code}`, `CORTEX.PlotPoints.Errors.${result?.code}`, `CORTEX.Doom.Errors.${result?.code}`]
    .find(k => game.i18n.has(k));
  ui.notifications.warn(key ? game.i18n.localize(key) : String(result?.code));
  return false;
}

/** The flag that marks a roll card whose hitch choice is finished (rule 18). */
export const HITCHES_DONE_FLAG = "hitchesDone";

/** The card flag counting hitches the GM activated against the roll's pushed stress (RQ-071 A). */
export const PUSHED_STEPS_FLAG = "pushedStressSteps";

/**
 * The GM side's query handler. Requests run one at a time, so each sees the previous write. It
 * never throws: a failure becomes WRITE_FAILED or REQUEST_FAILED, with the error in the console.
 * @param {unknown} request - the query data
 * @param {{user: User}} context - the querying user, as the server reports it
 * @returns {Promise<{ok: boolean, code?: string, value?: object}>}
 */
export function handleTraitStoreQuery(request, { user }) {
  return queueWorldChange(() => processRequest(request, user)).catch(err => {
    console.error(err);
    return fail("REQUEST_FAILED");
  });
}

/**
 * The actor keys a request names: the holder of a new trait, the holder of the trait it acts on, the
 * character that pays for opportunities, the character a roll card pays, and the sides a test or
 * contest card gives complications or assets to.
 * @param {unknown} request
 * @param {import("../rules/trait-store.mjs").TraitStore} store
 * @param {import("../rules/trait-store.mjs").RollFacts|null} roll
 * @param {import("../rules/trait-store.mjs").CardFacts|null} card
 * @returns {string[]}
 */
function requestActorKeys(request, store, roll, card) {
  const keys = [];
  const payload = request?.payload;
  if ( typeof payload?.holder?.actorId === "string" ) keys.push(payload.holder.actorId);
  if ( typeof payload?.actorKey === "string" ) keys.push(payload.actorKey);
  const trait = store.traits.find(t => t.id === payload?.traitId);
  if ( trait?.holder.kind === "actor" ) keys.push(trait.holder.actorId);
  if ( roll?.payerKey ) keys.push(roll.payerKey);
  if ( card?.holderKey ) keys.push(card.holderKey);
  if ( card?.assetHolderKey ) keys.push(card.assetHolderKey);
  const side = card?.sides?.find(s => s.key === payload?.side);
  if ( side?.actorKey ) keys.push(side.actorKey);
  if ( typeof payload?.from?.actorKey === "string" ) keys.push(payload.from.actorKey);
  for ( const use of Array.isArray(payload?.uses) ? payload.uses : [] ) {
    if ( (use?.target?.kind === "signature") && (typeof use.target.actorId === "string") ) keys.push(use.target.actorId);
  }
  return [...new Set(keys)];
}

/**
 * The entries of an actor's marked sets (ADR-058), by set id: the sets its layout has that carry
 * a mark, with the entries as stored.
 * @param {Actor} actor
 * @param {import("../rules/types.mjs").GameConfig} [config]
 * @returns {Object<string, {mark: string, entries: object[]}>}
 */
export function markedFactsOf(actor, config = getGameConfig()) {
  const layout = actorLayout(actor.type, actor.system, config);
  const marked = {};
  for ( const mark of TRAIT_SET_MARKS ) {
    for ( const set of markedTraitSets(config, layout, mark) ) {
      marked[set.id] = { mark, entries: foundry.utils.deepClone(actor.system._source?.traits?.[set.id]?.entries ?? []) };
    }
  }
  return marked;
}

/**
 * What the handler knows of one actor (StoreActorFacts).
 * @param {Actor} actor
 * @param {User} user - the sender
 * @returns {import("../rules/trait-store.mjs").StoreActorFacts}
 */
function actorFacts(actor, user) {
  return {
    ownedBySender: actor.testUserPermission(user, "OWNER"),
    holdsPlotPoints: holdsPlotPoints(actor),
    balance: holdsPlotPoints(actor) ? actor.system.plotPoints : null,
    marked: markedFactsOf(actor)
  };
}

/**
 * The world's actors with a relationships set, whose relationships bought for the session End
 * session removes (rule 15). Tokens' unlinked actors aren't searched: a character who buys
 * relationships is a linked actor.
 * @returns {Actor[]}
 */
function actorsWithRelationships() {
  return game.actors.filter(actor => Object.values(markedFactsOf(actor)).some(set => set.mark === "sessionRelationships"));
}

/**
 * The marked sets of every actor End session looks at, for the tracker's preview (previewEnd).
 * @returns {Object<string, {marked: object}>}
 */
export function relationshipActorFacts() {
  return Object.fromEntries(actorsWithRelationships().map(actor => [actor.uuid, { marked: markedFactsOf(actor) }]));
}

/**
 * The actor key of the character who rolled a card: its speaker's actor, a token's synthetic actor
 * included.
 * @param {ChatMessage} message
 * @returns {string|null}
 */
export function rollerKeyOf(message) {
  return message.speaker ? (ChatMessage.implementation.getSpeakerActor(message.speaker)?.uuid ?? null) : null;
}

/**
 * What a roll card holds, read on the GM's client (RollFacts), or null when the request names no
 * poolRoll card.
 * @param {unknown} request
 * @param {User} user - the sender
 * @returns {{facts: import("../rules/trait-store.mjs").RollFacts, message: ChatMessage, source: object}|null}
 */
function readRoll(request, user) {
  const messageId = request?.payload?.messageId;
  const message = (typeof messageId === "string") ? game.messages.get(messageId) : null;
  if ( message?.type !== "poolRoll" ) return null;
  const source = message.system.toObject();
  const payer = rollAccount(message);
  const payerActor = payer?.kind === "actor" ? readAccount(payer)?.actor : null;
  return {
    message,
    source,
    facts: {
      rolled: source.rolled,
      side: (payer?.kind === "bank") ? "gm" : "player",
      hitchesDone: message.getFlag(SYSTEM_ID, HITCHES_DONE_FLAG) === true,
      pushedSteps: Number(message.getFlag(SYSTEM_ID, PUSHED_STEPS_FLAG)) || 0,
      settled: source.pp?.settled === true,
      usedD4Ids: usedD4ComplicationIds(source.pool, rollerKeyOf(message)),
      payerKey: payerActor?.uuid ?? null,
      senderOwnsCard: message.canUserModify(user, "update"),
      doom: modEnabled(getGameConfig(), "doomPool") ? getDoomPool() : null,
      doomFed: (source.pp?.otherLines ?? []).some(line => line.reason === "HITCH_DOOM")
    }
  };
}

/**
 * What a test or contest card holds (CardFacts), read on the GM's client, or null when the request
 * names no contest message a GM wrote.
 * @param {unknown} request
 * @param {User} user - the sender
 * @returns {{facts: import("../rules/trait-store.mjs").CardFacts, message: ChatMessage}|null}
 */
function readCard(request, user) {
  if ( !["applyConsequence", "createEffectAsset", "actThrough"].includes(request?.action) ) return null;
  const messageId = request?.payload?.messageId;
  const message = (typeof messageId === "string") ? game.messages.get(messageId) : null;
  const facts = message ? cardTraitFacts(message, user) : null;
  return facts ? { facts, message } : null;
}

/**
 * The update of a test or contest card after an action on it: the consequence keys given, or one
 * more effect die that made an asset.
 * @param {{facts: object, message: ChatMessage}} card
 * @param {{consequenceKeys?: string[], assetEffect?: string, actThroughSide?: string}} change
 * @returns {object}
 */
function contestCardUpdate(card, change) {
  const update = { _id: card.message.id };
  if ( change.consequenceKeys ) update[`flags.${SYSTEM_ID}.${CONSEQUENCE_FLAG}`] = change.consequenceKeys;
  if ( change.assetEffect ) update[`flags.${SYSTEM_ID}.${ASSET_EFFECTS_FLAG}`] = [...card.facts.assetsMade, change.assetEffect];
  if ( change.actThroughSide ) update[`flags.${SYSTEM_ID}.${ACT_THROUGH_FLAG}`] = [...card.facts.actedThrough, change.actThroughSide];
  return update;
}

/**
 * @param {string} key - an actor UUID
 * @returns {Actor|null} the actor, a token's synthetic actor included, or null
 */
export function actorFromKey(key) {
  try {
    const doc = fromUuidSync(key);
    return (doc instanceof Actor) ? doc : null;
  }
  catch {
    return null;
  }
}

/**
 * Checks and applies one request on the GM's client.
 * @param {unknown} request
 * @param {User} user
 * @returns {Promise<{ok: boolean, code?: string, value?: object}>}
 */
async function processRequest(request, user) {
  if ( !game.users.activeGM?.isSelf ) return fail("GM_REQUIRED");
  const store = getTraitStore();
  const roll = readRoll(request, user);
  const card = readCard(request, user);
  const actorDocs = {};
  const actors = {};
  for ( const key of requestActorKeys(request, store, roll?.facts, card?.facts) ) {
    const actor = actorFromKey(key);
    if ( !actor ) continue;
    actorDocs[key] = actor;
    actors[key] = actorFacts(actor, user);
  }
  if ( request?.action === "endSession" ) {
    for ( const actor of actorsWithRelationships() ) {
      actorDocs[actor.uuid] = actor;
      actors[actor.uuid] = actorFacts(actor, user);
    }
  }
  const result = dispatchTraitStoreRequest({
    sender: { userId: user.id, isGM: user.isGM }, request, store, actors, roll: roll?.facts ?? null, card: card?.facts ?? null,
    growth: growthModOn(getGameConfig())
  });
  if ( !result.ok ) return result;
  const { store: next, payment, removedIds, replayed, warnings, changes, takenOut, doom } = result.value;
  if ( replayed ) return { ok: true, value: { revision: next.revision, removedIds, replayed, warnings } };
  let actorEntries = result.value.actorEntries;
  let stressTaken = [];
  if ( result.value.stressHits?.length ) {
    const taken = stressFromConsequence(result.value.stressHits);
    if ( !taken.ok ) return taken;
    for ( const hit of taken.value ) actorDocs[hit.actorKey] ??= hit.actor;
    actorEntries = [...actorEntries, ...taken.value.flatMap(hit => hit.entries)];
    stressTaken = taken.value.map(hit => ({ name: hit.actor.name, ...hit.outcome }));
  }
  let pushedStress = null;
  if ( result.value.roll?.pushedStress ) {
    pushedStress = pushedStressStep(result.value.roll.pushedStress);
    if ( pushedStress.ok ) {
      actorDocs[pushedStress.value.actorKey] ??= pushedStress.value.actor;
      actorEntries = [...actorEntries, ...pushedStress.value.entries];
    }
  }
  try {
    let cardUpdate = null;
    if ( result.value.roll ) cardUpdate = rollCardUpdate(roll, result.value.roll);
    else if ( result.value.card ) cardUpdate = contestCardUpdate(card, result.value.card);
    const messageRef = roll?.message.id ?? card?.message.id ?? null;
    const written = (payment || cardUpdate || actorEntries.length || doom)
      ? await writeBatch(next, payment, actorDocs, cardUpdate, messageRef, actorEntries, doom)
      : await writeStore(next);
    if ( !written ) return fail("WRITE_FAILED");
  }
  catch( err ) {
    console.error(err);
    return fail("WRITE_FAILED");
  }
  const pushed = pushedStress ? (pushedStress.ok ? { name: pushedStress.value.actor.name, ...pushedStress.value.outcome } : { code: pushedStress.code }) : null;
  return { ok: true, value: {
    revision: next.revision, removedIds, replayed: false, payment, warnings, changes, takenOut, pushedStress: pushed, stressTaken
  } };
}

/**
 * The entries of actor stress and trauma sets a changed track writes: each entry that is new or differs.
 * @returns {import("../rules/trait-store.mjs").ActorEntryChange[]}
 */
function trackEntries(actorKey, system, traits) {
  const entries = [];
  for ( const [setId, { entries: list }] of Object.entries(traits) ) {
    const stored = system.traits?.[setId]?.entries ?? [];
    for ( const entry of list ) {
      const before = stored.find(e => e.id === entry.id);
      if ( before && foundry.utils.objectsEqual(before, entry) ) continue;
      entries.push({ actorKey, setId, entryId: entry.id, entry });
    }
  }
  return entries;
}

/**
 * The stress a card's consequence gives (Stress, MOD, p. 39; RQ-070 reading C; RQ-075 A for GMCs),
 * worked out in order on each character's data so two hits on one character add up. A mob's or
 * boss's lost die changes its free traits, written as entries with no set. Any refusal refuses the
 * whole request.
 * @param {{actorKey: string, setId: string, typeId: string, incoming: number}[]} hits
 * @returns {import("../rules/types.mjs").EngineResult<{actor: Actor, actorKey: string, entries: object[], outcome: object}[]>}
 */
function stressFromConsequence(hits) {
  const config = getGameConfig();
  const systems = new Map();
  const out = [];
  for ( const { actorKey, setId, typeId, incoming } of hits ) {
    const actor = actorFromKey(actorKey);
    if ( !actor || !["pc", "gmc"].includes(actor.type) ) return fail("STRESS_NEEDS_PC");
    if ( !systems.has(actorKey) ) systems.set(actorKey, { before: actor.system.toObject(), now: actor.system.toObject() });
    const state = systems.get(actorKey);
    const change = takeStressChanges(config, state.now, { setId, typeId, incoming }, () => foundry.utils.randomID());
    if ( !change.ok ) return change;
    state.now = { ...state.now, traits: { ...state.now.traits, ...change.value.traits } };
    if ( change.value.freeTraits ) state.now.freeTraits = change.value.freeTraits;
    out.push({ actor, actorKey, entries: [], outcome: change.value.outcome });
  }
  // One list of changed entries per character, from its data before and after every hit.
  for ( const [actorKey, { before, now }] of systems ) {
    const changed = Object.fromEntries(Object.keys(now.traits).filter(id => now.traits[id] !== before.traits?.[id])
      .map(id => [id, now.traits[id]]));
    const entries = trackEntries(actorKey, before, changed);
    if ( now.freeTraits !== before.freeTraits ) {
      for ( const entry of now.freeTraits ) {
        const was = before.freeTraits.find(e => e.id === entry.id);
        if ( !was || !foundry.utils.objectsEqual(was, entry) ) entries.push({ actorKey, setId: null, entryId: entry.id, entry });
      }
    }
    out.find(hit => hit.actorKey === actorKey).entries = entries;
  }
  return { ok: true, value: out };
}

/**
 * The step-up of a roll's pushed stress once the GM finishes its hitches (Pushing Stress, MOD,
 * p. 40; RQ-071 A), as entries to write with the rest of the request. A failure leaves the
 * stress as it is and is reported, so the GM can adjust by hand; it never blocks the hitch choice.
 * @param {{actorKey: string|null, typeId: string|null, hitches: number}} pushed
 * @returns {import("../rules/types.mjs").EngineResult<{actor: Actor, actorKey: string,
 *   entries: import("../rules/trait-store.mjs").ActorEntryChange[], outcome: object}>}
 */
function pushedStressStep({ actorKey, typeId, hitches }) {
  const actor = actorKey ? actorFromKey(actorKey) : null;
  if ( !actor || !typeId ) return fail("ACTOR_NOT_FOUND");
  const config = getGameConfig();
  const system = actor.system.toObject();
  const setId = stressSetOfType(config, system, typeId);
  if ( !setId ) return fail("NOT_A_STRESS_TYPE");
  const change = pushStressChanges(config, system, { setId, typeId, hitches }, () => foundry.utils.randomID());
  if ( !change.ok ) return change;
  return { ok: true, value: { actor, actorKey, entries: trackEntries(actorKey, system, change.value.traits), outcome: change.value.outcome } };
}

/**
 * The update of a roll card after hitches or opportunities: its dice, the hitch lines that wait for
 * its settlement, and the mark that the hitch choice is finished.
 * @param {{message: ChatMessage, source: object}} roll
 * @param {{rolled: object[], pendingLines: object[], hitchesDone?: boolean, pushedSteps?: number}} change
 * @returns {object}
 */
function rollCardUpdate(roll, change) {
  const update = { _id: roll.message.id, "system.rolled": change.rolled };
  if ( change.pendingLines.length ) update["system.pp.otherLines"] = [...(roll.source.pp?.otherLines ?? []), ...change.pendingLines];
  if ( change.hitchesDone ) update[`flags.${SYSTEM_ID}.${HITCHES_DONE_FLAG}`] = true;
  if ( change.pushedSteps ) update[`flags.${SYSTEM_ID}.${PUSHED_STEPS_FLAG}`] = change.pushedSteps;
  return update;
}

/**
 * The stored data for a store, checked by the data model (strict, so a store that fails a check
 * throws here rather than being written).
 * @param {import("../rules/trait-store.mjs").TraitStore} store
 * @returns {object}
 */
function storeSource(store) {
  return new TraitStoreData({ schemaVersion: TRAIT_STORE_SCHEMA_VERSION, ...store }, { strict: true }).toObject();
}

/**
 * Writes the store alone.
 * @returns {Promise<boolean>}
 */
async function writeStore(store) {
  await game.settings.set(SYSTEM_ID, TRAIT_STORE_SETTING, storeSource(store));
  return true;
}

/**
 * Writes the store with the payer's balance and its ledger entry, and the roll card, in one
 * modifyBatch call (ADR-057).
 * @param {import("../rules/trait-store.mjs").TraitStore} store
 * @param {import("../rules/trait-store.mjs").StorePayment|null} payment
 * @param {Object<string, Actor>} actorDocs
 * @param {object|null} cardUpdate - a ChatMessage update
 * @param {string|null} messageRef - the roll, test or contest card the change belongs to
 * @param {import("../rules/trait-store.mjs").ActorEntryChange[]} [actorEntries] - entries of marked sets
 * @returns {Promise<boolean>} whether every operation came back written
 */
async function writeBatch(store, payment, actorDocs, cardUpdate, messageRef, actorEntries = [], doom = null) {
  const operations = [settingOperation(TRAIT_STORE_SETTING, storeSource(store))];
  if ( doom ) {
    operations.push(settingOperation(DOOM_POOL_SETTING, doom));
    const text = game.i18n.format("CORTEX.Doom.Log.FromHitch", { pool: doomText(doom) });
    operations.push({ action: "create", documentName: "ChatMessage", data: [{
      content: `<p class="cp-doom-entry">${foundry.utils.escapeHTML(text)}</p>`,
      speaker: { alias: game.i18n.localize("CORTEX.Doom.Title") }
    }] });
  }
  // One update per actor: its marked sets' entries and its balance together.
  const actorUpdates = new Map();
  const updateOf = key => {
    if ( !actorUpdates.has(key) ) actorUpdates.set(key, { _id: actorDocs[key].id });
    return actorUpdates.get(key);
  };
  const entryLists = new Map();
  for ( const change of actorEntries ) {
    // An entry with no set is a free trait, such as a mob's or boss's dice (RQ-075).
    const listKey = `${change.actorKey}|${change.setId}`;
    if ( !entryLists.has(listKey) ) {
      const source = actorDocs[change.actorKey].system._source;
      const stored = (change.setId === null) ? (source?.freeTraits ?? []) : (source?.traits?.[change.setId]?.entries ?? []);
      entryLists.set(listKey, { change, entries: foundry.utils.deepClone(stored) });
    }
    const list = entryLists.get(listKey);
    const at = list.entries.findIndex(e => e.id === change.entryId);
    if ( change.entry === null ) {
      if ( at >= 0 ) list.entries.splice(at, 1);
    }
    else if ( at >= 0 ) list.entries[at] = { ...list.entries[at], ...change.entry };
    else list.entries.push(change.entry);
  }
  for ( const { change, entries } of entryLists.values() ) {
    updateOf(change.actorKey)[(change.setId === null) ? "system.freeTraits" : `system.traits.${change.setId}.entries`] = entries;
  }
  if ( payment ) updateOf(payment.account.actorKey)["system.plotPoints"] = payment.balance;
  for ( const [key, update] of actorUpdates ) {
    const actor = actorDocs[key];
    const operation = { action: "update", documentName: "Actor", updates: [update] };
    if ( actor.isToken ) operation.parent = actor.token;
    operations.push(operation);
  }
  if ( payment ) {
    const actor = actorDocs[payment.account.actorKey];
    const several = payment.lines.length > 1;
    operations.push({
      action: "create", documentName: "ChatMessage",
      data: [ledgerEntryData({
        account: { kind: "actor", actorId: actor.id }, actor, delta: payment.delta, balance: payment.balance,
        reason: payment.line.reason, label: several ? "" : (payment.line.label ?? ""), messageRef,
        lines: several ? payment.lines : []
      })]
    });
  }
  if ( cardUpdate ) operations.push({ action: "update", documentName: "ChatMessage", updates: [cardUpdate] });
  return writeCompleteBatch(operations);
}
