/**
 * Quench batch "cortex-prime.trait-store": the temporary trait store, its GM handler and the
 * tracker in Foundry (Decisions ADR-057, step 4.8a). Runs as a GM. The store and the bank are put
 * back after each test; every actor, scene and ledger entry the batch makes is deleted.
 * @module tests/quench/trait-store
 */

import {
  TRAIT_STORE_SETTING, getTraitStore, handleTraitStoreQuery, newActionId, sendTraitStoreRequest
} from "../../module/assets/trait-store.mjs";
import { BANK_SETTING, getBank } from "../../module/plot-points/accounts.mjs";
import TraitTrackerApp, { knownHolders } from "../../module/apps/trait-tracker-app.mjs";
import { addTraitToPool, openPoolBuilder, openPoolBuilderFor, pushStressToPool } from "../../module/apps/pool-builder.mjs";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { stressPoolChoices } from "../../module/rules/stress.mjs";
import { GAME_CONFIG_SETTING, getGameConfig, setGameConfig } from "../../module/config/settings.mjs";
import { changeDoomPool, DOOM_POOL_SETTING, getDoomPool } from "../../module/plot-points/doom-pool.mjs";
import { pcLayoutId } from "../../module/rules/actor-layout.mjs";
import { defaultGameConfig, poolTraitReport, traitSetById } from "../../module/rules/index.mjs";
import { postPoolRoll } from "../../module/dice/post-pool-roll.mjs";
import { applyCardChange } from "../../module/dice/card-actions.mjs";
import { rollPpData, settleRollPp } from "../../module/plot-points/roll-pp.mjs";
import { ASSET_EFFECTS_FLAG, CONSEQUENCE_FLAG, cardTraitContext, cardTraitFacts } from "../../module/assets/card-traits.mjs";
import ActorTraitsApp from "../../module/apps/actor-traits-app.mjs";
import { handleContestQuery } from "../../module/contest/relay.mjs";
import { prepareContestCardContext } from "../../module/contest/contest-card.mjs";
import { contestPpRecord } from "../../module/plot-points/contest-pp.mjs";
import { initialSystem } from "../../module/data/chat/contest-mapping.mjs";
import { applyResults, buildPool, createContest, resolve } from "../../module/rules/index.mjs";
import { POOL_ROLL_SCHEMA_VERSION } from "../../module/data/chat/pool-roll.mjs";

const SYSTEM_ID = "cortex-prime";
const TEST_FLAG = "quenchTraitStore";
const PREFIX = "[Quench Traits]";

/** @returns {Promise<Actor>} a flagged test actor */
function createActor(type, name, system = {}) {
  return Actor.implementation.create({ name: `${PREFIX} ${name}`, type, system, flags: { [SYSTEM_ID]: { [TEST_FLAG]: true } } });
}

/** @returns {Promise<{scene: Scene, guards: TokenDocument[]}>} a scene with two unlinked tokens of one GMC */
async function twoGuards() {
  const gmc = await createActor("gmc", "Guard");
  const scene = await getDocumentClass("Scene").create({ name: `${PREFIX} Docks`, flags: { [SYSTEM_ID]: { [TEST_FLAG]: true } } });
  const data = [];
  for ( const [i, name] of ["Guard A", "Guard B"].entries() ) {
    const token = await gmc.getTokenDocument({ x: 100 * (i + 1), y: 100, name, actorLink: false });
    data.push(token.toObject());
  }
  const guards = await scene.createEmbeddedDocuments("Token", data);
  return { scene, guards };
}

/** @returns {ChatMessage[]} the ledger entries not in `keep` */
function ledgerSince(keep) {
  return game.messages.filter(m => (m.type === "plotPoints") && !keep.has(m.id));
}

/** A pool die of a temporary trait, as the builder adds it. */
function traitDie(dieId, size, kind, traitId, label, actorId) {
  return { id: dieId, size, origin: "rating", source: { kind, traitId, label, actorId } };
}

/** A custom pool die. */
function customDie(dieId, size, label = "Edge") {
  return { id: dieId, size, origin: "rating", source: { kind: "custom", label } };
}

/** @returns {Promise<ChatMessage>} a roll card of `pool` with fixed results, paid for by `actor` (or the bank) */
function rollCard(pool, results, actor = null) {
  const speaker = actor ? ChatMessage.getSpeaker({ actor }) : { alias: "GM" };
  return postPoolRoll({ pool, results, speaker, pp: rollPpData({ pool, traitCost: null, actor }) });
}

/** A request made by hand, for retries and races. */
function request(action, payload, revision = getTraitStore().revision, actionId = newActionId()) {
  return { action, actionId, revision, payload };
}

