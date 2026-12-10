/**
 * Complications and assets on the test and contest card (step 4.8c; Assets & Complications rules 5,
 * 7 and 21 to 24; PA5). Once the card has a consequence, the GM (or the winner's owner when the
 * loser is a GMC) applies its complications, each new by default or as a step-up of one the side
 * already has; and the GM makes an asset from an effect die that can make one: a successful test's,
 * with the cap the GM set, or a contest winner's die not used against the loser. Every change is a
 * request to the GM's store handler (ADR-057), which reads the card again (cardTraitFacts) and
 * writes the store and the card's mark together. Nothing here decides an outcome.
 * @module assets/card-traits
 */

import { contestConsequence, expectedRoll, testResult } from "../rules/index.mjs";
import { HARM_CAUSE, SUCCESS_CAUSE, consequenceComplications, effectAssetDice } from "../rules/trait-store.mjs";
import { DIE_SIZES } from "../rules/types.mjs";
import { contestRecordOf, sideActor } from "../contest/records.mjs";
import { bankSides, contestPpRecord } from "../plot-points/contest-pp.mjs";
import { actorFromKey, getTraitStore, notifyTraitStoreResult, sendTraitStoreRequest } from "./trait-store.mjs";
import { getGameConfig } from "../config/settings.mjs";
import { stressTypes } from "../rules/stress.mjs";
import { notifyStressOutcome } from "../apps/stress-notices.mjs";
import { checkedInput } from "../apps/checked-input.mjs";

const { DialogV2 } = foundry.applications.api;
const SYSTEM_ID = "cortex-prime";

/** The flag that lists the consequence keys a card has given. */
export const CONSEQUENCE_FLAG = "consequenceKeys";

/** The flag that lists the effect dice of a card that made an asset. */
export const ASSET_EFFECTS_FLAG = "assetEffects";

/** The flag that lists the sides that pay to act through a complication past d12 on a card (PA6). */
export const ACT_THROUGH_FLAG = "actThrough";

/**
 * Whether a side of a test or contest card acts through a complication past d12, so its rolls for
 * the card keep one result (rule 26; Dice & Pools rule 15).
 * @param {string} messageId - the contest message
 * @param {string} side
 * @returns {boolean}
 */
export function actsThrough(messageId, side) {
  const message = game.messages.get(messageId);
  return (message?.type === "contest") && listFlag(message, ACT_THROUGH_FLAG).includes(side);
}

/** @returns {string[]} a flag's string list, or an empty one */
function listFlag(message, key) {
  const value = message.getFlag?.(SYSTEM_ID, key);
  return Array.isArray(value) ? value.filter(v => typeof v === "string") : [];
}

/**
 * What a test or contest card holds for the store handler (CardFacts), read from the card, or null
 * when the message isn't a contest message a GM wrote. A contest offers nothing before the winner's
 * pick when the winner has effect dice, as staying in does (PP_PICK_FIRST).
 * @param {ChatMessage} message
 * @param {User} user - the sender
 * @returns {import("../rules/trait-store.mjs").CardFacts|null}
 */
