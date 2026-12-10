/**
 * The GM's tracker of assets and complications (Decisions ADR-057; the Assets & Complications
 * 2026-11-20 tracker direction): every temporary trait of the world in one window that works with
 * every sheet closed, grouped by character, the scene, the unassigned, and traits whose character
 * is gone. Every change is a request to the GM's store handler, so it is checked and recorded like
 * a player's; End scene and End session show what they will do first (PA2).
 * @module apps/trait-tracker-app
 */

import { previewEnd, trackerGroups } from "../rules/trait-store.mjs";
import { getGameConfig, writeCompleteBatch } from "../config/world-settings.mjs";
import { growthModOn, modEnabled } from "../rules/mods.mjs";
import { harmStatus, restStressChanges } from "../rules/stress.mjs";
import { DIE_SIZES } from "../rules/types.mjs";
import { holdsPlotPoints } from "../plot-points/accounts.mjs";
import {
  getTraitStore, markedFactsOf, notifyTraitStoreResult, relationshipActorFacts, sendTraitStoreRequest
} from "../assets/trait-store.mjs";
import { traitSetById } from "../rules/game-config.mjs";
import { startRecoveryTest } from "./pool-builder.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const APP_ID = "cortex-prime-trait-tracker";

/**
 * Every character that can hold a trait: world actors, and the synthetic actor of each unlinked
 * token on every scene, named by the token, so two copies of one opponent are told apart.
 * @returns {{actorKey: string, name: string, pc: boolean}[]}
 */
export function knownHolders() {
  const holders = game.actors.contents
    .map(a => ({ actorKey: a.uuid, name: a.name, pc: holdsPlotPoints(a) }))
    .sort((a, b) => (b.pc - a.pc) || a.name.localeCompare(b.name));
  for ( const scene of game.scenes ) {
    for ( const token of scene.tokens ) {
      if ( token.actorLink || !token.actor ) continue;
      holders.push({ actorKey: token.actor.uuid, name: `${token.name} (${scene.name})`, pc: holdsPlotPoints(token.actor) });
    }
  }
  return holders;
}

/** @returns {string} a trait's die as the tracker shows it */
function dieLabel(trait) {
  return trait.beyondD12 ? "d12+" : `d${trait.dice[0]}`;
}

/**
 * The signature-asset sets of the character holding an asset, for the "make it a signature asset"
 * step (RQ-077 A); empty for a complication, an asset no character holds, or a character whose
 * layout has no signature-asset set.
 * @returns {{id: string, name: string}[]}
 */
function signatureSetsFor(trait, config) {
  if ( (trait.kind !== "asset") || (trait.holder.kind !== "actor") ) return [];
  const actor = fromUuidSync(trait.holder.actorId);
  if ( !(actor instanceof Actor) ) return [];
  return Object.entries(markedFactsOf(actor, config)).filter(([, set]) => set.mark === "signatureAssets")
    .map(([id]) => ({ id, name: traitSetById(config, id)?.name ?? id }));
}

/** @returns {object} a trait as the template shows it */
function traitView(trait, { growth = false, config = null } = {}) {
  const i18n = game.i18n;
  const badges = [];
  if ( trait.duration === "session" ) badges.push(i18n.localize("CORTEX.Assets.Badges.Session"));
  if ( trait.access === "open" ) badges.push(i18n.localize("CORTEX.Assets.Badges.Open"));
  if ( trait.beyondD12 ) badges.push(i18n.localize("CORTEX.Assets.Badges.BeyondD12"));
  return {
    id: trait.id, name: trait.name, die: dieLabel(trait), note: trait.note, badges,
    kind: i18n.localize(`CORTEX.Assets.Kinds.${trait.kind}`),
    origin: i18n.localize(`CORTEX.Assets.Origins.${trait.origin}`),
    complication: trait.kind === "complication",
    canMakeSignature: growth && (signatureSetsFor(trait, config).length > 0)
  };
}