/** @param {object} quench */
export function registerTraitStoreBatch(quench) {
  quench.registerBatch(
    "cortex-prime.trait-store",
    ({ describe, it, assert, before, afterEach, after }) => {
      let stored;
      let bank;
      let messages;
      let userPool;
      before(() => {
        userPool = foundry.utils.deepClone(game.user.getFlag(SYSTEM_ID, "pool") ?? null);
        stored = foundry.utils.deepClone(game.settings.get(SYSTEM_ID, TRAIT_STORE_SETTING).toObject());
        bank = getBank();
        messages = new Set(game.messages.map(m => m.id));
      });
      afterEach(async () => {
        await game.settings.set(SYSTEM_ID, TRAIT_STORE_SETTING, stored);
        await game.settings.set(SYSTEM_ID, BANK_SETTING, bank);
        const actors = game.actors.filter(a => a.getFlag(SYSTEM_ID, TEST_FLAG)).map(a => a.id);
        if ( actors.length ) await Actor.implementation.deleteDocuments(actors);
        const scenes = game.scenes.filter(s => s.getFlag(SYSTEM_ID, TEST_FLAG)).map(s => s.id);
        if ( scenes.length ) await getDocumentClass("Scene").deleteDocuments(scenes);
        const made = game.messages.filter(m => !messages.has(m.id)).map(m => m.id);
        if ( made.length ) await ChatMessage.implementation.deleteDocuments(made);
        if ( userPool ) await game.user.setFlag(SYSTEM_ID, "pool", userPool);
        else await game.user.unsetFlag(SYSTEM_ID, "pool");
      });
      after(() => {
        foundry.applications.instances.get("cortex-prime-trait-tracker")?.close();
        for ( const app of foundry.applications.instances.values() ) if ( app instanceof ActorTraitsApp ) app.close();
      });

      describe("two unlinked copies of one opponent", () => {
        it("a complication on one guard leaves the other alone; its note survives a step", async () => {
          const { guards } = await twoGuards();
          const [a, b] = guards.map(t => t.actor.uuid);
          assert.notEqual(a, b);
          const id = foundry.utils.randomID(16);
          let result = await sendTraitStoreRequest("addComplication", {
            id, name: "Dust-Blinded", size: 6, holder: { kind: "actor", actorId: a }
          });
          assert.isTrue(result.ok, result.code);
          result = await sendTraitStoreRequest("setNote", { traitId: id, note: "Affects sight." });
          assert.isTrue(result.ok, result.code);
          result = await sendTraitStoreRequest("step", { traitId: id, steps: 1 });
          assert.isTrue(result.ok, result.code);
          const store = getTraitStore();
          const trait = store.traits.find(t => t.id === id);
          assert.deepEqual(trait.dice, [8]);
          assert.equal(store.notes[id], "Affects sight.");
          assert.isFalse(store.traits.some(t => t.holder.actorId === b));
          const holders = knownHolders().map(h => h.actorKey);
          assert.include(holders, a);
          assert.include(holders, b);
          result = await sendTraitStoreRequest("step", { traitId: id, steps: -4 });
          assert.deepEqual(result.value.removedIds, [id]);
          assert.isUndefined(getTraitStore().notes[id]);
        });
      });

      describe("the GM handler", () => {
        it("refuses a tracker action from a player and a player's action for a character they don't own", async () => {
          // A real User (not saved): Foundry's ownership check calls its methods
          const player = new User.implementation({
            _id: "quenchPlayer0000", name: "Player", role: CONST.USER_ROLES.PLAYER
          });
          const pc = await createActor("pc", "Ana", { plotPoints: 2 });
          const before = getTraitStore().revision;
          let result = await handleTraitStoreQuery(request("addComplication", {
            id: foundry.utils.randomID(16), name: "Winded", size: 6, holder: { kind: "unassigned" }
          }), { user: player });
          assert.deepEqual(result, { ok: false, code: "GM_ONLY" });
          result = await handleTraitStoreQuery(request("buyAsset", {
            id: foundry.utils.randomID(16), name: "Rope", holder: { kind: "actor", actorId: pc.uuid }
          }), { user: player });
          assert.deepEqual(result, { ok: false, code: "NOT_YOUR_CHARACTER" });
          assert.equal(getTraitStore().revision, before);
          assert.equal(pc.system.plotPoints, 2);
        });

        it("two requests made against the same revision: one is done, the other is stale", async () => {
          const revision = getTraitStore().revision;
          const make = name => request("addComplication", {
            id: foundry.utils.randomID(16), name, size: 6, holder: { kind: "unassigned" }
          }, revision);
          const results = await Promise.all([
            handleTraitStoreQuery(make("First"), { user: game.user }),
            handleTraitStoreQuery(make("Second"), { user: game.user })
          ]);
          assert.deepEqual(results.map(r => r.ok), [true, false]);
          assert.equal(results[1].code, "STALE_REVISION");
          assert.equal(getTraitStore().revision, revision + 1);
        });
      });

      describe("buying an asset (one batch write)", () => {
        it("writes the asset, the balance and one ledger entry; a retry changes nothing", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 2 });
          const req = request("buyAsset", { id: foundry.utils.randomID(16), name: "Rope", holder: { kind: "actor", actorId: pc.uuid } });
          const first = await handleTraitStoreQuery(req, { user: game.user });
          assert.isTrue(first.ok, first.code);
          assert.equal(pc.system.plotPoints, 1);
          assert.lengthOf(getTraitStore().traits.filter(t => t.id === req.payload.id), 1);
          const entries = ledgerSince(messages);
          assert.lengthOf(entries, 1);
          assert.equal(entries[0].system.reason, "ASSET_CREATE");
          assert.equal(entries[0].system.balance, 1);
          const again = await handleTraitStoreQuery(req, { user: game.user });
          assert.isTrue(again.ok);
          assert.isTrue(again.value.replayed);
          assert.equal(pc.system.plotPoints, 1);
          assert.lengthOf(ledgerSince(messages), 1);
          assert.lengthOf(getTraitStore().traits.filter(t => t.id === req.payload.id), 1);
        });

        it("refuses an unaffordable purchase without changing the store, the balance or the ledger", async () => {
          const pc = await createActor("pc", "Broke", { plotPoints: 0 });
          const before = getTraitStore();
          const result = await sendTraitStoreRequest("buyAsset", {
            id: foundry.utils.randomID(16), name: "Rope", holder: { kind: "actor", actorId: pc.uuid }
          });
          assert.deepEqual(result, { ok: false, code: "PP_INSUFFICIENT" });
          assert.deepEqual(getTraitStore(), before);
          assert.equal(pc.system.plotPoints, 0);
          assert.lengthOf(ledgerSince(messages), 0);
        });

        it("works as the first write in a world with no stored store", async () => {
          const doc = game.settings.get(SYSTEM_ID, TRAIT_STORE_SETTING, { document: true });
          if ( doc?._id ) await doc.delete();
          assert.equal(getTraitStore().revision, 0);
          const pc = await createActor("pc", "First", { plotPoints: 1 });
          const result = await sendTraitStoreRequest("buyAsset", {
            id: foundry.utils.randomID(16), name: "Lantern", holder: { kind: "actor", actorId: pc.uuid }
          });
          assert.isTrue(result.ok, result.code);
          assert.equal(getTraitStore().revision, 1);
          assert.equal(pc.system.plotPoints, 0);
          assert.isOk(game.settings.get(SYSTEM_ID, TRAIT_STORE_SETTING, { document: true })?._id);
        });

        it("a GMC's bought asset has no bank price (RQ-043): it is made, the bank is unchanged and no entry is posted", async () => {
          await game.settings.set(SYSTEM_ID, BANK_SETTING, 2);
          const gmc = await createActor("gmc", "Boss");
          const result = await sendTraitStoreRequest("buyAsset", {
            id: foundry.utils.randomID(16), name: "Net", holder: { kind: "actor", actorId: gmc.uuid }
          });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(result.value.warnings, ["BANK_SPEND_NOT_LISTED"]);
          assert.equal(getBank(), 2);
          assert.lengthOf(ledgerSince(messages), 0);
          assert.isTrue(getTraitStore().traits.some(t => t.holder.actorId === gmc.uuid));
        });
      });

      describe("End scene", () => {
        it("ends the scene's traits and keeps an unassigned complication for review", async () => {
          const alarm = foundry.utils.randomID(16);
          const smoke = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: alarm, name: "Alarm Raised", size: 8, holder: { kind: "unassigned" } });
          await sendTraitStoreRequest("addAsset", { id: smoke, name: "Smoke", size: 6, holder: { kind: "scene" } });
          const result = await sendTraitStoreRequest("endScene", {});
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(result.value.removedIds, [smoke]);
          const ids = getTraitStore().traits.map(t => t.id);
          assert.include(ids, alarm);
          assert.notInclude(ids, smoke);
        });
      });

      describe("hitches on a player's roll (step 4.8b)", () => {
        it("a hitch steps the roller's d4 complication up: it stays, and both plot points wait for one Settle", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const winded = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: winded, name: "Winded", size: 4, holder: { kind: "actor", actorId: pc.uuid } });
          const pool = [traitDie("d1", 4, "complication", winded, "Winded", pc.uuid), customDie("d2", 8), customDie("d3", 6)];
          const message = await rollCard(pool, [1, 5, 4], pc);
          assert.deepEqual(message.system.pp.poolLines.map(l => l.reason), ["D4_COMPLICATION"]);
          const result = await sendTraitStoreRequest("activateHitches", {
            messageId: message.id, allocations: [{ hitchIds: ["d1"], target: { kind: "existing", traitId: winded } }], finish: true
          });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(getTraitStore().traits.find(t => t.id === winded)?.dice, [6]);
          assert.equal(message.system.rolled[0].state, "hitch-activated");
          assert.deepEqual(message.system.pp.otherLines.map(l => l.reason), ["HITCH_COMPLICATION"]);
          assert.isTrue(message.getFlag(SYSTEM_ID, "hitchesDone"));
          assert.equal(pc.system.plotPoints, 1);
          await applyCardChange(message, { action: "confirm" });
          const settled = await settleRollPp(message);
          assert.isTrue(settled.ok, settled.code);
          assert.equal(pc.system.plotPoints, 3);
          assert.lengthOf(ledgerSince(messages), 1);
          const again = await sendTraitStoreRequest("activateHitches", { messageId: message.id, allocations: [], finish: true });
          assert.deepEqual(again, { ok: false, code: "HITCHES_DONE" });
        });

        it("declining removes the roller's used d4 complication; a new complication from a hitch on a settled card pays at once", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 0 });
          const winded = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: winded, name: "Winded", size: 4, holder: { kind: "actor", actorId: pc.uuid } });
          const pool = [traitDie("d1", 4, "complication", winded, "Winded", pc.uuid), customDie("d2", 8), customDie("d3", 6)];
          const declined = await rollCard(pool, [3, 1, 4], pc);
          const result = await sendTraitStoreRequest("activateHitches", { messageId: declined.id, allocations: [], finish: true });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(result.value.removedIds, [winded]);
          assert.isFalse(getTraitStore().traits.some(t => t.id === winded));

          const card = await rollCard([customDie("d1", 8), customDie("d2", 6), customDie("d3", 10)], [1, 4, 7], pc);
          await card.update({ "system.pp.settled": true });
          const made = await sendTraitStoreRequest("activateHitches", {
            messageId: card.id, finish: true,
            allocations: [{ hitchIds: ["d1"], target: { kind: "new", id: foundry.utils.randomID(16), name: "Ankle", holder: { kind: "actor", actorId: pc.uuid } } }]
          });
          assert.isTrue(made.ok, made.code);
          assert.equal(pc.system.plotPoints, 1);
          assert.lengthOf(card.system.pp.otherLines, 0);
          const entries = ledgerSince(messages);
          assert.lengthOf(entries, 1);
          assert.equal(entries[0].system.reason, "HITCH_COMPLICATION");
        });
      });

      describe("hitches into the doom pool (Doom Pool (MOD), DM-03 to DM-05; RQ-065, RQ-066)", () => {
        let config, stored;
        before(() => {
          config = getGameConfig();
          stored = game.settings.storage.get("world").getSetting(`${SYSTEM_ID}.${DOOM_POOL_SETTING}`) ? getDoomPool() : null;
        });
        after(async () => {
          if ( stored ) await game.settings.set(SYSTEM_ID, DOOM_POOL_SETTING, stored);
          else await game.settings.storage.get("world").getSetting(`${SYSTEM_ID}.${DOOM_POOL_SETTING}`)?.delete();
          await setGameConfig(config);
        });

        it("a single hitch on a d10 adds a d10, several hitches act once, and the roller's PP waits for Settle", async () => {
          const draft = getGameConfig();
          draft.mods.doomPool = { enabled: true };
          assert.isTrue((await setGameConfig(draft)).ok);
          await game.settings.set(SYSTEM_ID, DOOM_POOL_SETTING, [10, 10]);
          const pc = await createActor("pc", "Ana", { plotPoints: 0 });
          const message = await rollCard([customDie("d1", 10), customDie("d2", 8), customDie("d3", 6)], [1, 5, 4], pc);
          const several = await rollCard([customDie("d1", 10), customDie("d2", 8), customDie("d3", 6)], [1, 1, 4], pc);
          const [result, edit] = await Promise.all([
            sendTraitStoreRequest("activateHitches", {
              messageId: message.id, allocations: [{ hitchIds: ["d1"], target: { kind: "doom" } }], finish: true
            }),
            changeDoomPool("add", { size: 6 })
          ]);
          assert.isTrue(result.ok, result.code);
          assert.isTrue(edit.ok, edit.code);
          assert.deepEqual(getDoomPool(), [6, 10, 10, 10]);
          assert.equal(message.system.rolled[0].state, "hitch-activated");
          assert.deepEqual(message.system.pp.otherLines.map(l => l.reason), ["HITCH_DOOM"]);
          assert.lengthOf(game.messages.filter(m => !messages.has(m.id) && m.content.includes("cp-doom-entry")), 2);
          await applyCardChange(message, { action: "confirm" });
          assert.isTrue((await settleRollPp(message)).ok);
          assert.equal(pc.system.plotPoints, 1);

          // RQ-065 A and RQ-066 A: several hitches act once per roll; the larger steps, the rest step again.
          const feed = (hitchIds, stepSize, finish = false) => sendTraitStoreRequest("activateHitches", {
            messageId: several.id, allocations: [{ hitchIds, target: { kind: "doom", stepSize } }], finish
          });
          assert.deepEqual(await feed(["d1", "d2"], 10), { ok: false, code: "DOOM_D12_STEP" });
          assert.deepEqual(await feed(["d2"], 6), { ok: false, code: "DOOM_STEP_SMALLER" });
          const stepped = await feed(["d2"], 10);
          assert.isTrue(stepped.ok, stepped.code);
          assert.deepEqual(getDoomPool(), [6, 10, 10, 12]);
          assert.deepEqual(several.system.pp.otherLines.map(l => [l.reason, l.label]), [["HITCH_DOOM", "d10 → d12"]]);
          assert.deepEqual(await feed(["d1"], null, true), { ok: false, code: "DUPLICATE_TARGET" });
        });

        it("RQ-079 A: a botch feeds the doom pool with every die and pays no PP", async () => {
          const draft = getGameConfig();
          draft.mods.doomPool = { enabled: true };
          assert.isTrue((await setGameConfig(draft)).ok);
          await game.settings.set(SYSTEM_ID, DOOM_POOL_SETTING, [6, 6]);
          const pc = await createActor("pc", "Ana", { plotPoints: 0 });
          const botch = await rollCard([customDie("d1", 8), customDie("d2", 6)], [1, 1], pc);
          const result = await sendTraitStoreRequest("activateHitches", {
            messageId: botch.id, allocations: [{ hitchIds: ["d1", "d2"], target: { kind: "doom" } }], finish: true
          });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(getDoomPool(), [6, 6, 10]);
          assert.deepEqual(botch.system.rolled.map(d => d.state), ["hitch-activated", "hitch-activated"]);
          assert.deepEqual(botch.system.pp.otherLines, []);
          assert.equal(pc.system.plotPoints, 0);
        });
      });

      describe("pushed stress (Pushing Stress, MOD, p. 40; RQ-071 A)", () => {
        it("pushes stress for 1 PP, steps it up after the roll, and once more for a hitch the GM puts on it", async () => {
          const config = getGameConfig();
          const pushing = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          pushing.mods.pushingStress = { enabled: true };
          const stress = pushing.traitSets.at(-1);
          const typeId = stress.traits[0].id;
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, pushing);
          const builder = await openPoolBuilder();
          try {
            const pc = await createActor("pc", "Ana", {
              plotPoints: 1, traits: { [stress.id]: { entries: [{ id: foundry.utils.randomID(16), defId: typeId, dice: [8] }] } }
            });
            const fatigue = () => pc.system.toObject().traits[stress.id].entries[0];
            await pc.sheet.render({ force: true });
            assert.isOk(pc.sheet.element.querySelector(`[data-set-id="${stress.id}"] [data-action="pushStress"]`));
            await pc.sheet.close();
            await game.user.unsetFlag(SYSTEM_ID, "pool");

            assert.isTrue(await pushStressToPool(pc, stress.id, typeId, { open: false }));
            const first = await builder.rollPool([5]);
            assert.equal(first.system.rolled[0].source.kind, "pushedStress");
            assert.equal(first.speaker.actor, pc.id);
            assert.deepEqual(first.system.pp.poolLines.map(l => l.reason), ["PUSH_STRESS"]);
            assert.isTrue(first.getFlag(SYSTEM_ID, "hitchesDone"), "no hitches: the roll finishes itself");
            assert.deepEqual(fatigue().dice, [10]);
            assert.lengthOf(builder.pool, 0, "the pushed die leaves the kept pool");

            assert.isTrue(await pushStressToPool(pc, stress.id, typeId, { open: false }));
            await builder.addDie(6, "Edge");
            const second = await builder.rollPool([5, 1]);
            assert.notOk(second.getFlag(SYSTEM_ID, "hitchesDone"));
            const hitch = second.system.rolled.find(d => d.hitch);
            const result = await sendTraitStoreRequest("activateHitches", {
              messageId: second.id, allocations: [{ hitchIds: [hitch.id], target: { kind: "pushedStress" } }], finish: true
            });
            assert.isTrue(result.ok, result.code);
            assert.deepEqual(fatigue().dice, [12]);
            assert.isTrue(fatigue().takenOut, "d10 up twice goes past d12: stressed out");
            assert.deepEqual(second.system.pp.otherLines.map(l => l.reason), ["HITCH_PUSHED_STRESS"]);
            assert.equal(second.getFlag(SYSTEM_ID, "pushedStressSteps"), 1);
            assert.equal(result.value.pushedStress.stressedOut, true);
          } finally {
            await builder.close();
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });
      });

      describe("stress in a roll (Stress, MOD, p. 39; RQ-059)", () => {
        it("offers another PC's stress to the pool, flags a second type, and pays the roller for their own d4", async () => {
          const config = getGameConfig();
          const withStress = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          const stress = withStress.traitSets.at(-1);
          stress.traits.push({ ...stress.traits[0], id: foundry.utils.randomID(16), name: "Fear" });
          const [fatigueId, fearId] = stress.traits.map(t => t.id);
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, withStress);
          const builder = await openPoolBuilder();
          try {
            const entry = (defId, die) => ({ id: foundry.utils.randomID(16), defId, dice: [die] });
            const hurt = await createActor("pc", "Bea", { traits: { [stress.id]: { entries: [entry(fatigueId, 8), entry(fearId, 6)] } } });
            await game.user.unsetFlag(SYSTEM_ID, "pool");
            await builder.render({ force: true });
            const fatigue = `${hurt.uuid}#${fatigueId}`;
            assert.isOk(builder.element.querySelector(`[data-action="addTemporaryTrait"][data-trait-id="${fatigue}"]`));
            assert.isTrue(await builder.addTemporaryTrait(fatigue));
            assert.isFalse(await builder.addTemporaryTrait(fatigue), "once per type");
            assert.isTrue(await builder.addTemporaryTrait(`${hurt.uuid}#${fearId}`));
            const card = await builder.rollPool([5, 3]);
            assert.deepEqual(card.system.rolled.map(d => d.source.kind), ["stress", "stress"]);
            const second = card.system.pp.poolWarnings.find(w => w.code === "SECOND_STRESS_TYPE");
            assert.isOk(second, JSON.stringify(card.system.pp.poolWarnings));
            assert.include(second, { label: `${hurt.name}: Fear`, actorId: hurt.uuid });
            await game.user.unsetFlag(SYSTEM_ID, "pool");

            const own = await createActor("pc", "Cal", { plotPoints: 0, traits: { [stress.id]: { entries: [entry(fatigueId, 4)] } } });
            const mine = stressPoolChoices(withStress,
              [{ actorKey: own.uuid, name: own.name, system: own.system.toObject() }], own.uuid);
            assert.deepEqual(mine.map(c => [c.group, c.size, c.d4Gain]), [["own", 4, true]]);
          } finally {
            await builder.close();
            await game.user.unsetFlag(SYSTEM_ID, "pool");
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });
      });

      describe("a doom roll (Doom Pool, MOD, p. 32, rule 6; RQ-068 A)", () => {
        it("the GM rolls doom dice from the builder; for a test they stay in the pool and 1s are opportunities", async () => {
          const config = getGameConfig();
          const world = game.settings.storage.get("world");
          const stored = world.getSetting(`${SYSTEM_ID}.${DOOM_POOL_SETTING}`) ? getDoomPool() : null;
          const draft = getGameConfig();
          draft.mods.doomPool = { enabled: true };
          assert.isTrue((await setGameConfig(draft)).ok);
          await game.settings.set(SYSTEM_ID, DOOM_POOL_SETTING, [6, 8, 10]);
          await game.user.unsetFlag(SYSTEM_ID, "pool");
          const builder = await openPoolBuilder();
          try {
            await builder.render({ force: true });
            for ( const id of ["doom.0", "doom.1", "doom.2"] ) {
              assert.isOk(builder.element.querySelector(`[data-action="addTemporaryTrait"][data-trait-id="${id}"]`), id);
            }
            assert.isTrue(await builder.addTemporaryTrait("doom.0"));
            assert.isFalse(await builder.addTemporaryTrait("doom.0"), "each doom die once");
            assert.isTrue(await builder.addTemporaryTrait("doom.2"));
            const card = await builder.rollPool([1, 7]);
            assert.deepEqual(card.system.rolled.map(d => [d.source.kind, d.size]), [["doom", 6], ["doom", 10]]);
            assert.deepEqual(getDoomPool(), [6, 8, 10], "a test's doom roll leaves the pool as it was");
            assert.isTrue(card.system.rolled[0].hitch, "a 1 on a doom die is an opportunity for the players");
          } finally {
            await builder.close();
            await game.user.unsetFlag(SYSTEM_ID, "pool");
            if ( stored ) await game.settings.set(SYSTEM_ID, DOOM_POOL_SETTING, stored);
            else await world.getSetting(`${SYSTEM_ID}.${DOOM_POOL_SETTING}`)?.delete();
            await setGameConfig(config);
          }
        });
      });

      describe("opportunities on the GM's roll (step 4.8b)", () => {
        it("steps a complication down for 1 PP, writing the store, the balance, the entry and the card together", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 2 });
          const alarm = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: alarm, name: "Alarm Raised", size: 8, holder: { kind: "unassigned" } });
          const card = await rollCard([customDie("d1", 8, "Guards"), customDie("d2", 6, "Guards"), customDie("d3", 10, "Guards")], [1, 1, 6]);
          assert.equal(card.system.pp.payer.kind, "bank");
          const result = await sendTraitStoreRequest("useOpportunities", {
            messageId: card.id, actorKey: pc.uuid,
            uses: [{ opportunityIds: ["d1", "d2"], direction: "down", target: { kind: "temporary", traitId: alarm } }]
          });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(getTraitStore().traits.find(t => t.id === alarm)?.dice, [4]);
          assert.equal(pc.system.plotPoints, 1);
          assert.deepEqual(card.system.rolled.map(d => d.state), ["hitch-activated", "hitch-activated", "available"]);
          const entries = ledgerSince(messages);
          assert.lengthOf(entries, 1);
          assert.equal(entries[0].system.reason, "OPPORTUNITY");
          assert.equal(entries[0].system.messageRef, card.id);
        });
      });

      describe("the pool builder's temporary traits (step 4.8b)", () => {
        it("lists a complication, adds it once as one die, and the card stores the die as rolled", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const id = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id, name: "Dust-Blinded", size: 6, holder: { kind: "actor", actorId: pc.uuid } });
          await game.user.unsetFlag(SYSTEM_ID, "pool");
          const builder = await openPoolBuilder();
          assert.isOk(builder.element.querySelector(`[data-action="addTemporaryTrait"][data-trait-id="${id}"]`));
          assert.isTrue(await builder.addTemporaryTrait(id));
          assert.isFalse(await builder.addTemporaryTrait(id));
          assert.lengthOf(builder.pool, 1);
          assert.deepInclude(builder.pool[0].source, { kind: "complication", traitId: id, actorId: pc.uuid });
          const message = await builder.rollPool([5]);
          await sendTraitStoreRequest("step", { traitId: id, steps: 1 });
          assert.equal(message.system.pool[0].size, 6);
          assert.equal(message.system.rolled[0].source.traitId, id);
          await builder.close();
        });
      });

      describe("the test and contest card (step 4.8c)", () => {
        const act = async (message, action, payload = {}) => {
          const result = await handleContestQuery(
            { action, messageId: message.id, revision: message.system.revision, payload }, { user: game.user }
          );
          assert.isTrue(result.ok, `${action}: ${result.code}`);
        };
        const side = (key, actor) => ({ key, userId: null, actorUuid: actor?.uuid ?? null, label: actor?.name ?? key });
        const newItems = offered => offered.map(o => ({
          key: o.key, target: { kind: "new", id: foundry.utils.randomID(16), name: `Hurt ${o.key}` }
        }));

        /** A test for `pc` against the GM's difficulty roll: d10:7, d8:6 for 13, the d8 that rolled 2 as effect die. */
        async function rolledTest(pc) {
          const pool = buildPool([10, 8, 8].map((size, i) => ({ size, source: { kind: "trait", label: `Die ${i + 1}` } })));
          const rolled = applyResults(pool, [7, 6, 2]);
          const selection = {
            totalIds: [rolled[0].id, rolled[1].id], effectDieIds: [rolled[2].id], extraResultsPaid: 0, extraEffectDicePaid: 0, keepLimit: 2
          };
          const card = await ChatMessage.implementation.create({ type: "poolRoll", system: {
            schemaVersion: POOL_ROLL_SCHEMA_VERSION, pool, rolled, selection, resolution: resolve(rolled, selection), state: "resolved"
          } });
          const started = await handleContestQuery({
            action: "start", type: "test", difficultyMessageId: card.id, difficultyLevel: null, sides: [side("roller", pc), side("setter")]
          }, { user: game.user });
          assert.isTrue(started.ok, started.code);
          return game.messages.get(started.value.messageId);
        }

        async function startTest(pc, difficulty) {
          const started = await handleContestQuery({
            action: "start", type: "test", difficulty, sides: [side("roller", pc), side("setter")]
          }, { user: game.user });
          assert.isTrue(started.ok, started.code);
          return game.messages.get(started.value.messageId);
        }

        it("a PC beats a GMC: the loser's complications are given once; the winner's spare die makes an asset once", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const gmc = await createActor("gmc", "Thug");
          const system = initialSystem({
            type: "contest", state: createContest().value, startedBy: game.user.id,
            sides: [side("initiator", pc), side("opposition", gmc)]
          }).value;
          const message = await ChatMessage.implementation.create({ type: "contest", system });
          await act(message, "add-roll", { side: "initiator", total: 15, effectSizes: [10, 8] });
          await act(message, "add-roll", { side: "opposition", total: 12, effectSizes: [6] });
          assert.lengthOf(cardTraitFacts(message, game.user).offered, 0, "nothing before the winner's pick");
          await act(message, "use-against-loser", { effectIds: ["e1"] });
          const facts = cardTraitFacts(message, game.user);
          assert.equal(facts.holderKey, gmc.uuid);
          assert.isAbove(facts.offered.length, 0);
          assert.deepEqual(facts.assetEffects.map(e => e.size), [8]);
          assert.deepInclude(cardTraitContext(message), { applied: false });

          let result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items: newItems(facts.offered) });
          assert.isTrue(result.ok, result.code);
          const given = getTraitStore().traits.filter(t => t.holder.actorId === gmc.uuid);
          assert.deepEqual(given.map(t => t.origin), facts.offered.map(o => o.cause));
          assert.deepEqual(given.map(t => t.dice[0]), facts.offered.map(o => o.size));
          assert.deepEqual(message.getFlag(SYSTEM_ID, CONSEQUENCE_FLAG), facts.offered.map(o => o.key));
          assert.isNull(cardTraitContext(message).apply);
          result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items: newItems(facts.offered) });
          assert.deepEqual(result, { ok: false, code: "CONSEQUENCE_APPLIED" });

          const effectId = facts.assetEffects[0].id;
          const asset = { messageId: message.id, effectId, id: foundry.utils.randomID(16), name: "Higher Ground", origin: "effect" };
          result = await sendTraitStoreRequest("createEffectAsset", asset);
          assert.isTrue(result.ok, result.code);
          assert.deepInclude(getTraitStore().traits.find(t => t.id === asset.id), { kind: "asset", dice: [8], origin: "effect" });
          assert.equal(getTraitStore().traits.find(t => t.id === asset.id).holder.actorId, pc.uuid);
          assert.deepEqual(message.getFlag(SYSTEM_ID, ASSET_EFFECTS_FLAG), [effectId]);
          result = await sendTraitStoreRequest("createEffectAsset", { ...asset, id: foundry.utils.randomID(16) });
          assert.deepEqual(result, { ok: false, code: "EFFECT_DIE_USED" });
          assert.equal(pc.system.plotPoints, 1);
        });

        it("RQ-070 C: the GM gives a failed test's harm as stress of the PC's type, and a missing trauma refuses it all", async () => {
          const config = getGameConfig();
          let harm = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          harm = addHarmTrack(harm, "trauma", "Wounds", () => foundry.utils.randomID(16));
          harm.traitSets.find(set => set.features.trauma).traits[0].name = "Wounds";
          const stress = harm.traitSets.find(set => set.features.stress);
          const typeId = stress.traits[0].id;
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, harm);
          try {
            const pc = await createActor("pc", "Ana", {
              plotPoints: 1, traits: { [stress.id]: { entries: [{ id: foundry.utils.randomID(16), defId: typeId, dice: [8] }] } }
            });
            const fatigue = () => pc.system.toObject().traits[stress.id].entries[0];
            const message = await startTest(pc, 12);
            await act(message, "add-roll", { side: "roller", total: 10, effectSizes: [6] });
            const item = { key: "failedTest", target: { kind: "stress", setId: stress.id, typeId } };
            let result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items: [item] });
            assert.isTrue(result.ok, result.code);
            assert.deepEqual(fatigue().dice, [10], "d8 stress and a d6 hit steps up");
            assert.deepEqual(message.getFlag(SYSTEM_ID, CONSEQUENCE_FLAG), ["failedTest"]);
            assert.lengthOf(getTraitStore().traits.filter(t => t.holder.actorId === pc.uuid), 0, "no complication");

            await pc.update({ [`system.traits.${stress.id}.entries`]: [{ ...fatigue(), dice: [12] }] });
            const second = await startTest(pc, 12);
            await act(second, "add-roll", { side: "roller", total: 10, effectSizes: [6] });
            result = await sendTraitStoreRequest("applyConsequence", { messageId: second.id, items: [item] });
            assert.deepEqual(result, { ok: false, code: "NO_MATCHING_TRAUMA" });
            assert.deepEqual(fatigue().dice, [12]);
            assert.notOk(second.getFlag(SYSTEM_ID, CONSEQUENCE_FLAG), "a refusal writes nothing");
          } finally {
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });

        it("RQ-074 A: a failed test, not high stakes, offers stress at the opposition's effect die beside the d6", async () => {
          const config = getGameConfig();
          const harm = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          const stress = harm.traitSets.find(set => set.features.stress);
          const typeId = stress.traits[0].id;
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, harm);
          try {
            const pc = await createActor("pc", "Ana", { plotPoints: 1 });
            const message = await rolledTest(pc);
            await act(message, "add-roll", { side: "roller", total: 10, effectSizes: [6] });
            const facts = cardTraitFacts(message, game.user);
            const effectId = message.system.flow.oppositionEffects[0].id;
            assert.deepEqual(facts.offered, [
              { key: `failedTestHarm:${effectId}`, size: 8, cause: "failedTestHarm", required: false },
              { key: "failedTest", size: 6, cause: "failedTest", required: false }
            ]);
            let result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items: [
              { key: `failedTestHarm:${effectId}`, target: { kind: "new", id: foundry.utils.randomID(16), name: "Hurt" } }
            ] });
            assert.deepEqual(result, { ok: false, code: "HARM_NEEDS_STRESS" });
            result = await sendTraitStoreRequest("applyConsequence", { messageId: message.id, items: [
              { key: `failedTestHarm:${effectId}`, target: { kind: "stress", setId: stress.id, typeId } }
            ] });
            assert.isTrue(result.ok, result.code);
            assert.deepEqual(pc.system.toObject().traits[stress.id].entries.find(e => e.defId === typeId).dice, [8]);
            assert.equal(pc.system.plotPoints, 1, "no PP moves");
            assert.lengthOf(cardTraitFacts(message, game.user).offered.filter(o => o.key === "failedTest"), 1, "the d6 is still there");

            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
            assert.deepEqual(cardTraitFacts(message, game.user).offered.map(o => o.key), ["failedTest"], "Stress off: only the d6");
          } finally {
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });

        it("ST-PT1 the owner may take stress instead on a failed high-stakes test; a given consequence retires it", async function() {
          const player = game.users.find(u => !u.isGM);
          if ( !player ) this.skip();
          const config = getGameConfig();
          const harm = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          const stress = harm.traitSets.find(set => set.features.stress);
          const typeId = stress.traits[0].id;
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, harm);
          try {
            const pc = await createActor("pc", "Ana", { plotPoints: 1 });
            await pc.update({ [`ownership.${player.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
            const failed = async () => {
              const message = await rolledTest(pc);
              await act(message, "set-high-stakes", { highStakes: true });
              await act(message, "add-roll", { side: "roller", total: 10, effectSizes: [6] });
              return message;
            };
            const asPlayer = (message, payload) => handleContestQuery(
              { action: "stay-in", messageId: message.id, revision: message.system.revision, payload }, { user: player }
            );
            const message = await failed();
            const offer = prepareContestCardContext(message, player).pp.offer;
            assert.isTrue(offer.stress);
            assert.isNull(offer.test, "the GM's answers aren't shown to the player");
            assert.equal(offer.text, game.i18n.format("CORTEX.PlotPoints.StayIn.Stress", { sizes: "d8" }));
            assert.deepEqual(await asPlayer(message, { overflowApplies: false, usedAgainst: [message.system.flow.oppositionEffects[0].id] }), { ok: false, code: "PP_GM_ONLY" });
            const taken = await asPlayer(message, {});
            assert.isTrue(taken.ok, taken.code);
            assert.deepInclude(contestPpRecord(message).stayIn, { side: "roller", route: "stress", stress: true, userId: player.id });
            assert.equal(pc.system.plotPoints, 1);
            assert.notOk(prepareContestCardContext(message, player).pp.offer, "taken once");

            const second = await failed();
            const effectId = second.system.flow.oppositionEffects[0].id;
            const given = await sendTraitStoreRequest("applyConsequence", { messageId: second.id, items: [
              { key: `failedTestHarm:${effectId}`, target: { kind: "stress", setId: stress.id, typeId } }
            ] });
            assert.isTrue(given.ok, given.code);
            assert.notOk(prepareContestCardContext(second, player)?.pp?.offer, "retired for the owner");
            assert.notOk(prepareContestCardContext(second, game.user)?.pp?.offer, "retired for the GM");
            assert.deepEqual(await asPlayer(second, {}), { ok: false, code: "PP_CONSEQUENCE_GIVEN" });
            const gm = await handleContestQuery({ action: "stay-in", messageId: second.id, revision: second.system.revision, payload: {} }, { user: game.user });
            assert.deepEqual(gm, { ok: false, code: "PP_CONSEQUENCE_GIVEN" });
          } finally {
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });

        it("ST-PT2 a stressed-out PC's roll warns the GM, who may roll anyway", async () => {
          const config = getGameConfig();
          const harm = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", () => foundry.utils.randomID(16));
          const stress = harm.traitSets.find(set => set.features.stress);
          const typeId = stress.traits[0].id;
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, harm);
          let builder = null;
          try {
            const pc = await createActor("pc", "Ana", {
              traits: { [stress.id]: { entries: [{ id: foundry.utils.randomID(16), defId: typeId, dice: [12], takenOut: true }] } }
            });
            const message = await startTest(pc, 9);
            await game.user.unsetFlag(SYSTEM_ID, "pool");
            builder = await openPoolBuilderFor({ messageId: message.id, side: "roller", rollIndex: 0 });
            await builder.addDie(8, "Edge");
            const context = await builder._prepareContext({});
            assert.deepEqual(context.destination.stressedOut, {
              blocked: false, text: game.i18n.format("CORTEX.Builder.StressedOutGm", { name: pc.name })
            });
            assert.include(context.buttons[0], { label: "CORTEX.Builder.RollAnyway", disabled: false });
            assert.isOk(await builder.rollPool([5]), "the GM's override rolls");

            const back = { ...pc.system.toObject().traits[stress.id].entries[0] };
            delete back.takenOut;
            await pc.update({ [`system.traits.${stress.id}.entries`]: [back] });
            const again = await startTest(pc, 9);
            await builder.aimAt({ messageId: again.id, side: "roller", rollIndex: 0 });
            assert.isNotOk((await builder._prepareContext({})).destination.stressedOut, "back for a new scene");
          } finally {
            await builder?.close();
            await game.user.unsetFlag(SYSTEM_ID, "pool");
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
          }
        });

        it("AC-31 after a failed test the GM steps up the character's d6 complication instead of a new d6", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const exhausted = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: exhausted, name: "Exhausted", size: 6, holder: { kind: "actor", actorId: pc.uuid } });
          const message = await startTest(pc, 12);
          await act(message, "add-roll", { side: "roller", total: 10, effectSizes: [6] });
          const facts = cardTraitFacts(message, game.user);
          assert.deepEqual(facts.offered, [{ key: "failedTest", size: 6, cause: "failedTest", required: false }]);
          assert.deepEqual(facts.assetEffects, []);
          const result = await sendTraitStoreRequest("applyConsequence", {
            messageId: message.id, items: [{ key: "failedTest", target: { kind: "existing", traitId: exhausted } }]
          });
          assert.isTrue(result.ok, result.code);
          assert.deepEqual(getTraitStore().traits.find(t => t.id === exhausted).dice, [8]);
        });

        it("AC-06 a successful asset test makes a clue at the GM's cap, for the roller, at no cost", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const message = await startTest(pc, 9);
          await act(message, "add-roll", { side: "roller", total: 12, effectSizes: [12] });
          const facts = cardTraitFacts(message, game.user);
          assert.deepEqual(facts.offered, []);
          assert.equal(facts.assetEffects[0].size, 12);
          const id = foundry.utils.randomID(16);
          const result = await sendTraitStoreRequest("createEffectAsset", {
            messageId: message.id, effectId: facts.assetEffects[0].id, id, name: "Guard Rotation", origin: "clue", cap: 10
          });
          assert.isTrue(result.ok, result.code);
          assert.deepInclude(getTraitStore().traits.find(t => t.id === id), { dice: [10], origin: "clue" });
          assert.equal(pc.system.plotPoints, 1);
        });

        it("a player's view lists their asset and complication; Keep costs 1 PP", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 2 });
          const asset = foundry.utils.randomID(16);
          const holder = { kind: "actor", actorId: pc.uuid };
          await sendTraitStoreRequest("buyAsset", { id: asset, name: "Rope", holder });
          await sendTraitStoreRequest("addComplication", { id: foundry.utils.randomID(16), name: "Bruised", size: 8, holder });
          const app = await ActorTraitsApp.open(pc);
          assert.include(app.element.textContent, "Rope");
          assert.include(app.element.textContent, "Bruised");
          assert.isOk(app.element.querySelector(`[data-action="keepAsset"][data-trait-id="${asset}"]`));
          const result = await sendTraitStoreRequest("keepAsset", { traitId: asset });
          assert.isTrue(result.ok, result.code);
          assert.equal(getTraitStore().traits.find(t => t.id === asset).duration, "session");
          assert.equal(pc.system.plotPoints, 0);
          await app.close();
        });
      });

      describe("giving a clue and acting through (step 4.8d)", () => {
        const side = (key, actor) => ({ key, userId: null, actorUuid: actor?.uuid ?? null, label: actor?.name ?? key });

        it("AC-07 a clue asset from a test goes to another character for 1 PP from its holder", async () => {
          const ana = await createActor("pc", "Ana", { plotPoints: 1 });
          const ben = await createActor("pc", "Ben", { plotPoints: 0 });
          const started = await handleContestQuery({
            action: "start", type: "test", difficulty: 6, sides: [side("roller", ana), side("setter")]
          }, { user: game.user });
          const message = game.messages.get(started.value.messageId);
          const rolled = await handleContestQuery({
            action: "add-roll", messageId: message.id, revision: message.system.revision,
            payload: { side: "roller", total: 9, effectSizes: [8] }
          }, { user: game.user });
          assert.isTrue(rolled.ok, rolled.code);
          const id = foundry.utils.randomID(16);
          let result = await sendTraitStoreRequest("createEffectAsset", {
            messageId: message.id, effectId: cardTraitFacts(message, game.user).assetEffects[0].id, id, name: "Guard Rotation", origin: "clue"
          });
          assert.isTrue(result.ok, result.code);
          result = await sendTraitStoreRequest("giveClue", { traitId: id, holder: { kind: "actor", actorId: ben.uuid } });
          assert.isTrue(result.ok, result.code);
          assert.equal(getTraitStore().traits.find(t => t.id === id).holder.actorId, ben.uuid);
          assert.equal(ana.system.plotPoints, 0);
          assert.equal(ben.system.plotPoints, 0);
        });

        it("AC-39 a PC taken out by a complication acts through for 1 PP; its roll for the contest keeps one result", async () => {
          const pc = await createActor("pc", "Ana", { plotPoints: 1 });
          const gmc = await createActor("gmc", "Thug");
          const buried = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id: buried, name: "Buried", size: 12, holder: { kind: "actor", actorId: pc.uuid } });
          await sendTraitStoreRequest("step", { traitId: buried, steps: 1 });
          assert.isTrue(getTraitStore().traits.find(t => t.id === buried).beyondD12);
          const system = initialSystem({
            type: "contest", state: createContest().value, startedBy: game.user.id,
            sides: [side("initiator", pc), side("opposition", gmc)]
          }).value;
          const message = await ChatMessage.implementation.create({ type: "contest", system });
          assert.deepEqual(cardTraitContext(message).actThrough.map(a => a.side), ["initiator"]);
          let result = await sendTraitStoreRequest("actThrough", { messageId: message.id, side: "initiator" });
          assert.isTrue(result.ok, result.code);
          assert.equal(pc.system.plotPoints, 0);
          assert.deepEqual(message.getFlag(SYSTEM_ID, "actThrough"), ["initiator"]);
          result = await sendTraitStoreRequest("actThrough", { messageId: message.id, side: "initiator" });
          assert.deepEqual(result, { ok: false, code: "ALREADY_ACTING_THROUGH" });
          result = await sendTraitStoreRequest("actThrough", { messageId: message.id, side: "opposition" });
          assert.deepEqual(result, { ok: false, code: "NOT_TAKEN_OUT_BY_COMPLICATION" });
          const card = await postPoolRoll({
            pool: [customDie("a", 10), customDie("b", 8), customDie("c", 6)], results: [7, 6, 3],
            speaker: ChatMessage.getSpeaker({ actor: pc }), contest: { messageId: message.id, side: "initiator", rollIndex: 0 }
          });
          assert.equal(card.system.selection.keepLimit, 1);
          assert.lengthOf(card.system.selection.totalIds, 1);
        });
      });

      describe("signature assets and relationships (step 4.9, ADR-058)", () => {
        const SIG = "cpSetQuenchSig00";
        const REL = "cpSetQuenchRel00";
        let config;
        before(async () => {
          config = getGameConfig();
          const marked = foundry.utils.deepClone(config);
          const base = traitSetById(marked, "cpSetDistinction");
          const off = Object.fromEntries(Object.keys(base.features).map(k => [k, false]));
          marked.traitSets.push(
            { ...foundry.utils.deepClone(base), id: SIG, name: "Signature assets", role: "other", features: { ...off, signatureAssets: true } },
            { ...foundry.utils.deepClone(base), id: REL, name: "Relationships", role: "other", fallbackDie: 4, features: { ...off, sessionRelationships: true } }
          );
          marked.actorKinds.find(k => k.id === pcLayoutId(marked)).traitSetIds.push(SIG, REL);
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, marked);
        });
        after(async () => {
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
        });

        /** @returns {Promise<Actor>} a PC holding one signature asset and the given relationships */
        function pcWith(name, asset, relationships = [], plotPoints = 2) {
          return createActor("pc", name, {
            plotPoints,
            traits: {
              [SIG]: { shutDown: false, sfx: [], entries: [{ id: asset.id, defId: null, name: asset.name, dice: asset.dice, sfx: [] }] },
              [REL]: { shutDown: false, sfx: [], entries: relationships }
            }
          });
        }
        const entryOf = (actor, setId, id) => actor.system._source.traits[setId].entries.find(e => e.id === id);

        it("AC-42 out of action: the pool warns and keeps the die; recovered for 1 PP with one ledger entry", async () => {
          const sabre = { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [10] };
          const ana = await pcWith("Ana", sabre);
          const lost = await sendTraitStoreRequest("loseSignatureAsset", { actorKey: ana.uuid, setId: SIG, entryId: sabre.id, outOfAction: true });
          assert.isTrue(lost.ok, lost.code);
          assert.deepEqual(entryOf(ana, SIG, sabre.id).lost, { outOfAction: true, preLossDice: [10] });
          assert.lengthOf(ledgerSince(messages), 0);

          await game.user.unsetFlag(SYSTEM_ID, "pool");
          assert.isTrue(await addTraitToPool(ana, SIG, sabre.id, null, { open: false }));
          const pool = game.user.getFlag(SYSTEM_ID, "pool");
          assert.deepEqual(pool.map(d => d.size), [10]);
          const report = poolTraitReport(pool, { [ana.uuid]: ana.system.toObject() }, getGameConfig());
          assert.deepInclude(report.value.warnings, { code: "SIGNATURE_ASSET_LOST", setId: SIG, actorId: ana.id, traitId: sabre.id });

          const back = await sendTraitStoreRequest("recoverSignatureAsset", { actorKey: ana.uuid, setId: SIG, entryId: sabre.id, route: "pp" });
          assert.isTrue(back.ok, back.code);
          assert.isNull(entryOf(ana, SIG, sabre.id).lost);
          assert.deepEqual(entryOf(ana, SIG, sabre.id).dice, [10]);
          assert.equal(ana.system.plotPoints, 1);
          const entries = ledgerSince(messages);
          assert.lengthOf(entries, 1);
          assert.equal(entries[0].system.reason, "SIGNATURE_ASSET_RECOVER");
        });

        it("AC-22 (b) opportunities boost a signature asset for the scene; the pool sees it and End scene clears it", async () => {
          const sabre = { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [10] };
          const ana = await pcWith("Ana", sabre);
          const card = await rollCard([customDie("d1", 8, "Guards"), customDie("d2", 6, "Guards")], [1, 5]);
          const used = await sendTraitStoreRequest("useOpportunities", {
            messageId: card.id, actorKey: ana.uuid,
            uses: [{ opportunityIds: ["d1"], direction: "up", target: { kind: "signature", actorId: ana.uuid, traitId: sabre.id } }]
          });
          assert.isTrue(used.ok, used.code);
          assert.deepEqual(getTraitStore().sceneBoosts, [{ actorId: ana.uuid, traitId: sabre.id, steps: 1 }]);
          assert.deepEqual(entryOf(ana, SIG, sabre.id).dice, [10], "the stored entry doesn't change");
          assert.equal(ana.system.plotPoints, 1);
          await game.user.unsetFlag(SYSTEM_ID, "pool");
          assert.isTrue(await addTraitToPool(ana, SIG, sabre.id, null, { open: false }));
          assert.deepEqual(game.user.getFlag(SYSTEM_ID, "pool").map(d => d.size), [12]);
          assert.isTrue((await sendTraitStoreRequest("endScene", {})).ok);
          assert.deepEqual(getTraitStore().sceneBoosts, []);
        });

        it("AC-46 a relationship bought for the session is removed by End session; a lasting one stays", async () => {
          const mentor = { id: foundry.utils.randomID(16), defId: null, name: "Mentor Vale", dice: [8], sfx: [] };
          const ana = await pcWith("Ana", { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [8] }, [mentor]);
          const id = foundry.utils.randomID(16);
          const made = await sendTraitStoreRequest("createRelationship", { actorKey: ana.uuid, setId: REL, id, name: "Dockmaster Ruiz" });
          assert.isTrue(made.ok, made.code);
          assert.deepInclude(entryOf(ana, REL, id), { name: "Dockmaster Ruiz", dice: [6], sessionOnly: true });
          assert.equal(ana.system.plotPoints, 1);
          assert.equal(ledgerSince(messages)[0]?.system.reason, "RELATIONSHIP_CREATE");
          assert.isTrue((await sendTraitStoreRequest("endSession", {})).ok);
          assert.deepEqual(ana.system._source.traits[REL].entries.map(e => e.id), [mentor.id]);
        });

        it("AC-44 borrowing another PC's signature asset makes a d6 asset for 1 PP; the owner's entry stays", async () => {
          const coin = { id: foundry.utils.randomID(16), name: "Lucky Coin", dice: [8] };
          const ben = await pcWith("Ben", coin);
          const ana = await pcWith("Ana", { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [10] });
          const id = foundry.utils.randomID(16);
          const result = await sendTraitStoreRequest("borrowSignatureAsset", {
            actorKey: ana.uuid, id, name: "Lucky Coin (borrowed)", from: { actorKey: ben.uuid, setId: SIG, entryId: coin.id }
          });
          assert.isTrue(result.ok, result.code);
          assert.deepInclude(getTraitStore().traits.find(t => t.id === id), {
            dice: [6], origin: "borrowed", borrowedFrom: { actorId: ben.uuid, traitId: coin.id }
          });
          assert.equal(ana.system.plotPoints, 1);
          assert.deepEqual(entryOf(ben, SIG, coin.id).dice, [8]);
          assert.equal(ben.system.plotPoints, 2);
        });

        it("RQ-077 A: with a growth mod on, the tracker turns a PC's asset into a signature asset", async () => {
          const ana = await pcWith("Ana", { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [10] });
          const assetId = foundry.utils.randomID(16);
          const added = await sendTraitStoreRequest("addAsset", {
            id: assetId, name: "Salvaged Rifle", size: 8, holder: { kind: "actor", actorId: ana.uuid }, keepForSession: true
          });
          assert.isTrue(added.ok, added.code);
          const marked = getGameConfig();
          let app = await TraitTrackerApp.open();
          assert.isNull(app.element.querySelector(`[data-action="makeSignature"][data-trait-id="${assetId}"]`), "no step without a growth mod");
          assert.isFalse(await TraitTrackerApp.makeSignatureAsset(assetId, { setId: SIG, size: 6 }), "GROWTH_MOD_OFF");
          assert.isOk(getTraitStore().traits.find(t => t.id === assetId));

          const growth = foundry.utils.deepClone(marked);
          growth.mods.sessionRecords = { enabled: true };
          await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, growth);
          try {
            app = await TraitTrackerApp.open();
            assert.isOk(app.element.querySelector(`[data-action="makeSignature"][data-trait-id="${assetId}"]`));
            assert.isTrue(await TraitTrackerApp.makeSignatureAsset(assetId, { setId: SIG, size: 6 }));
            assert.isUndefined(getTraitStore().traits.find(t => t.id === assetId), "the asset leaves the tracker");
            const entry = ana.system._source.traits[SIG].entries.find(e => e.name === "Salvaged Rifle");
            assert.deepInclude(entry, { defId: null, dice: [6] });
            assert.equal(ana.system.plotPoints, 2, "no plot points change hands");
          } finally {
            await app.close();
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, marked);
          }
        });

        it("the character's window lists the signature asset, its loss, and New relationship", async () => {
          const sabre = { id: foundry.utils.randomID(16), name: "Old Sabre", dice: [10] };
          const ana = await pcWith("Ana", sabre);
          await sendTraitStoreRequest("loseSignatureAsset", { actorKey: ana.uuid, setId: SIG, entryId: sabre.id, outOfAction: true });
          const app = await ActorTraitsApp.open(ana);
          const row = app.element.querySelector(`[data-entry-id="${sabre.id}"]`);
          assert.include(row.textContent, "Old Sabre");
          assert.include(row.textContent, game.i18n.localize("CORTEX.Assets.Signature.OutOfActionBadge"));
          assert.isOk(row.querySelector('[data-action="recoverSignature"][data-route="pp"]'));
          assert.isOk(app.element.querySelector(`[data-action="newRelationship"][data-set-id="${REL}"]`));
          await app.close();
        });
      });

      describe("the tracker", () => {
        it("rests selected PCs and an unlinked token while keeping its base PC's stress", async () => {
          const prior = getGameConfig();
          const config = addHarmTrack(prior, "stress", "Fatigue", foundry.utils.randomID);
          const set = config.traitSets.at(-1);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.input;
          try {
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
            const pcs = [];
            for ( const name of ["River", "Valley", "Away"] ) {
              pcs.push(await createActor("pc", name, { traits: { [set.id]: { entries: [{
                id: foundry.utils.randomID(), defId: set.traits[0].id, name: "Fatigue", dice: [8]
              }] } } }));
            }
            const scene = await getDocumentClass("Scene").create({ name: PREFIX, flags: { [SYSTEM_ID]: { [TEST_FLAG]: true } } });
            const token = await pcs[2].getTokenDocument({ name: "Away copy", actorLink: false });
            const [copy] = await scene.createEmbeddedDocuments("Token", [token.toObject()]);
            const app = await TraitTrackerApp.open();
            dialog.input = async ({ content }) => {
              const preview = document.createElement("div");
              preview.innerHTML = content;
              const selected = {};
              const names = [pcs[0].name, pcs[1].name, `${copy.name} (${scene.name})`];
              for ( const label of preview.querySelectorAll("label") ) {
                if ( names.includes(label.textContent.trim()) ) selected[label.querySelector("input").name] = true;
              }
              return selected;
            };
            const button = app.element.querySelector('[data-action="restfulScene"]');
            const veto = Hooks.on("preUpdateActor", actor => actor.id !== pcs[1].id);
            try {
              await app.options.actions.restfulScene.call(app, new PointerEvent("click"), button);
              assert.deepEqual(pcs.map(pc => pc.system.toObject().traits[set.id].entries[0].dice), [[8], [8], [8]]);
              assert.deepEqual(copy.actor.system.toObject().traits[set.id].entries[0].dice, [8]);
              assert.isFalse(button.disabled);
            } finally {
              Hooks.off("preUpdateActor", veto);
            }
            await app.options.actions.restfulScene.call(app, new PointerEvent("click"), button);
            assert.deepEqual(copy.actor.system.toObject().traits[set.id].entries[0].dice, [6]);
            assert.deepEqual(pcs.map(pc => pc.system.toObject().traits[set.id].entries[0].dice), [[6], [6], [8]]);
          } finally {
            dialog.input = original;
            await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, prior);
          }
        });

        it("opens with every sheet closed and lists an unassigned complication with its note", async () => {
          const id = foundry.utils.randomID(16);
          await sendTraitStoreRequest("addComplication", { id, name: "Alarm Raised", size: 8, holder: { kind: "unassigned" } });
          await sendTraitStoreRequest("setNote", { traitId: id, note: "Whole district" });
          for ( const app of foundry.applications.instances.values() ) {
            if ( app instanceof foundry.applications.api.DocumentSheetV2 ) await app.close();
          }
          const app = await TraitTrackerApp.open();
          const row = app.element.querySelector(`[data-trait-id="${id}"]`);
          assert.isOk(row);
          assert.include(row.textContent, "Alarm Raised");
          assert.include(row.textContent, "Whole district");
        });
      });
    },
    { displayName: "Cortex Prime: temporary trait store" }
  );
}