export function cardTraitFacts(message, user) {
  const loaded = contestRecordOf(message);
  if ( !loaded ) return null;
  const { record, system } = loaded;
  const state = record.state;
  const sides = system.sides;
  const actorKey = key => sideActor(sides.find(s => s.key === key))?.uuid ?? null;
  const facts = {
    type: record.type, offered: [], holderKey: null, appliedKeys: listFlag(message, CONSEQUENCE_FLAG),
    winnerOwnedBySender: false, loserIsBank: false, assetEffects: [], assetHolderKey: null,
    assetsMade: listFlag(message, ASSET_EFFECTS_FLAG),
    sides: sides.map(s => ({ key: s.key, actorKey: actorKey(s.key) })),
    actedThrough: listFlag(message, ACT_THROUGH_FLAG),
    open: (state.closed !== true) && (expectedRoll(record) != null),
    closed: state.closed === true
  };
  const stayIn = contestPpRecord(message).stayIn;
  if ( record.type === "test" ) {
    const tested = testResult(state);
    if ( !tested.ok ) return facts;
    const success = tested.value.success;
    // A successful test against a character who can take stress: each effect die gives the setter
    // stress or a complication, or makes an asset, but not both (p. 18; RQ-075 A).
    const setterKey = actorKey("setter");
    const against = (success && setterKey && takesStress(setterKey)) ? tested.value.effects : [];
    const usedAgainst = new Set(facts.appliedKeys.filter(key => key.startsWith(`${SUCCESS_CAUSE}:`))
      .map(key => key.slice(SUCCESS_CAUSE.length + 1)));
    // A failed test whose roller can take stress: the harm is stress at the opposition's largest
    // effect die, high stakes or not (RQ-074 A). A typed difficulty has no effect die, so only the d6.
    const rollerKey = actorKey("roller");
    const harm = (!success && rollerKey && takesStress(rollerKey)) ? largestEffect(system.flow.oppositionEffects) : null;
    const offered = consequenceComplications({
      type: "test", success, stayIn: stayIn ? (stayIn.complications ?? []) : null,
      against: against.filter(e => !facts.assetsMade.includes(e.id)), harm
    });
    facts.offered = offered.ok ? offered.value : [];
    facts.holderKey = against.length ? setterKey : actorKey("roller");
    facts.loserIsBank = bankSides(sides).includes(against.length ? "setter" : "roller");
    facts.assetEffects = effectAssetDice({ type: "test", success, effects: tested.value.effects })
      .filter(e => !usedAgainst.has(e.id));
    facts.assetHolderKey = actorKey("roller");
    return facts;
  }
  const stored = system.flow.usedAgainstLoser ?? null;
  const consequence = contestConsequence(state, { usedAgainstLoser: stored ?? [] });
  if ( !consequence.ok ) return facts;
  const c = consequence.value;
  const picked = (stored !== null) || (c.ending !== "won") || !c.winnerEffects.length;
  if ( picked ) {
    const offered = consequenceComplications({ type: "contest", consequence: c, stayedIn: Boolean(stayIn) });
    facts.offered = offered.ok ? offered.value : [];
  }
  facts.holderKey = actorKey(c.loser);
  facts.loserIsBank = bankSides(sides).includes(c.loser);
  facts.winnerOwnedBySender = sideActor(sides.find(s => s.key === c.winner))?.testUserPermission(user, "OWNER") === true;
  facts.assetEffects = effectAssetDice({ type: "contest", consequence: c, usedAgainstLoser: stored });
  facts.assetHolderKey = actorKey(c.winner);
  return facts;
}

/**
 * @param {{id: string, size: number}[]|undefined} effects
 * @returns {{id: string, size: number}|null} the largest effect die, the first listed on a tie
 */
function largestEffect(effects) {
  let largest = null;
  for ( const e of effects ?? [] ) if ( !largest || (e.size > largest.size) ) largest = { id: e.id, size: e.size };
  return largest;
}

/**
 * Whether a side's character takes stress now: Stress is on and it has a stress type (RQ-075 A).
 * @param {string} key - the actor key
 * @returns {boolean}
 */
function takesStress(key) {
  const actor = actorFromKey(key);
  return ["pc", "gmc"].includes(actor?.type) && (stressTypes(getGameConfig(), actor.system.toObject()).length > 0);
}

/**
 * The card's section for the current user: the complications still to give, when this user may
 * give them; the effect dice that can still make an asset, for a GM; and whether any were given.
 * Null when there is nothing to show.
 * @param {ChatMessage} message
 * @param {User} [user=game.user]
 * @returns {{apply: {count: number}|null, asset: {count: number}|null, applied: boolean,
 *   actThrough: {side: string, label: string}[], actingThrough: string[]}|null}
 */