/** @returns {string} the escaped options of a holder select */
function holderOptions(holders, { scene = true, unassigned = true } = {}) {
  const esc = foundry.utils.escapeHTML;
  const options = [];
  if ( unassigned ) options.push(`<option value="unassigned">${esc(game.i18n.localize("CORTEX.Assets.Unassigned"))}</option>`);
  if ( scene ) options.push(`<option value="scene">${esc(game.i18n.localize("CORTEX.Assets.Scene"))}</option>`);
  for ( const h of holders ) options.push(`<option value="${esc(h.actorKey)}">${esc(h.name)}</option>`);
  return options.join("");
}

/** @returns {object} the holder a select's value names */
function holderFrom(value) {
  if ( (value === "scene") || (value === "unassigned") ) return { kind: value };
  return { kind: "actor", actorId: value };
}

/** @returns {string} the die size select */
function sizeSelect(selected = 6) {
  return `<select name="size">${DIE_SIZES.map(s => `<option value="${s}"${s === selected ? " selected" : ""}>d${s}</option>`).join("")}</select>`;
}

/**
 * @extends {foundry.applications.api.ApplicationV2}
 * @mixes HandlebarsApplicationMixin
 */
export default class TraitTrackerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: APP_ID,
    classes: ["cortex-prime", "trait-tracker"],
    window: { title: "CORTEX.Assets.Tracker", icon: "fa-solid fa-list-check", resizable: true, contentClasses: ["standard-form"] },
    position: { width: 460, height: 600 },
    actions: {
      stepUp: (_e, t) => TraitTrackerApp.#stepUp(t.dataset.traitId),
      stepDown: (_e, t) => TraitTrackerApp.#send("step", { traitId: t.dataset.traitId, steps: -1 }),
      remove: (_e, t) => TraitTrackerApp.#remove(t.dataset.traitId),
      editNote: (_e, t) => TraitTrackerApp.#editNote(t.dataset.traitId),
      assign: (_e, t) => TraitTrackerApp.#assign(t.dataset.traitId),
      makeSignature: (_e, t) => TraitTrackerApp.makeSignatureAsset(t.dataset.traitId),
      startRecovery: (_e, t) => TraitTrackerApp.startRecovery(t.dataset.traitId),
      addComplication: () => TraitTrackerApp.#add("complication"),
      addAsset: () => TraitTrackerApp.#add("asset"),
      restfulScene: TraitTrackerApp.#restfulScene,
      endScene: () => TraitTrackerApp.#end("scene"),
      endSession: () => TraitTrackerApp.#end("session")
    }
  };

  /** @override */
  static PARTS = { body: { template: "systems/cortex-prime/templates/apps/trait-tracker.hbs", scrollable: [".cp-tracker-groups"] } };

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const groups = trackerGroups(getTraitStore(), knownHolders());
    if ( !groups.ok ) return Object.assign(context, { invalid: groups.code });
    const g = groups.value;
    const i18n = game.i18n;
    const sections = [
      ...g.characters.map(c => ({ title: c.name, traits: c.traits })),
      { title: i18n.localize("CORTEX.Assets.Scene"), traits: g.scene },
      { title: i18n.localize("CORTEX.Assets.Unassigned"), traits: g.unassigned },
      { title: i18n.localize("CORTEX.Assets.Orphaned"), traits: g.orphaned }
    ].filter(s => s.traits.length);
    const config = getGameConfig();
    const viewOptions = { growth: growthModOn(config), config };
    for ( const section of sections ) section.traits = section.traits.map(t => traitView(t, viewOptions));
    return Object.assign(context, { sections, canRest: game.user.isGM && modEnabled(config, "stress") });
  }

  /** Sends one action and shows a refusal. */
  static async #send(action, payload) {
    return notifyTraitStoreResult(await sendTraitStoreRequest(action, payload));
  }

  /**
   * Steps a trait up once. A complication that goes past d12 takes its holder out, so the GM is told
   * here as the player's window already does (playtest PT-8.7).
   * @param {string} traitId
   */
  static async #stepUp(traitId) {
    const before = TraitTrackerApp.#trait(traitId);
    const wasPast = Boolean(before?.beyondD12);
    if ( !await TraitTrackerApp.#send("step", { traitId, steps: 1 }) ) return false;
    const after = TraitTrackerApp.#trait(traitId);
    if ( (after?.kind === "complication") && after.beyondD12 && !wasPast ) {
      ui.notifications.info(game.i18n.format("CORTEX.Assets.TakenOut", { name: after.name }));
    }
    return true;
  }

  /** @returns {object|undefined} the stored trait with this id */
  static #trait(traitId) {
    return getTraitStore().traits.find(t => t.id === traitId);
  }

  /**
   * Starts a recovery test on a complication (Recovering from Complications, pp. 37–38; #105): the
   * GM's pool gets d8 d8 and the complication's die, a d12 for one past d12.
   * @param {string} traitId
   * @returns {Promise<boolean>} whether the pool was set
   */
  static async startRecovery(traitId) {
    const trait = TraitTrackerApp.#trait(traitId);
    if ( !trait || (trait.kind !== "complication") ) return false;
    const actorKey = trait.holder?.kind === "actor" ? trait.holder.actorId : null;
    return startRecoveryTest({ track: "complication", actorKey, traitId }, trait.dice[0], trait.name);
  }

  static async #remove(traitId) {
    const trait = TraitTrackerApp.#trait(traitId);
    if ( !trait ) return;
    const yes = await DialogV2.confirm({
      window: { title: "CORTEX.Assets.Remove" },
      content: `<p>${foundry.utils.escapeHTML(game.i18n.format("CORTEX.Assets.RemoveConfirm", { name: trait.name }))}</p>`
    });
    if ( yes ) await TraitTrackerApp.#send("remove", { traitId });
  }

  static async #editNote(traitId) {
    const note = getTraitStore().notes[traitId] ?? "";
    const data = await DialogV2.input({
      window: { title: "CORTEX.Assets.Note" },
      content: `<div class="form-group"><label>${game.i18n.localize("CORTEX.Assets.Note")}</label>
        <div class="form-fields"><input type="text" name="note" maxlength="500" value="${foundry.utils.escapeHTML(note)}" autofocus></div></div>`,
      ok: { label: "CORTEX.Assets.Save", icon: "fa-solid fa-check" }
    });
    if ( data && (typeof data === "object") ) await TraitTrackerApp.#send("setNote", { traitId, note: String(data.note ?? "") });
  }

  static async #assign(traitId) {
    const data = await DialogV2.input({
      window: { title: "CORTEX.Assets.Assign" },
      content: `<div class="form-group"><label>${game.i18n.localize("CORTEX.Assets.Holder")}</label>
        <div class="form-fields"><select name="holder">${holderOptions(knownHolders())}</select></div></div>`,
      ok: { label: "CORTEX.Assets.Assign", icon: "fa-solid fa-check" }
    });
    if ( data && (typeof data === "object") ) await TraitTrackerApp.#send("assign", { traitId, holder: holderFrom(data.holder) });
  }

  /** Adds a complication, a GM asset, or an asset a PC buys for 1 PP. */
  static async #add(kind) {
    const i18n = game.i18n;
    const asset = kind === "asset";
    const content = `
      <div class="form-group"><label>${i18n.localize("CORTEX.Assets.Name")}</label>
        <div class="form-fields"><input type="text" name="name" required autofocus></div></div>
      <div class="form-group"><label>${i18n.localize("CORTEX.Assets.Die")}</label>
        <div class="form-fields">${sizeSelect(6)}</div></div>
      <div class="form-group"><label>${i18n.localize("CORTEX.Assets.Holder")}</label>
        <div class="form-fields"><select name="holder">${holderOptions(knownHolders(), { unassigned: !asset })}</select></div></div>
      ${asset ? `<div class="form-group"><label>${i18n.localize("CORTEX.Assets.Bought")}</label>
        <div class="form-fields"><input type="checkbox" name="bought"></div>
        <p class="hint">${i18n.localize("CORTEX.Assets.BoughtHint")}</p></div>` : ""}
      ${asset ? `<div class="form-group"><label>${i18n.localize("CORTEX.Assets.KeepForSession")}</label>
        <div class="form-fields"><input type="checkbox" name="keep"></div></div>` : ""}`;
    const data = await DialogV2.input({
      window: { title: asset ? "CORTEX.Assets.AddAsset" : "CORTEX.Assets.AddComplication" },
      content,
      ok: { label: "CORTEX.Assets.Add", icon: "fa-solid fa-plus" }
    });
    if ( !data || (typeof data !== "object") || !String(data.name ?? "").trim() ) return;
    const base = { id: foundry.utils.randomID(16), name: String(data.name).trim(), holder: holderFrom(data.holder) };
    if ( !asset ) return TraitTrackerApp.#send("addComplication", { ...base, size: Number(data.size) });
    if ( data.bought ) return TraitTrackerApp.#send("buyAsset", base);
    return TraitTrackerApp.#send("addAsset", { ...base, size: Number(data.size), keepForSession: Boolean(data.keep) });
  }

  /** Apply a restful scene to the participating PCs in one Foundry batch (Handbook p. 40). */
  static async #restfulScene(_event, button) {
    if ( !game.user.isGM || button.disabled ) return;
    button.disabled = true;
    try {
      const config = getGameConfig();
      const choices = [];
      for ( const holder of knownHolders().filter(h => h.pc) ) {
        const actor = fromUuidSync(holder.actorKey);
        const change = restStressChanges(config, actor.system.toObject());
        if ( change.ok && !Object.keys(change.value).length ) continue;
        choices.push(holder);
      }
      const i18n = game.i18n;
      if ( !choices.length ) return ui.notifications.info(i18n.localize("CORTEX.Sheet.RestEmpty"));
      const esc = foundry.utils.escapeHTML;
      // A PC out of the game is listed unticked and marked, so it isn't rested by accident (PT-10.9).
      const outLabel = i18n.localize("CORTEX.Sheet.Stress.OutOfGameShort");
      const inputs = choices.map((holder, i) => {
        const out = harmStatus(config, fromUuidSync(holder.actorKey).system).outOfGame;
        return `<label class="checkbox"><input type="checkbox" name="pc${i}" ${out ? "" : "checked"}>
        ${esc(holder.name)}${out ? ` (${esc(outLabel)})` : ""}</label>`;
      });
      const chosen = await DialogV2.input({
        window: { title: "CORTEX.Sheet.RestfulScene" },
        content: `<p>${i18n.localize("CORTEX.Sheet.RestParticipants")}</p>${inputs.join("")}`,
        ok: { label: "CORTEX.Sheet.RestSelected" }
      });
      if ( !chosen ) return;
      const operations = [];
      const current = getGameConfig();
      for ( const [i, holder] of choices.entries() ) {
        if ( !chosen[`pc${i}`] ) continue;
        const actor = fromUuidSync(holder.actorKey);
        if ( actor?.type !== "pc" ) continue;
        const change = restStressChanges(current, actor.system.toObject());
        if ( !change.ok ) return ui.notifications.warn(i18n.localize(`CORTEX.Character.Errors.${change.code}`));
        if ( !Object.keys(change.value).length ) continue;
        const operation = { action: "update", documentName: "Actor", updates: [{ _id: actor.id, system: { traits: change.value } }] };
        if ( actor.isToken ) operation.parent = actor.token;
        operations.push(operation);
      }
      if ( !operations.length ) return;
      if ( !await writeCompleteBatch(operations) ) return ui.notifications.error(i18n.localize("CORTEX.Assets.Errors.WRITE_FAILED"));
      ui.notifications.info(i18n.format("CORTEX.Sheet.RestDone", { count: operations.length }));
    } catch ( error ) {
      console.error(error);
      ui.notifications.error(game.i18n.localize("CORTEX.Assets.Errors.WRITE_FAILED"));
    } finally {
      button.disabled = false;
    }
  }

  /** End scene or End session, after a preview of what ends and what stays (PA2). */
  static async #end(period) {
    const store = getTraitStore();
    const preview = previewEnd(store, period, period === "session" ? relationshipActorFacts() : {});
    if ( !notifyTraitStoreResult(preview) ) return;
    const name = id => store.traits.find(t => t.id === id)?.name ?? id;
    const esc = foundry.utils.escapeHTML;
    const list = ids => (ids.length ? `<ul>${ids.map(id => `<li>${esc(name(id))}</li>`).join("")}</ul>`
      : `<p class="hint">${game.i18n.localize("CORTEX.Assets.None")}</p>`);
    const i18n = game.i18n;
    const content = `
      <h4>${i18n.localize("CORTEX.Assets.Preview.Ends")}</h4>${list(preview.value.removedIds)}
      <h4>${i18n.localize("CORTEX.Assets.Preview.Review")}</h4>${list(preview.value.reviewIds)}
      <p>${i18n.format("CORTEX.Assets.Preview.Boosts", { count: preview.value.boostsReset })}</p>`
      + (preview.value.expiringRelationships.length ? `<p>${i18n.format("CORTEX.Assets.Relationship.Expiring", {
        names: esc(preview.value.expiringRelationships
          .map(r => `${r.name} (${fromUuidSync(r.actorKey)?.name ?? r.actorKey})`).join(", "))
      })}</p>` : "");
    const title = period === "scene" ? "CORTEX.Assets.EndScene" : "CORTEX.Assets.EndSession";
    const yes = await DialogV2.confirm({ window: { title }, content });
    if ( yes ) await TraitTrackerApp.#send(period === "scene" ? "endScene" : "endSession", {});
  }

  /**
   * Turns a character's asset into a signature asset (RQ-077 A), with a growth mod on. The GM picks
   * the die, and the set when the character has several signature-asset sets: the growth mods rate
   * and price the new trait differently, and what it costs is kept by hand. Public, so Quench uses
   * the click's path; `choice` skips the dialog.
   * @param {string} traitId
   * @param {{setId: string, size: number}} [choice]
   * @returns {Promise<boolean>} whether it was made
   */
  static async makeSignatureAsset(traitId, choice) {
    const trait = TraitTrackerApp.#trait(traitId);
    if ( !trait ) return notifyTraitStoreResult({ ok: false, code: "TRAIT_NOT_FOUND" });
    const sets = signatureSetsFor(trait, getGameConfig());
    if ( !sets.length ) return notifyTraitStoreResult({ ok: false, code: "NO_SIGNATURE_ASSET_SET" });
    if ( !choice ) {
      const i18n = game.i18n;
      const esc = foundry.utils.escapeHTML;
      const setField = sets.length > 1
        ? `<div class="form-group"><label>${esc(i18n.localize("CORTEX.Assets.MakeSignature.Set"))}</label>
          <div class="form-fields"><select name="setId">${sets.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select></div></div>`
        : `<input type="hidden" name="setId" value="${esc(sets[0].id)}">`;
      const dieOptions = [`<option value="">${esc(i18n.localize("CORTEX.Assets.MakeSignature.ChooseDie"))}</option>`,
        ...DIE_SIZES.map(s => `<option value="${s}">d${s}</option>`)].join("");
      const data = await DialogV2.input({
        window: { title: "CORTEX.Assets.MakeSignature.Title" },
        content: `<p>${esc(i18n.format("CORTEX.Assets.MakeSignature.Intro", { name: trait.name }))}</p>
          <p class="hint">${esc(i18n.localize("CORTEX.Assets.MakeSignature.Hint"))}</p>${setField}
          <div class="form-group"><label>${esc(i18n.localize("CORTEX.Assets.Die"))}</label>
          <div class="form-fields"><select name="size">${dieOptions}</select></div></div>`,
        ok: { label: "CORTEX.Assets.MakeSignature.Make" }
      });
      if ( !data ) return false;
      if ( !data.size ) return notifyTraitStoreResult({ ok: false, code: "SIGNATURE_DIE_REQUIRED" });
      choice = { setId: data.setId, size: Number(data.size) };
    }
    return TraitTrackerApp.#send("makeSignatureAsset", {
      traitId, setId: choice.setId, size: choice.size, id: foundry.utils.randomID()
    });
  }

  /** Renders the open window again after the store changed. */
  static refresh() {
    const app = foundry.applications.instances.get(APP_ID);
    if ( app?.rendered ) app.render();
  }

  /** Opens the window for a GM. */
  static open() {
    if ( !game.user.isGM ) return;
    const app = foundry.applications.instances.get(APP_ID) ?? new TraitTrackerApp();
    return app.render({ force: true });
  }
}