export function cardTraitContext(message, user = game.user) {
  const facts = cardTraitFacts(message, user);
  if ( !facts ) return null;
  const sides = message.system.sides;
  const label = key => sides.find(s => s.key === key)?.label || key;
  const takenOut = new Set(getTraitStore().traits.filter(t => t.beyondD12 && (t.holder.kind === "actor")).map(t => t.holder.actorId));
  const actThrough = facts.open ? facts.sides.filter(s => s.actorKey && takenOut.has(s.actorKey)
    && !facts.actedThrough.includes(s.key)
    && (user.isGM || (sideActorOwned(sides, s.key, user)))).map(s => ({ side: s.key, label: label(s.key) })) : [];
  const actingThrough = facts.actedThrough.map(label);
  const open = facts.offered.filter(o => !facts.appliedKeys.includes(o.key));
  const mayApply = user.isGM || ((facts.type === "contest") && facts.winnerOwnedBySender && facts.loserIsBank);
  const apply = (open.length && mayApply && !facts.closed) ? { count: open.length } : null;
  const spare = facts.assetEffects.filter(e => !facts.assetsMade.includes(e.id));
  const asset = (user.isGM && spare.length && facts.assetHolderKey && !facts.closed) ? { count: spare.length } : null;
  const applied = facts.appliedKeys.length > 0;
  if ( !apply && !asset && !applied && !actThrough.length && !actingThrough.length ) return null;
  return { apply, asset, applied, actThrough, actingThrough };
}

/** @returns {boolean} whether the user owns the actor of a card's side */
function sideActorOwned(sides, key, user) {
  return sideActor(sides.find(s => s.key === key))?.testUserPermission(user, "OWNER") === true;
}

/**
 * A side's character acts through a complication past d12 in this test or contest, for 1 PP (rule
 * 26); its rolls for the card then keep one result.
 * @param {ChatMessage} message
 * @param {string} side
 * @returns {Promise<boolean>}
 */
export async function actThrough(message, side) {
  const yes = await DialogV2.confirm({
    window: { title: "CORTEX.Assets.ActThrough.Title" },
    content: `<p>${game.i18n.localize("CORTEX.Assets.ActThrough.Confirm")}</p>`
  });
  if ( !yes ) return false;
  return notifyTraitStoreResult(await sendTraitStoreRequest("actThrough", { messageId: message.id, side }));
}

/** @returns {string} the escaped options of a select */
function options(entries, selected = null) {
  const esc = foundry.utils.escapeHTML;
  return entries.map(([value, label]) => `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`).join("");
}

/** @returns {string} a trait's die as a label */
function dieLabel(trait) {
  return trait.beyondD12 ? "d12+" : `d${trait.dice[0]}`;
}

/**
 * Gives the card's complications: one row per complication still to give, each a new complication
 * by default (named in the row) or a step-up of one the side has that is at least as large; the
 * failed test's d6 has a box, unticked means it isn't given (PA5).
 * @param {ChatMessage} message
 * @returns {Promise<boolean>} whether a request went through
 */
export async function openConsequenceDialog(message) {
  const i18n = game.i18n;
  const esc = foundry.utils.escapeHTML;
  const facts = cardTraitFacts(message, game.user);
  const open = facts?.offered.filter(o => !facts.appliedKeys.includes(o.key)) ?? [];
  if ( facts?.closed ) return notifyTraitStoreResult({ ok: false, code: "CARD_CLOSED" });
  if ( !open.length ) return notifyTraitStoreResult({ ok: false, code: "NOTHING_TO_APPLY" });
  const held = facts.holderKey
    ? getTraitStore().traits.filter(t => (t.kind === "complication") && (t.holder.actorId === facts.holderKey)) : [];
  // Stress (MOD, p. 39; RQ-070 reading C): the GM may give any harm as stress instead, and a
  // would-be take-out (a stay-in) offers stress first.
  const holder = facts.holderKey ? actorFromKey(facts.holderKey) : null;
  const stress = ["pc", "gmc"].includes(holder?.type) ? stressTypes(getGameConfig(), holder.system.toObject()) : [];
  const stressOptions = stress.map(t => [`stress|${t.setId}|${t.typeId}`,
    i18n.format("CORTEX.Assets.Consequence.Stress", { name: t.name, die: t.die ? `d${t.die}` : "–" })]);
  // With a failed test's harm on offer (RQ-074 A), the d6 is the extra, so it starts unticked.
  const harmOpen = open.some(o => o.cause === HARM_CAUSE);
  const rows = open.map(o => {
    const harm = o.cause === HARM_CAUSE;
    const steps = held.filter(t => t.beyondD12 || (t.dice[0] >= o.size))
      .map(t => [t.id, `${i18n.localize("CORTEX.Assets.StepUp")}: ${t.name} ${dieLabel(t)}`]);
    const choices = harm ? stressOptions : [["new", i18n.localize("CORTEX.Assets.Hitches.New")], ...steps, ...stressOptions];
    const preferred = ["stayIn", SUCCESS_CAUSE, HARM_CAUSE].includes(o.cause) && stressOptions.length ? stressOptions[0][0] : "new";
    const checked = (harmOpen && (o.cause === "failedTest")) ? "" : " checked";
    const cause = i18n.localize(`CORTEX.Assets.Origins.${o.cause}`);
    return `<fieldset><legend>d${o.size} · ${esc(cause)}</legend>
      ${o.required ? "" : `<div class="form-group"><label>${i18n.localize("CORTEX.Assets.Consequence.Give")}</label>
        <div class="form-fields"><input type="checkbox" name="give.${esc(o.key)}"${checked}></div></div>`}
      <div class="form-group"><label>${i18n.localize(harm ? "CORTEX.Assets.Consequence.StressType" : "CORTEX.Assets.Hitches.Target")}</label>
        <div class="form-fields"><select name="target.${esc(o.key)}">${options(choices, preferred)}</select></div></div>
      ${harm ? "" : `<div class="form-group"><label>${i18n.localize("CORTEX.Assets.Name")}</label>
        <div class="form-fields"><input type="text" name="name.${esc(o.key)}"></div></div>`}
    </fieldset>`;
  }).join("");
  // With stress on offer, the hint says so instead of speaking only of complications (Keystone run 2).
  const hint = i18n.localize(stressOptions.length ? "CORTEX.Assets.Consequence.HintStress" : "CORTEX.Assets.Consequence.Hint");
  const content = `<p class="hint">${hint}</p>${rows}`;
  // The dialog stays open until every new complication it gives has a name and harm goes to stress.
  const complete = data => {
    for ( const o of open ) {
      if ( !o.required && !data[`give.${o.key}`] ) continue;
      const choice = String(data[`target.${o.key}`] ?? "new");
      if ( (o.cause === HARM_CAUSE) && !choice.startsWith("stress|") ) return notifyTraitStoreResult({ ok: false, code: "HARM_NEEDS_STRESS" });
      if ( (choice === "new") && !String(data[`name.${o.key}`] ?? "").trim() ) return notifyTraitStoreResult({ ok: false, code: "NAME_REQUIRED" });
    }
    return true;
  };
  const data = await checkedInput({
    window: { title: stressOptions.length ? "CORTEX.Assets.Consequence.TitleStress" : "CORTEX.Assets.Consequence.Title" },
    content, check: complete,
    ok: { label: "CORTEX.Assets.Consequence.Apply", icon: "fa-solid fa-triangle-exclamation" }
  });
  if ( !data ) return false;
  const items = [];
  for ( const o of open ) {
    if ( !o.required && !data[`give.${o.key}`] ) continue;
    const choice = String(data[`target.${o.key}`] ?? "new");
    if ( (o.cause === HARM_CAUSE) && !choice.startsWith("stress|") ) return notifyTraitStoreResult({ ok: false, code: "HARM_NEEDS_STRESS" });
    if ( choice.startsWith("stress|") ) {
      const [, setId, typeId] = choice.split("|");
      items.push({ key: o.key, target: { kind: "stress", setId, typeId } });
      continue;
    }
    if ( choice !== "new" ) {
      items.push({ key: o.key, target: { kind: "existing", traitId: choice } });
      continue;
    }
    const name = String(data[`name.${o.key}`] ?? "").trim();
    if ( !name ) return notifyTraitStoreResult({ ok: false, code: "NAME_REQUIRED" });
    items.push({ key: o.key, target: { kind: "new", id: foundry.utils.randomID(16), name } });
  }
  if ( !items.length ) return false;
  const result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items });
  if ( !notifyTraitStoreResult(result) ) return false;
  const store = getTraitStore();
  for ( const id of result.value?.takenOut ?? [] ) {
    const name = store.traits.find(t => t.id === id)?.name ?? id;
    ui.notifications.info(i18n.format("CORTEX.Assets.TakenOut", { name }));
  }
  for ( const taken of result.value?.stressTaken ?? [] ) notifyStressOutcome(taken.name, taken);
  return true;
}

/**
 * The GM makes an asset from one of the card's effect dice for the side they belong to: on a test,
 * an asset or a clue, with an optional cap (the size of the difficulty dice the GM chose as the cap,
 * rule 5); on a contest, an asset from a die the winner didn't use against the loser.
 * @param {ChatMessage} message
 * @returns {Promise<boolean>}
 */
export async function openEffectAssetDialog(message) {
  const i18n = game.i18n;
  const facts = cardTraitFacts(message, game.user);
  const spare = facts?.assetEffects.filter(e => !facts.assetsMade.includes(e.id)) ?? [];
  if ( facts?.closed ) return notifyTraitStoreResult({ ok: false, code: "CARD_CLOSED" });
  if ( !spare.length ) return notifyTraitStoreResult({ ok: false, code: "EFFECT_DIE_NOT_FOUND" });
  const test = facts.type === "test";
  const content = `
    <div class="form-group"><label>${i18n.localize("CORTEX.Assets.EffectAsset.Die")}</label>
      <div class="form-fields"><select name="effectId">${options(spare.map(e => [e.id, `d${e.size}`]))}</select></div></div>
    <div class="form-group"><label>${i18n.localize("CORTEX.Assets.Name")}</label>
      <div class="form-fields"><input type="text" name="name" autofocus></div></div>
    ${test ? `<div class="form-group"><label>${i18n.localize("CORTEX.Assets.EffectAsset.Kind")}</label>
      <div class="form-fields"><select name="origin">${options([
        ["effect", i18n.localize("CORTEX.Assets.EffectAsset.Asset")], ["clue", i18n.localize("CORTEX.Assets.EffectAsset.Clue")]
      ])}</select></div></div>
    <div class="form-group"><label>${i18n.localize("CORTEX.Assets.EffectAsset.Cap")}</label>
      <div class="form-fields"><select name="cap">${options([
        ["none", i18n.localize("CORTEX.Assets.EffectAsset.NoCap")], ...DIE_SIZES.map(s => [String(s), `d${s}`])
      ], "none")}</select></div>
      <p class="hint">${i18n.localize("CORTEX.Assets.EffectAsset.CapHint")}</p></div>` : ""}`;
  const named = data => Boolean(String(data.name ?? "").trim()) || notifyTraitStoreResult({ ok: false, code: "ASSET_NAME_REQUIRED" });
  const data = await checkedInput({
    window: { title: "CORTEX.Assets.EffectAsset.Title" }, content, check: named,
    ok: { label: "CORTEX.Assets.EffectAsset.Create", icon: "fa-solid fa-plus" }
  });
  if ( !data ) return false;
  const name = String(data.name ?? "").trim();
  if ( !name ) return notifyTraitStoreResult({ ok: false, code: "ASSET_NAME_REQUIRED" });
  const payload = {
    messageId: message.id, effectId: String(data.effectId), id: foundry.utils.randomID(16), name,
    origin: test ? String(data.origin) : "effect"
  };
  if ( test && (data.cap !== "none") ) payload.cap = Number(data.cap);
  return notifyTraitStoreResult(await sendTraitStoreRequest("createEffectAsset", payload));
}
