import { describe, expect, it } from "vitest";
import {
  COMPLETED_ACTIONS_KEPT, MAX_NOTE_LENGTH, TRAIT_STORE_ACTIONS, checkTraitStore, consequenceComplications,
  dispatchTraitStoreRequest, effectAssetDice, emptyTraitStore, poolTraitChoices, previewEnd, trackerGroups, usedD4ComplicationIds
} from "../../module/rules/trait-store.mjs";
import * as rules from "../../module/rules/index.mjs";

const refused = code => ({ ok: false, code });
const id = name => `${name.replace(/[^a-zA-Z0-9]/g, "")}0000000000000000`.slice(0, 16);
const ANA = "Actor.Ana0000000000000";
const GUARD_1 = "Scene.Dock000000000000.Token.Guard10000000000.Actor.Guard00000000000";
const GUARD_2 = "Scene.Dock000000000000.Token.Guard20000000000.Actor.Guard00000000000";
const holder = actorId => ({ kind: "actor", actorId });
const GM = { userId: "gmUser0000000000", isGM: true };
const PLAYER = { userId: "player0000000000", isGM: false };

/** Facts the handler passes: Ana is a PC the player owns, the guards are GMCs. */
const ACTORS = {
  [ANA]: { ownedBySender: true, holdsPlotPoints: true, balance: 2 },
  [GUARD_1]: { ownedBySender: false, holdsPlotPoints: false, balance: null },
  [GUARD_2]: { ownedBySender: false, holdsPlotPoints: false, balance: null }
};

let counter = 0;
const request = (action, payload, revision = 0) => ({ action, actionId: `action-${++counter}`, revision, payload });
const run = (sender, req, store = emptyTraitStore(), actors = ACTORS, roll = null, card = null) => dispatchTraitStoreRequest({
  sender, request: req, store, actors, roll, card
});
const addComplication = (name, actorId, size = 6, revision = 0) => request("addComplication", {
  id: id(name), name, size, holder: actorId ? holder(actorId) : { kind: "unassigned" }
}, revision);

describe("the trait store (ADR-057, step 4.8a)", () => {
  it("starts empty and is exported from the rules index", () => {
    expect(emptyTraitStore()).toEqual({ revision: 0, traits: [], sceneBoosts: [], notes: {}, completedActions: [] });
    expect(checkTraitStore(emptyTraitStore()).ok).toBe(true);
    expect(rules.dispatchTraitStoreRequest).toBe(dispatchTraitStoreRequest);
    expect(Object.isFrozen(TRAIT_STORE_ACTIONS)).toBe(true);
  });

  it("the GM adds a complication to one of two unlinked guards; the other is unaffected", () => {
    const made = run(GM, addComplication("Dust Blinded", GUARD_1)).value;
    expect(made.store.revision).toBe(1);
    expect(made.store.traits).toEqual([expect.objectContaining({ dice: [6], holder: holder(GUARD_1), origin: "gm" })]);
    expect(made.payment).toBeNull();
    const groups = trackerGroups(made.store, [{ actorKey: GUARD_1, name: "Guard" }, { actorKey: GUARD_2, name: "Guard" }]).value;
    expect(groups.characters.map(g => g.actorKey)).toEqual([GUARD_1]);
  });

  it("a note survives a step and goes with the trait when it is removed", () => {
    let store = run(GM, addComplication("Dust Blinded", GUARD_1)).value.store;
    store = run(GM, request("setNote", { traitId: id("Dust Blinded"), note: "  Affects sight. " }, 1), store).value.store;
    expect(store.notes).toEqual({ [id("Dust Blinded")]: "Affects sight." });
    store = run(GM, request("step", { traitId: id("Dust Blinded"), steps: 1 }, 2), store).value.store;
    expect(store.traits[0].dice).toEqual([8]);
    expect(store.notes[id("Dust Blinded")]).toBe("Affects sight.");
    const removed = run(GM, request("step", { traitId: id("Dust Blinded"), steps: -3 }, 3), store).value;
    expect(removed.removedIds).toEqual([id("Dust Blinded")]);
    expect(removed.store.traits).toEqual([]);
    expect(removed.store.notes).toEqual({});
  });

  it("an empty note clears it; a long one is refused", () => {
    let store = run(GM, addComplication("Alarm", null)).value.store;
    store = run(GM, request("setNote", { traitId: id("Alarm"), note: "Guards on alert" }, 1), store).value.store;
    store = run(GM, request("setNote", { traitId: id("Alarm"), note: " " }, 2), store).value.store;
    expect(store.notes).toEqual({});
    expect(run(GM, request("setNote", { traitId: id("Alarm"), note: "x".repeat(MAX_NOTE_LENGTH + 1) }, 3), store))
      .toEqual(refused("NOTE_TOO_LONG"));
  });

  it("assigns an unassigned complication, and refuses an asset a player made for the scene", () => {
    let store = run(GM, addComplication("Alarm", null)).value.store;
    store = run(GM, request("assign", { traitId: id("Alarm"), holder: holder(ANA) }, 1), store).value.store;
    expect(store.traits[0].holder).toEqual(holder(ANA));
    expect(run(GM, request("assign", { traitId: id("Alarm"), holder: holder("Actor.Nobody00000000000") }, 2), store))
      .toEqual(refused("ACTOR_NOT_FOUND"));
    const bought = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) }, 2), store).value;
    expect(run(GM, request("assign", { traitId: id("Rope"), holder: { kind: "scene" } }, 3), bought.store))
      .toEqual(refused("INVALID_TEMP_TRAIT"));
  });

  it("a player buys a d6 asset for 1 PP from their character", () => {
    const result = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) })).value;
    expect(result.store.traits[0]).toMatchObject({ dice: [6], origin: "pp", duration: "scene", holder: holder(ANA) });
    const line = { reason: "ASSET_CREATE", direction: "spend", amount: 1, label: "Rope", sourceId: id("Rope") };
    expect(result.payment).toEqual({ account: { kind: "actor", actorKey: ANA }, delta: -1, balance: 1, line, lines: [line] });
  });

  it("refuses an unaffordable purchase without changing anything", () => {
    const poor = { ...ACTORS, [ANA]: { ...ACTORS[ANA], balance: 0 } };
    const store = emptyTraitStore();
    expect(run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) }), store, poor))
      .toEqual(refused("PP_INSUFFICIENT"));
    expect(store).toEqual(emptyTraitStore());
  });

  it("a retried action returns its first answer and writes nothing new", () => {
    const req = request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) });
    const first = run(PLAYER, req).value;
    const again = run(PLAYER, req, first.store).value;
    expect(again).toEqual({
      store: first.store, payment: null, removedIds: [], replayed: true, warnings: [], changes: [], takenOut: [], roll: null, card: null,
      actorEntries: [], doom: null, stressHits: []
    });
    expect(run(GM, req, first.store)).toEqual(refused("ACTION_ID_REUSED"));
  });

  it("keeps only the last actions for retries", () => {
    let store = emptyTraitStore();
    for ( let i = 0; i < COMPLETED_ACTIONS_KEPT + 2; i++ ) {
      store = run(GM, addComplication(`C${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`, null, 6, store.revision), store).value.store;
    }
    expect(store.completedActions).toHaveLength(COMPLETED_ACTIONS_KEPT);
    expect(store.completedActions.at(-1).revision).toBe(COMPLETED_ACTIONS_KEPT + 2);
  });

  it("keeping and opening an asset cost 1 PP each, for its owner", () => {
    let store = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) })).value.store;
    const kept = run(PLAYER, request("keepAsset", { traitId: id("Rope") }, 1), store).value;
    expect(kept.store.traits[0].duration).toBe("session");
    expect(kept.payment.line.reason).toBe("ASSET_KEEP_SESSION");
    store = kept.store;
    const other = { ...ACTORS, [ANA]: { ...ACTORS[ANA], ownedBySender: false } };
    expect(run(PLAYER, request("openAsset", { traitId: id("Rope") }, 2), store, other)).toEqual(refused("NOT_YOUR_CHARACTER"));
    expect(run(PLAYER, request("keepAsset", { traitId: id("Rope") }, 2), store)).toEqual(refused("ALREADY_KEPT"));
  });

  it("keeping an asset the GM made for a PC costs the player 1 PP; the GM does it free (RQ-073)", () => {
    const made = run(GM, request("addAsset", { id: id("Lantern"), name: "Lantern", size: 8, holder: holder(ANA) })).value.store;
    const byPlayer = run(PLAYER, request("keepAsset", { traitId: id("Lantern") }, 1), made).value;
    expect(byPlayer.payment.line.reason).toBe("ASSET_KEEP_SESSION");
    const byGm = run(GM, request("keepAsset", { traitId: id("Lantern") }, 1), made).value;
    expect(byGm.payment).toBeNull();
    expect(byGm.store.traits[0].duration).toBe("session");
  });

  it("a GM's asset for a GMC costs nothing; buying one has no bank price (RQ-043) and is a GM's", () => {
    const gmAsset = run(GM, request("addAsset", { id: id("Crossbow"), name: "Crossbow", size: 8, holder: holder(GUARD_1) })).value;
    expect(gmAsset.store.traits[0]).toMatchObject({ dice: [8], origin: "gm" });
    expect(gmAsset.payment).toBeNull();
    expect(gmAsset.warnings).toEqual([]);
    const bought = run(GM, request("buyAsset", { id: id("Net"), name: "Net", holder: holder(GUARD_1) })).value;
    expect(bought.store.traits[0]).toMatchObject({ dice: [6], holder: holder(GUARD_1) });
    expect(bought.payment).toBeNull();
    expect(bought.warnings).toEqual(["BANK_SPEND_NOT_LISTED"]);
    const owned = { ...ACTORS, [GUARD_1]: { ...ACTORS[GUARD_1], ownedBySender: true } };
    expect(run(PLAYER, request("buyAsset", { id: id("Net"), name: "Net", holder: holder(GUARD_1) }), emptyTraitStore(), owned))
      .toEqual(refused("PP_GM_ONLY"));
  });

  it("refusals in check order", () => {
    const store = run(GM, addComplication("Alarm", null)).value.store;
    expect(run(GM, request("remove", { traitId: id("Alarm") }), { ...store, revision: -1 })).toEqual(refused("STORE_INVALID"));
    expect(run(GM, { action: "remove", actionId: "x", revision: 1, payload: {} }, store)).toEqual(refused("MALFORMED_REQUEST"));
    expect(run(GM, request("explode", {}, 1), store)).toEqual(refused("UNSUPPORTED_ACTION"));
    expect(run(GM, request("toString", {}, 1), store)).toEqual(refused("UNSUPPORTED_ACTION"));
    expect(run(PLAYER, request("remove", { traitId: id("Alarm") }, 1), store)).toEqual(refused("GM_ONLY"));
    expect(run(PLAYER, request("keepAsset", { traitId: id("Nothing") }, 1), store)).toEqual(refused("TRAIT_NOT_FOUND"));
    expect(run(PLAYER, request("keepAsset", { traitId: id("Alarm") }, 1), store)).toEqual(refused("NOT_A_CHARACTER_ASSET"));
    expect(run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: { kind: "scene" } }, 1), store))
      .toEqual(refused("NOT_A_CHARACTER_ASSET"));
    expect(run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder("Actor.Nobody00000000000") }, 1), store))
      .toEqual(refused("ACTOR_NOT_FOUND"));
    expect(run(GM, request("remove", { traitId: id("Alarm") }, 0), store)).toEqual(refused("STALE_REVISION"));
    expect(run(GM, request("remove", { traitId: id("Nothing") }, 1), store)).toEqual(refused("TRAIT_NOT_FOUND"));
    expect(run(GM, addComplication("Alarm", null, 6, 1), store)).toEqual(refused("DUPLICATE_TRAIT_ID"));
    expect(run(GM, request("step", { traitId: id("Alarm"), steps: 0 }, 1), store)).toEqual(refused("INVALID_INPUT"));
  });

  it("two requests made against the same revision: the second is stale", () => {
    const store = run(GM, addComplication("Alarm", null)).value.store;
    const a = request("step", { traitId: id("Alarm"), steps: 1 }, 1);
    const b = request("step", { traitId: id("Alarm"), steps: 1 }, 1);
    const after = run(GM, a, store).value.store;
    expect(run(GM, b, after)).toEqual(refused("STALE_REVISION"));
  });

  it("End scene: scene traits and scene assets end, boosts reset, complications stay for review", () => {
    let store = run(GM, addComplication("Alarm", null)).value.store;
    store = run(GM, request("addAsset", { id: id("Smoke"), name: "Smoke", size: 6, holder: { kind: "scene" } }, 1), store).value.store;
    store = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) }, 2), store).value.store;
    store = { ...store, sceneBoosts: [{ actorId: ANA, traitId: id("Sabre"), steps: 1 }] };
    expect(previewEnd(store, "scene").value).toEqual({
      removedIds: [id("Smoke"), id("Rope")], reviewIds: [id("Alarm")], boostsReset: 1, expiringRelationships: []
    });
    const ended = run(GM, request("endScene", {}, 3), store).value;
    expect(ended.store.traits.map(t => t.id)).toEqual([id("Alarm")]);
    expect(ended.store.sceneBoosts).toEqual([]);
    expect(ended.removedIds).toEqual([id("Smoke"), id("Rope")]);
  });

  it("End session also ends assets kept for the session", () => {
    let store = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) })).value.store;
    store = run(PLAYER, request("keepAsset", { traitId: id("Rope") }, 1), store).value.store;
    expect(run(GM, request("endScene", {}, 2), store).value.store.traits).toHaveLength(1);
    expect(run(GM, request("endSession", {}, 2), store).value.store.traits).toEqual([]);
  });

  it("the tracker groups characters, the scene, the unassigned and traits whose character is gone", () => {
    let store = run(GM, addComplication("Alarm", null)).value.store;
    store = run(GM, addComplication("Winded", ANA, 6, 1), store).value.store;
    store = run(GM, addComplication("Lost Guard", GUARD_2, 6, 2), store).value.store;
    store = run(GM, request("addAsset", { id: id("Smoke"), name: "Smoke", size: 6, holder: { kind: "scene" } }, 3), store).value.store;
    store = run(GM, request("setNote", { traitId: id("Winded"), note: "Until rest" }, 4), store).value.store;
    const groups = trackerGroups(store, [{ actorKey: ANA, name: "Ana" }]).value;
    expect(groups.characters).toEqual([{ actorKey: ANA, name: "Ana", traits: [expect.objectContaining({ id: id("Winded"), note: "Until rest" })] }]);
    expect(groups.scene.map(t => t.id)).toEqual([id("Smoke")]);
    expect(groups.unassigned.map(t => t.id)).toEqual([id("Alarm")]);
    expect(groups.orphaned.map(t => t.id)).toEqual([id("Lost Guard")]);
  });

  it("a note for a trait that isn't stored makes the store invalid", () => {
    expect(checkTraitStore({ ...emptyTraitStore(), notes: { [id("Ghost")]: "boo" } })).toEqual(refused("STORE_INVALID"));
  });

  it("never changes its inputs", () => {
    const store = run(GM, addComplication("Alarm", null)).value.store;
    const before = JSON.parse(JSON.stringify(store));
    run(GM, request("step", { traitId: id("Alarm"), steps: 2 }, 1), store);
    run(GM, request("setNote", { traitId: id("Alarm"), note: "x" }, 1), store);
    run(GM, request("endScene", {}, 1), store);
    expect(store).toEqual(before);
  });
});

/** A rolled die: a hitch when its result is 1. */
const die = (dieId, size, result, label = "Die") => ({
  id: dieId, size, result, hitch: result === 1, state: "available", origin: "rating", source: { kind: "custom", label }
});
/** What the handler reads from a player's roll card: Ana rolled, the card isn't settled. */
const playerRoll = (rolled, extra = {}) => ({
  rolled, side: "player", hitchesDone: false, settled: false, usedD4Ids: [], payerKey: ANA, senderOwnsCard: false, ...extra
});
const gmRoll = (rolled, extra = {}) => playerRoll(rolled, { side: "gm", payerKey: null, ...extra });
const newTarget = (name, actorId = ANA) => ({ kind: "new", id: id(name), name, holder: holder(actorId) });

describe("hitches and opportunities on the roll card (step 4.8b)", () => {
  it("the GM turns a player's hitch into a d6 complication; the plot point waits on the card", () => {
    const roll = playerRoll([die("d1", 8, 1), die("d2", 6, 5)]);
    const result = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: newTarget("Twisted Ankle") }], finish: true
    }), emptyTraitStore(), ACTORS, roll).value;
    expect(result.store.traits).toEqual([expect.objectContaining({
      name: "Twisted Ankle", kind: "complication", dice: [6], origin: "hitch", holder: holder(ANA)
    })]);
    expect(result.roll.rolled.map(d => d.state)).toEqual(["hitch-activated", "available"]);
    expect(result.roll.hitchesDone).toBe(true);
    expect(result.roll.pendingLines).toEqual([{
      reason: "HITCH_COMPLICATION", direction: "gain", amount: 1, label: "Twisted Ankle", sourceId: id("Twisted Ankle"),
      usableThisRoll: false
    }]);
    expect(result.payment).toBeNull();
  });

  it("two hitches step a complication the character has up twice, for one plot point (RQ-045)", () => {
    const store = run(GM, addComplication("Bruised", ANA)).value.store;
    const roll = playerRoll([die("d1", 8, 1), die("d2", 6, 1), die("d3", 10, 7)]);
    const result = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1", "d2"], target: { kind: "existing", traitId: id("Bruised") } }], finish: false
    }, 1), store, ACTORS, roll).value;
    expect(result.store.traits[0].dice).toEqual([10]);
    expect(result.roll.pendingLines).toHaveLength(1);
    expect(result.roll.hitchesDone).toBe(false);
  });

  it("on a card already settled the hitch's plot point is paid at once", () => {
    const roll = playerRoll([die("d1", 8, 1), die("d2", 6, 4)], { settled: true });
    const result = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: newTarget("Lost Footing") }], finish: true
    }), emptyTraitStore(), ACTORS, roll).value;
    expect(result.roll.pendingLines).toEqual([]);
    expect(result.payment).toMatchObject({ account: { kind: "actor", actorKey: ANA }, delta: 1, balance: 3 });
    expect(result.payment.lines).toHaveLength(1);
  });

  it("hitches feed the doom pool once per roll, also across requests (RQ-065 A)", () => {
    const roll = playerRoll([die("d1", 6, 1), die("d2", 6, 1), die("d3", 8, 5)], { doom: [6, 6] });
    const result = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1", "d2"], target: { kind: "doom" } }], finish: false
    }), emptyTraitStore(), ACTORS, roll).value;
    expect(result.doom).toEqual([6, 6, 8]);
    expect(result.roll.pendingLines).toEqual([expect.objectContaining({ reason: "HITCH_DOOM", label: "d8" })]);
    const again = playerRoll([die("d1", 6, 1), die("d2", 6, 1), die("d3", 8, 5)], { doom: [6, 6, 8], doomFed: true });
    expect(run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: { kind: "doom", stepSize: 8 } }], finish: true
    }), emptyTraitStore(), ACTORS, again)).toEqual(refused("DUPLICATE_TARGET"));
  });

  it("a botch makes one complication from every die and pays nothing", () => {
    const roll = playerRoll([die("d1", 8, 1), die("d2", 6, 1)]);
    const result = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1", "d2"], target: newTarget("Disaster") }], finish: true
    }), emptyTraitStore(), ACTORS, roll).value;
    expect(result.store.traits[0]).toMatchObject({ origin: "botch", dice: [8] });
    expect(result.roll.pendingLines).toEqual([]);
    expect(run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: newTarget("Disaster") }], finish: true
    }), emptyTraitStore(), ACTORS, roll)).toEqual(refused("BOTCH_ONE_COMPLICATION"));
  });

  it("finishing removes the roller's used d4 complication unless a hitch stepped it up (rule 18, RQ-050)", () => {
    const store = run(GM, addComplication("Winded", ANA, 4)).value.store;
    const declined = run(GM, request("activateHitches", { allocations: [], finish: true }, 1), store, ACTORS,
      playerRoll([die("d1", 4, 1)], { usedD4Ids: [id("Winded")] })).value;
    expect(declined.removedIds).toEqual([id("Winded")]);
    expect(declined.store.traits).toEqual([]);
    expect(declined.roll.rolled[0].state).toBe("available");
    const stepped = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: { kind: "existing", traitId: id("Winded") } }], finish: true
    }, 1), store, ACTORS, playerRoll([die("d1", 4, 1)], { usedD4Ids: [id("Winded")] })).value;
    expect(stepped.removedIds).toEqual([]);
    expect(stepped.store.traits[0].dice).toEqual([6]);
  });

  it("the card's owner may finish a roll with no hitch to activate; otherwise hitches are the GM's", () => {
    const store = run(GM, addComplication("Winded", ANA, 4)).value.store;
    const finish = request("activateHitches", { allocations: [], finish: true }, 1);
    const noHitch = playerRoll([die("d1", 4, 3)], { usedD4Ids: [id("Winded")], senderOwnsCard: true });
    expect(run(PLAYER, finish, store, ACTORS, noHitch).value.removedIds).toEqual([id("Winded")]);
    const withHitch = playerRoll([die("d1", 4, 1)], { usedD4Ids: [id("Winded")], senderOwnsCard: true });
    expect(run(PLAYER, request("activateHitches", { allocations: [], finish: true }, 1), store, ACTORS, withHitch))
      .toEqual(refused("GM_ONLY"));
    expect(run(PLAYER, request("activateHitches", { allocations: [], finish: true }, 1), store, ACTORS,
      { ...noHitch, senderOwnsCard: false })).toEqual(refused("GM_ONLY"));
  });

  it("finishing the GM's own roll removes its used d4 complication, whatever its opportunities", () => {
    const store = run(GM, addComplication("Limping", GUARD_1, 4)).value.store;
    const roll = gmRoll([die("d1", 4, 1), die("d2", 8, 5)], { usedD4Ids: [id("Limping")], senderOwnsCard: true });
    const done = run(GM, request("activateHitches", { allocations: [], finish: true }, 1), store, ACTORS, roll).value;
    expect(done.removedIds).toEqual([id("Limping")]);
    expect(done.roll.rolled[0].state).toBe("available");
  });

  it("refuses a finished choice, a missing card and the GM's own roll", () => {
    const req = () => request("activateHitches", { allocations: [], finish: true });
    expect(run(GM, req(), emptyTraitStore(), ACTORS, null)).toEqual(refused("ROLL_NOT_FOUND"));
    expect(run(GM, req(), emptyTraitStore(), ACTORS, playerRoll([], { hitchesDone: true }))).toEqual(refused("HITCHES_DONE"));
    expect(run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d1"], target: newTarget("Oops", GUARD_1) }], finish: true
    }), emptyTraitStore(), ACTORS, gmRoll([die("d1", 8, 1)]))).toEqual(refused("OPPORTUNITIES_NOT_HITCHES"));
  });

  it("a player uses two opportunities to step a complication down twice, for 1 PP (RQ-046)", () => {
    const store = run(GM, addComplication("Alarm Raised", null, 8)).value.store;
    const roll = gmRoll([die("d1", 8, 1), die("d2", 6, 1), die("d3", 10, 9)]);
    const result = run(PLAYER, request("useOpportunities", {
      actorKey: ANA, uses: [{ opportunityIds: ["d1", "d2"], direction: "down", target: { kind: "temporary", traitId: id("Alarm Raised") } }]
    }, 1), store, ACTORS, roll).value;
    expect(result.store.traits[0].dice).toEqual([4]);
    expect(result.roll.rolled.map(d => d.state)).toEqual(["hitch-activated", "hitch-activated", "available"]);
    expect(result.payment).toMatchObject({ account: { kind: "actor", actorKey: ANA }, delta: -1, balance: 1 });
    expect(result.payment.line.reason).toBe("OPPORTUNITY");
  });

  it("an opportunity steps an asset up for the scene; up on a complication isn't listed (RQ-047)", () => {
    let store = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) })).value.store;
    store = run(GM, addComplication("Alarm Raised", null, 8, 1), store).value.store;
    const roll = gmRoll([die("d1", 8, 1)]);
    const up = run(PLAYER, request("useOpportunities", {
      actorKey: ANA, uses: [{ opportunityIds: ["d1"], direction: "up", target: { kind: "temporary", traitId: id("Rope") } }]
    }, 2), store, ACTORS, roll).value;
    expect(up.store.traits.find(t => t.id === id("Rope"))).toMatchObject({ dice: [6], sceneSteps: 1 });
    expect(run(PLAYER, request("useOpportunities", {
      actorKey: ANA, uses: [{ opportunityIds: ["d1"], direction: "up", target: { kind: "temporary", traitId: id("Alarm Raised") } }]
    }, 2), store, ACTORS, roll)).toEqual(refused("OPPORTUNITY_USE_NOT_LISTED"));
  });

  it("opportunities: refusals for the character, the payer, the roll and signature assets", () => {
    const store = run(GM, addComplication("Alarm Raised", null, 8)).value.store;
    const use = (extra = {}) => request("useOpportunities", {
      actorKey: ANA, uses: [{ opportunityIds: ["d1"], direction: "down", target: { kind: "temporary", traitId: id("Alarm Raised") } }],
      ...extra
    }, 1);
    const roll = gmRoll([die("d1", 8, 1)]);
    const notMine = { ...ACTORS, [ANA]: { ...ACTORS[ANA], ownedBySender: false } };
    expect(run(PLAYER, use(), store, notMine, roll)).toEqual(refused("NOT_YOUR_CHARACTER"));
    expect(run(PLAYER, use({ actorKey: undefined }), store, ACTORS, roll)).toEqual(refused("ACTOR_NOT_FOUND"));
    const broke = { ...ACTORS, [ANA]: { ...ACTORS[ANA], balance: 0 } };
    expect(run(PLAYER, use(), store, broke, roll)).toEqual(refused("PP_INSUFFICIENT"));
    expect(run(PLAYER, use(), store, ACTORS, playerRoll([die("d1", 8, 1)]))).toEqual(refused("HITCHES_NOT_OPPORTUNITIES"));
    expect(run(PLAYER, use({ uses: [{ opportunityIds: ["d1"], direction: "up", target: {
      kind: "signature", actorId: ANA, traitId: id("Sword"), label: "Sword", dice: [8]
    } }] }), store, ACTORS, roll)).toEqual(refused("TRAIT_NOT_FOUND"));
    expect(run(PLAYER, use(), store, ACTORS, null)).toEqual(refused("ROLL_NOT_FOUND"));
  });
});

describe("the pool builder's temporary traits (step 4.8b)", () => {
  const build = () => {
    let store = emptyTraitStore();
    const steps = [
      [PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) }, 0)],
      [GM, request("addAsset", { id: id("Smoke"), name: "Smoke", size: 8, holder: { kind: "scene" } }, 1)],
      [GM, request("addAsset", { id: id("Crossbow"), name: "Crossbow", size: 8, holder: holder(GUARD_1) }, 2)],
      [GM, addComplication("Winded", ANA, 4, 3)],
      [GM, addComplication("Dust Blinded", GUARD_1, 6, 4)],
      [GM, addComplication("Alarm Raised", null, 8, 5)]
    ];
    for ( const [sender, req] of steps ) store = run(sender, req, store).value.store;
    return store;
  };

  it("offers the roller's traits, the scene's and others' complications, with warnings", () => {
    const choices = poolTraitChoices(build(), ANA).value;
    expect(choices.map(c => [c.group, c.name, c.size])).toEqual([
      ["own", "Rope", 6], ["own", "Winded", 4], ["scene", "Smoke", 8],
      ["complications", "Dust Blinded", 6], ["complications", "Alarm Raised", 8]
    ]);
    expect(choices.find(c => c.name === "Winded")).toMatchObject({ d4Gain: true, warnings: [] });
    expect(choices.find(c => c.name === "Rope").source).toEqual({ kind: "asset", traitId: id("Rope"), label: "Rope", actorId: ANA });
  });

  it("from the guard's side: Ana's d4 complication goes to her, the guard's own complication warns", () => {
    const choices = poolTraitChoices(build(), GUARD_1).value;
    expect(choices.map(c => c.name)).toEqual(["Crossbow", "Dust Blinded", "Smoke", "Winded", "Alarm Raised"]);
    expect(choices.find(c => c.name === "Dust Blinded").warnings).toEqual(["OWN_COMPLICATION"]);
    expect(choices.find(c => c.name === "Winded")).toMatchObject({ warnings: ["D4_COMPLICATION_GOES_TO_HOLDER"], d4Gain: false });
  });

  it("finds the roller's own d4 complications in a rolled pool", () => {
    const d = (size, source) => ({ size, source });
    const pool = [
      d(4, { kind: "complication", traitId: id("Winded"), actorId: ANA, label: "Winded" }),
      d(4, { kind: "complication", traitId: id("Winded"), actorId: ANA, label: "Winded" }),
      d(4, { kind: "complication", traitId: id("Other"), actorId: GUARD_1, label: "Other" }),
      d(6, { kind: "complication", traitId: id("Bruised"), actorId: ANA, label: "Bruised" }),
      d(4, { kind: "trait", traitId: "x", actorId: ANA, label: "Brave" })
    ];
    expect(usedD4ComplicationIds(pool, ANA)).toEqual([id("Winded")]);
    expect(usedD4ComplicationIds(pool, null)).toEqual([]);
  });
});

/** A won contest's Consequence, as contestConsequence reports it. */
const wonContest = ({ comparisons = [], winnerEffects = [], takenOut = false, avoidWithPP = null } = {}) => ({
  winner: "initiator", loser: "opposition", ending: "won", margin: 3, heroicSteps: 0, winnerEffects, comparisons,
  takenOut, takeOutCause: takenOut ? "comparison" : null, avoidWithPP, ppEligible: false, rematchBlocked: false
});
const compared = (effectId, complication, takesOut = false) => ({ effectId, complication, takesOut });

/** What the handler reads from a test or contest card. */
const cardFacts = (overrides = {}) => ({
  type: "contest", offered: [], holderKey: GUARD_1, appliedKeys: [], winnerOwnedBySender: false, loserIsBank: true,
  assetEffects: [], assetHolderKey: ANA, assetsMade: [], ...overrides
});

describe("consequences and assets from effect dice on the test and contest card (step 4.8c)", () => {
  it("a lost contest gives a complication per compared die; a stay-in turns the take-out into one (rules 22, 23)", () => {
    const consequence = wonContest({
      winnerEffects: [{ id: "e1", size: 10 }, { id: "e2", size: 8 }],
      comparisons: [compared("e1", null, true), compared("e2", 8)],
      takenOut: true, avoidWithPP: [{ effectId: "e1", size: 10 }]
    });
    expect(consequenceComplications({ type: "contest", consequence, stayedIn: false }).value).toEqual([
      { key: "contest:e2", size: 8, cause: "contest", required: true }
    ]);
    expect(consequenceComplications({ type: "contest", consequence, stayedIn: true }).value).toEqual([
      { key: "stayIn:e1", size: 10, cause: "stayIn", required: true },
      { key: "contest:e2", size: 8, cause: "contest", required: true }
    ]);
    expect(consequenceComplications({ type: "contest", consequence: { ...consequence, ending: "gaveIn" }, stayedIn: false }).value)
      .toEqual([]);
  });

  it("a failed test offers the GM's d6; a stay-in after it gives what it bought (rules 21, 23)", () => {
    expect(consequenceComplications({ type: "test", success: false, stayIn: null }).value).toEqual([
      { key: "failedTest", size: 6, cause: "failedTest", required: false }
    ]);
    expect(consequenceComplications({ type: "test", success: false, stayIn: [{ effectId: null, size: 12 }] }).value).toEqual([
      { key: "stayIn:0", size: 12, cause: "stayIn", required: true }
    ]);
    expect(consequenceComplications({ type: "test", success: true, stayIn: null }).value).toEqual([]);
    expect(consequenceComplications({ type: "duel" })).toEqual(refused("INVALID_INPUT"));
  });

  it("a successful test offers the setter stress or a complication per effect die passed (p. 18; RQ-075)", () => {
    const against = [{ id: "e1", size: 8 }, { id: "e2", size: 4 }];
    expect(consequenceComplications({ type: "test", success: true, stayIn: null, against }).value).toEqual([
      { key: "successfulTest:e1", size: 8, cause: "successfulTest", required: false },
      { key: "successfulTest:e2", size: 4, cause: "successfulTest", required: false }
    ]);
    expect(consequenceComplications({ type: "test", success: false, stayIn: null, against }).value).toEqual([
      { key: "failedTest", size: 6, cause: "failedTest", required: false }
    ]);
  });

  it("a failed test offers its harm at the opposition's effect die before the d6, unless a stay-in was recorded (RQ-074)", () => {
    const harm = { id: "o1", size: 8 };
    expect(consequenceComplications({ type: "test", success: false, stayIn: null, harm }).value).toEqual([
      { key: "failedTestHarm:o1", size: 8, cause: "failedTestHarm", required: false },
      { key: "failedTest", size: 6, cause: "failedTest", required: false }
    ]);
    expect(consequenceComplications({ type: "test", success: false, stayIn: [{ effectId: "o1", size: 8 }], harm }).value).toEqual([
      { key: "stayIn:o1", size: 8, cause: "stayIn", required: true }
    ]);
    expect(consequenceComplications({ type: "test", success: true, stayIn: null, harm }).value).toEqual([]);
    expect(consequenceComplications({ type: "test", success: false, stayIn: null, harm: { id: "o1", size: 7 } }).value)
      .toEqual([{ key: "failedTest", size: 6, cause: "failedTest", required: false }]);
  });

  it("the effect dice that can make an asset: a successful test's, a winner's dice not used against the loser (AC-06, AC-09)", () => {
    expect(effectAssetDice({ type: "test", success: true, effects: [{ id: "e1", size: 12 }] })).toEqual([{ id: "e1", size: 12 }]);
    expect(effectAssetDice({ type: "test", success: false, effects: [{ id: "e1", size: 12 }] })).toEqual([]);
    const consequence = wonContest({
      winnerEffects: [{ id: "e1", size: 10 }, { id: "e2", size: 8 }, { id: "e3", size: 6 }],
      comparisons: [compared("e1", 10)], takenOut: true, avoidWithPP: [{ effectId: "e3", size: 12 }]
    });
    expect(effectAssetDice({ type: "contest", consequence, usedAgainstLoser: ["e1"] })).toEqual([{ id: "e2", size: 8 }]);
    expect(effectAssetDice({ type: "contest", consequence, usedAgainstLoser: null })).toEqual([]);
    expect(effectAssetDice({ type: "contest", consequence: { ...consequence, ending: "gaveIn" }, usedAgainstLoser: [] })).toEqual([]);
  });

  it("the GM gives the loser a new complication, or steps one up that is at least as large (PA5, AC-31)", () => {
    let store = run(GM, addComplication("Exhausted", GUARD_1, 6)).value.store;
    store = run(GM, addComplication("Scratched", GUARD_1, 4, 1), store).value.store;
    const card = cardFacts({ offered: [{ key: "c0", size: 6, cause: "contest", required: true }] });
    const stepped = run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "existing", traitId: id("Exhausted") } }]
    }, 2), store, ACTORS, null, card).value;
    expect(stepped.store.traits.find(t => t.id === id("Exhausted")).dice).toEqual([8]);
    expect(stepped.card).toEqual({ consequenceKeys: ["c0"] });
    expect(stepped.payment).toBeNull();
    expect(run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "existing", traitId: id("Scratched") } }]
    }, 2), store, ACTORS, null, card)).toEqual(refused("COMPLICATION_TOO_SMALL"));
    const made = run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "new", id: id("Lost the Trail"), name: "Lost the Trail" } }]
    }, 2), store, ACTORS, null, card).value;
    expect(made.store.traits.at(-1)).toMatchObject({ name: "Lost the Trail", dice: [6], origin: "contest", holder: holder(GUARD_1) });
  });

  it("a closed card gives no complications and makes no asset", () => {
    const store = run(GM, addComplication("Exhausted", GUARD_1, 6)).value.store;
    const card = cardFacts({ offered: [{ key: "c0", size: 6, cause: "contest", required: true }], closed: true });
    expect(run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "new", id: id("Lost the Trail"), name: "Lost the Trail" } }]
    }, 1), store, ACTORS, null, card)).toEqual(refused("CARD_CLOSED"));
    expect(run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e1", id: id("Bug"), name: "Bug", origin: "effect"
    }, 1), store, ACTORS, null, card)).toEqual(refused("CARD_CLOSED"));
  });

  it("a stay-in recorded after the contest's complications were given adds only its own (rule 23)", () => {
    const card = cardFacts({
      offered: [{ key: "stayIn:e1", size: 10, cause: "stayIn", required: true }, { key: "contest:e2", size: 8, cause: "contest", required: true }],
      appliedKeys: ["contest:e2"]
    });
    const result = run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "stayIn:e1", target: { kind: "new", id: id("Battered"), name: "Battered" } }]
    }), emptyTraitStore(), ACTORS, null, card).value;
    expect(result.store.traits).toEqual([expect.objectContaining({ dice: [10], origin: "stayIn" })]);
    expect(result.card).toEqual({ consequenceKeys: ["contest:e2", "stayIn:e1"] });
  });

  it("a step-up past d12 takes the loser out, even after staying in (rule 24)", () => {
    const store = run(GM, addComplication("Bleeding", GUARD_1, 12)).value.store;
    const card = cardFacts({ offered: [{ key: "c0", size: 10, cause: "stayIn", required: true }] });
    const result = run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "existing", traitId: id("Bleeding") } }]
    }, 1), store, ACTORS, null, card).value;
    expect(result.takenOut).toEqual([id("Bleeding")]);
  });

  it("refusals: applied twice, nothing left, a required one left out, an unknown key, another character's complication", () => {
    const store = run(GM, addComplication("Exhausted", ANA, 8)).value.store;
    const offered = [{ key: "c0", size: 6, cause: "contest", required: true }, { key: "c1", size: 6, cause: "contest", required: true }];
    const newItem = (key, name) => ({ key, target: { kind: "new", id: id(name), name } });
    const send = (items, card) => run(GM, request("applyConsequence", { messageId: "msg", items }, 1), store, ACTORS, null, card);
    expect(send([newItem("c0", "A")], cardFacts({ offered, appliedKeys: ["c0"] }))).toEqual(refused("CONSEQUENCE_APPLIED"));
    expect(send([], cardFacts({ offered, appliedKeys: ["c0", "c1"] }))).toEqual(refused("NOTHING_TO_APPLY"));
    expect(send([], cardFacts())).toEqual(refused("NOTHING_TO_APPLY"));
    expect(send([newItem("c0", "A")], cardFacts({ offered }))).toEqual(refused("CONSEQUENCE_INCOMPLETE"));
    expect(send([newItem("c0", "A"), newItem("c0", "B")], cardFacts({ offered }))).toEqual(refused("INVALID_INPUT"));
    expect(send([newItem("c9", "A")], cardFacts({ offered }))).toEqual(refused("INVALID_INPUT"));
    expect(send([newItem("c0", "A"), { key: "c1", target: { kind: "existing", traitId: id("Exhausted") } }], cardFacts({ offered })))
      .toEqual(refused("NOT_HOLDERS_COMPLICATION"));
    expect(run(GM, request("applyConsequence", { messageId: "msg", items: [] }, 1), store)).toEqual(refused("CARD_NOT_FOUND"));
  });

  it("the GM may leave a failed test without a complication; a side with no actor gets an unassigned one", () => {
    const card = cardFacts({ type: "test", holderKey: null, offered: [{ key: "c0", size: 6, cause: "failedTest", required: false }] });
    const result = run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "new", id: id("Lost the Trail"), name: "Lost the Trail" } }]
    }), emptyTraitStore(), ACTORS, null, card).value;
    expect(result.store.traits[0]).toMatchObject({ origin: "failedTest", dice: [6], holder: { kind: "unassigned" } });
    expect(run(GM, request("applyConsequence", {
      messageId: "msg", items: [{ key: "c0", target: { kind: "existing", traitId: id("Lost the Trail") } }]
    }, 1), result.store, ACTORS, null, card)).toEqual(refused("NOT_HOLDERS_COMPLICATION"));
  });

  it("the GM applies; so does the winner's owner when the loser is a GMC, and nobody else (PA5)", () => {
    const offered = [{ key: "c0", size: 6, cause: "contest", required: true }];
    const items = [{ key: "c0", target: { kind: "new", id: id("Pinned"), name: "Pinned" } }];
    const send = card => run(PLAYER, request("applyConsequence", { messageId: "msg", items }), emptyTraitStore(), ACTORS, null, card);
    expect(send(cardFacts({ offered, winnerOwnedBySender: true })).ok).toBe(true);
    expect(send(cardFacts({ offered, winnerOwnedBySender: false }))).toEqual(refused("GM_ONLY"));
    expect(send(cardFacts({ offered, winnerOwnedBySender: true, loserIsBank: false, holderKey: ANA }))).toEqual(refused("GM_ONLY"));
  });

  it("the GM makes an asset from an effect die, capped, for the roller; each die once (AC-06, AC-07)", () => {
    const card = cardFacts({ type: "test", assetEffects: [{ id: "e1", size: 12 }, { id: "e2", size: 8 }] });
    const capped = run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e1", id: id("Wiretap"), name: "Wiretap", origin: "effect", cap: 10
    }), emptyTraitStore(), ACTORS, null, card).value;
    expect(capped.store.traits[0]).toMatchObject({
      name: "Wiretap", kind: "asset", dice: [10], origin: "effect", holder: holder(ANA), duration: "scene"
    });
    expect(capped.card).toEqual({ assetEffect: "e1" });
    expect(capped.payment).toBeNull();
    const clue = run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e2", id: id("Guard Rotation"), name: "Guard Rotation", origin: "clue"
    }), emptyTraitStore(), ACTORS, null, card).value;
    expect(clue.store.traits[0]).toMatchObject({ dice: [8], origin: "clue" });
    const used = cardFacts({ type: "test", assetEffects: [{ id: "e1", size: 12 }], assetsMade: ["e1"] });
    const again = request("createEffectAsset", { messageId: "msg", effectId: "e1", id: id("Bug"), name: "Bug", origin: "effect" });
    expect(run(GM, again, emptyTraitStore(), ACTORS, null, used)).toEqual(refused("EFFECT_DIE_USED"));
    expect(run(GM, { ...again, actionId: "action-x-0001" }, emptyTraitStore(), ACTORS, null, cardFacts({ type: "test" })))
      .toEqual(refused("EFFECT_DIE_NOT_FOUND"));
    expect(run(PLAYER, { ...again, actionId: "action-x-0002" }, emptyTraitStore(), ACTORS, null, card)).toEqual(refused("GM_ONLY"));
  });

  it("a contest's spare effect die makes an asset, never a clue; a card with no roller character refuses", () => {
    const card = cardFacts({ assetEffects: [{ id: "e2", size: 8 }] });
    const asset = request("createEffectAsset", { messageId: "msg", effectId: "e2", id: id("Higher Ground"), name: "Higher Ground", origin: "effect" });
    expect(run(GM, asset, emptyTraitStore(), ACTORS, null, card).value.store.traits[0]).toMatchObject({ dice: [8], origin: "effect" });
    expect(run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e2", id: id("Clue"), name: "Clue", origin: "clue"
    }), emptyTraitStore(), ACTORS, null, card)).toEqual(refused("INVALID_INPUT"));
    expect(run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e2", id: id("Ledge"), name: "Ledge", origin: "effect"
    }), emptyTraitStore(), ACTORS, null, cardFacts({ assetEffects: [{ id: "e2", size: 8 }], assetHolderKey: null })))
      .toEqual(refused("ACTOR_NOT_FOUND"));
  });
});

describe("giving a clue and acting through a complication past d12 (step 4.8d)", () => {
  const BEN = "Actor.Ben0000000000000";
  const WITH_BEN = { ...ACTORS, [BEN]: { ownedBySender: false, holdsPlotPoints: true, balance: 0 } };
  const contestCard = (overrides = {}) => cardFacts({
    sides: [{ key: "initiator", actorKey: ANA }, { key: "opposition", actorKey: GUARD_1 }], actedThrough: [], open: true, ...overrides
  });

  it("AC-07 a clue asset is handed to another character for 1 PP from its holder; a bought asset can't be", () => {
    const card = cardFacts({ type: "test", assetEffects: [{ id: "e1", size: 8 }] });
    let store = run(GM, request("createEffectAsset", {
      messageId: "msg", effectId: "e1", id: id("Guard Rotation"), name: "Guard Rotation", origin: "clue"
    }), emptyTraitStore(), WITH_BEN, null, card).value.store;
    const given = run(PLAYER, request("giveClue", { traitId: id("Guard Rotation"), holder: holder(BEN) }, 1), store, WITH_BEN).value;
    expect(given.store.traits[0].holder).toEqual(holder(BEN));
    expect(given.payment).toMatchObject({ account: { kind: "actor", actorKey: ANA }, delta: -1, balance: 1 });
    expect(given.payment.line.reason).toBe("ASSET_GIVE");
    store = run(PLAYER, request("buyAsset", { id: id("Rope"), name: "Rope", holder: holder(ANA) }, 1), store, WITH_BEN).value.store;
    expect(run(PLAYER, request("giveClue", { traitId: id("Rope"), holder: holder(BEN) }, 2), store, WITH_BEN))
      .toEqual(refused("NOT_A_CLUE_ASSET"));
    expect(run(PLAYER, request("giveClue", { traitId: id("Guard Rotation"), holder: holder("Actor.Gone000000000000") }, 2), store, WITH_BEN))
      .toEqual(refused("ACTOR_NOT_FOUND"));
  });

  it("AC-39 a character taken out by a complication acts through it for 1 PP; the card records the side once", () => {
    let store = run(GM, addComplication("Buried in Debris", ANA, 12)).value.store;
    store = run(GM, request("step", { traitId: id("Buried in Debris"), steps: 1 }, 1), store).value.store;
    const acted = run(PLAYER, request("actThrough", { messageId: "msg", side: "initiator" }, 2), store, ACTORS, null, contestCard()).value;
    expect(acted.payment).toMatchObject({ delta: -1, balance: 1 });
    expect(acted.payment.line).toMatchObject({ reason: "ACT_THROUGH_COMPLICATION", label: "Buried in Debris" });
    expect(acted.card).toEqual({ actThroughSide: "initiator" });
    expect(acted.store.traits).toEqual(store.traits);
    expect(run(PLAYER, request("actThrough", { messageId: "msg", side: "initiator" }, 2), store, ACTORS, null,
      contestCard({ actedThrough: ["initiator"] }))).toEqual(refused("ALREADY_ACTING_THROUGH"));
  });

  it("act-through refusals: not taken out, another's character, an unknown side, a closed card", () => {
    const store = run(GM, addComplication("Bruised", ANA, 8)).value.store;
    const send = (sender, side, card) => run(sender, request("actThrough", { messageId: "msg", side }, 1), store, ACTORS, null, card);
    expect(send(PLAYER, "initiator", contestCard())).toEqual(refused("NOT_TAKEN_OUT_BY_COMPLICATION"));
    expect(send(PLAYER, "opposition", contestCard())).toEqual(refused("NOT_YOUR_CHARACTER"));
    expect(send(PLAYER, "nobody", contestCard())).toEqual(refused("INVALID_INPUT"));
    expect(send(PLAYER, "initiator", contestCard({ open: false }))).toEqual(refused("CARD_CLOSED"));
    expect(send(PLAYER, "initiator", null)).toEqual(refused("CARD_NOT_FOUND"));
  });

  it("a GMC acts through for free, with the warning that no bank price is listed (RQ-043)", () => {
    let store = run(GM, addComplication("Pinned", GUARD_1, 12)).value.store;
    store = run(GM, request("step", { traitId: id("Pinned"), steps: 1 }, 1), store).value.store;
    const acted = run(GM, request("actThrough", { messageId: "msg", side: "opposition" }, 2), store, ACTORS, null, contestCard()).value;
    expect(acted.payment).toBeNull();
    expect(acted.warnings).toEqual(["BANK_SPEND_NOT_LISTED"]);
  });
});

describe("signature assets and relationships (step 4.9, ADR-058)", () => {
  const BEN = "Actor.Ben0000000000000";
  const SIG = "cpSetSignature00";
  const REL = "cpSetRelations00";
  const sabre = { id: id("Old Sabre"), name: "Old Sabre", dice: [10] };
  const coin = { id: id("Lucky Coin"), name: "Lucky Coin", dice: [8] };
  const anaFacts = (sigEntries = [sabre], relEntries = []) => ({
    ...ACTORS[ANA],
    marked: {
      [SIG]: { mark: "signatureAssets", entries: sigEntries },
      [REL]: { mark: "sessionRelationships", entries: relEntries }
    }
  });
  const actors = (ana = anaFacts()) => ({
    ...ACTORS,
    [ANA]: ana,
    [BEN]: { ownedBySender: false, holdsPlotPoints: true, balance: 1, marked: { [SIG]: { mark: "signatureAssets", entries: [coin] } } }
  });
  const go = (sender, req, store = emptyTraitStore(), facts = actors(), roll = null) => run(sender, req, store, facts, roll);
  const lose = (extra, revision = 0) => request("loseSignatureAsset", { actorKey: ANA, setId: SIG, entryId: sabre.id, ...extra }, revision);

  it("AC-42 a signature asset put out of action stays in the entry; recovering it for a PP or between sessions", () => {
    const lost = go(PLAYER, lose({ outOfAction: true })).value;
    expect(lost.payment).toBeNull();
    expect(lost.store.revision).toBe(1);
    const lostEntry = { ...sabre, lost: { outOfAction: true, preLossDice: [10] } };
    expect(lost.actorEntries).toEqual([{ actorKey: ANA, setId: SIG, entryId: sabre.id, entry: lostEntry }]);

    const withLost = actors(anaFacts([lostEntry]));
    const recover = route => request("recoverSignatureAsset", { actorKey: ANA, setId: SIG, entryId: sabre.id, route }, 1);
    const paid = go(PLAYER, recover("pp"), lost.store, withLost).value;
    expect(paid.actorEntries).toEqual([{ actorKey: ANA, setId: SIG, entryId: sabre.id, entry: { ...sabre, lost: null } }]);
    expect(paid.payment).toMatchObject({ account: { kind: "actor", actorKey: ANA }, delta: -1, balance: 1 });
    expect(paid.payment.line).toMatchObject({ reason: "SIGNATURE_ASSET_RECOVER", label: "Old Sabre" });
    const free = go(PLAYER, recover("betweenSessions"), lost.store, withLost).value;
    expect(free.actorEntries[0].entry).toEqual({ ...sabre, lost: null });
    expect(free.payment).toBeNull();
    expect(go(PLAYER, recover("pp"), lost.store, actors())).toEqual(refused("SIGNATURE_ASSET_NOT_LOST"));
  });

  it("AC-43 damage steps the dice down and recovery restores the dice from before the first loss (RQ-051)", () => {
    const damaged = go(GM, lose({ steps: -1 })).value.actorEntries[0].entry;
    expect(damaged).toEqual({ ...sabre, dice: [8], lost: { outOfAction: false, preLossDice: [10] } });
    const out = go(GM, lose({ outOfAction: true }), emptyTraitStore(), actors(anaFacts([damaged]))).value.actorEntries[0].entry;
    expect(out.lost).toEqual({ outOfAction: true, preLossDice: [10] });
    const back = go(PLAYER, request("recoverSignatureAsset", {
      actorKey: ANA, setId: SIG, entryId: sabre.id, route: "pp"
    }), emptyTraitStore(), actors(anaFacts([out]))).value;
    expect(back.actorEntries[0].entry).toEqual({ ...sabre, lost: null });
  });

  it("signature assets: refusals for the set, the entry, the character and the payer", () => {
    expect(go(PLAYER, lose({ outOfAction: true, setId: REL }), emptyTraitStore(), actors())).toEqual(refused("SET_NOT_MARKED"));
    expect(go(PLAYER, lose({ outOfAction: true, setId: "cpSetNowhere0000" }), emptyTraitStore(), actors()))
      .toEqual(refused("SET_NOT_MARKED"));
    expect(go(PLAYER, lose({ outOfAction: true, entryId: id("Nothing") }), emptyTraitStore(), actors()))
      .toEqual(refused("TRAIT_NOT_FOUND"));
    expect(go(PLAYER, lose({}), emptyTraitStore(), actors())).toEqual(refused("INVALID_INPUT"));
    expect(go(PLAYER, lose({ steps: -4 }), emptyTraitStore(), actors())).toEqual(refused("SIGNATURE_ASSET_STEP_BELOW_D4"));
    expect(go(PLAYER, lose({ outOfAction: true, actorKey: BEN }), emptyTraitStore(), actors())).toEqual(refused("NOT_YOUR_CHARACTER"));
    expect(go(PLAYER, lose({ outOfAction: true, actorKey: undefined }), emptyTraitStore(), actors())).toEqual(refused("ACTOR_NOT_FOUND"));
    const lostEntry = { ...sabre, lost: { outOfAction: true, preLossDice: [10] } };
    const broke = actors({ ...anaFacts([lostEntry]), balance: 0 });
    expect(go(PLAYER, request("recoverSignatureAsset", { actorKey: ANA, setId: SIG, entryId: sabre.id, route: "pp" }),
      emptyTraitStore(), broke)).toEqual(refused("PP_INSUFFICIENT"));
  });

  it("a GMC's signature asset is recovered by the GM at no cost, with BANK_SPEND_NOT_LISTED (RQ-043)", () => {
    const lostEntry = { ...sabre, lost: { outOfAction: true, preLossDice: [10] } };
    const gmc = { ...actors(), [GUARD_1]: { ...ACTORS[GUARD_1], marked: { [SIG]: { mark: "signatureAssets", entries: [lostEntry] } } } };
    const req = () => request("recoverSignatureAsset", { actorKey: GUARD_1, setId: SIG, entryId: sabre.id, route: "pp" });
    const result = go(GM, req(), emptyTraitStore(), gmc).value;
    expect(result.payment).toBeNull();
    expect(result.warnings).toEqual(["BANK_SPEND_NOT_LISTED"]);
    expect(go(PLAYER, req(), emptyTraitStore(), gmc)).toEqual(refused("NOT_YOUR_CHARACTER"));
  });

  it("AC-46 a d6 relationship for the session, bought for 1 PP into the marked set", () => {
    const create = (extra = {}, revision = 0) => request("createRelationship", {
      actorKey: ANA, setId: REL, id: id("Dockmaster Ruiz"), name: "Dockmaster Ruiz", ...extra
    }, revision);
    const made = go(PLAYER, create()).value;
    expect(made.actorEntries).toEqual([{
      actorKey: ANA, setId: REL, entryId: id("Dockmaster Ruiz"),
      entry: { id: id("Dockmaster Ruiz"), defId: null, name: "Dockmaster Ruiz", dice: [6], sessionOnly: true }
    }]);
    expect(made.payment).toMatchObject({ delta: -1, balance: 1 });
    expect(made.payment.line.reason).toBe("RELATIONSHIP_CREATE");
    const taken = actors(anaFacts([sabre], [{ id: id("Dockmaster Ruiz"), name: "Ruiz", dice: [8] }]));
    expect(go(PLAYER, create(), emptyTraitStore(), taken)).toEqual(refused("DUPLICATE_TRAIT_ID"));
    expect(go(PLAYER, create({ setId: SIG }), emptyTraitStore(), actors())).toEqual(refused("SET_NOT_MARKED"));
    expect(go(PLAYER, create({ name: " " }), emptyTraitStore(), actors())).toEqual(refused("INVALID_INPUT"));
    expect(go(PLAYER, create(), emptyTraitStore(), actors({ ...anaFacts(), balance: 0 }))).toEqual(refused("PP_INSUFFICIENT"));
  });

  it("AC-44 borrowing another character's signature asset makes an ordinary d6 asset for 1 PP; the owner's entry stays", () => {
    const borrow = (extra = {}) => request("borrowSignatureAsset", {
      actorKey: ANA, id: id("Borrowed Coin"), name: "Lucky Coin (borrowed)", from: { actorKey: BEN, setId: SIG, entryId: coin.id },
      ...extra
    });
    const result = go(PLAYER, borrow()).value;
    expect(result.store.traits).toEqual([expect.objectContaining({
      id: id("Borrowed Coin"), kind: "asset", name: "Lucky Coin (borrowed)", dice: [6], holder: holder(ANA), origin: "borrowed",
      borrowedFrom: { actorId: BEN, traitId: coin.id }
    })]);
    expect(result.payment).toMatchObject({ account: { kind: "actor", actorKey: ANA }, delta: -1 });
    expect(result.payment.line.reason).toBe("ASSET_CREATE");
    expect(result.actorEntries).toEqual([]);
    expect(go(PLAYER, borrow({ name: undefined })).value.store.traits[0].name).toBe("Lucky Coin");
    expect(go(PLAYER, borrow({ from: { actorKey: ANA, setId: SIG, entryId: sabre.id } }))).toEqual(refused("SAME_HOLDER"));
    expect(go(PLAYER, borrow({ from: { actorKey: "Actor.Gone000000000000", setId: SIG, entryId: coin.id } })))
      .toEqual(refused("ACTOR_NOT_FOUND"));
    expect(go(PLAYER, borrow({ from: { actorKey: BEN, setId: SIG, entryId: id("Nothing") } }))).toEqual(refused("TRAIT_NOT_FOUND"));
    expect(go(PLAYER, borrow({ from: null }))).toEqual(refused("INVALID_INPUT"));
  });

  it("AC-22 (b) opportunities step a signature asset up for the scene, read from the character, not the request", () => {
    const roll = gmRoll([die("d1", 8, 1), die("d2", 6, 1), die("d3", 10, 9)]);
    const result = go(PLAYER, request("useOpportunities", {
      actorKey: ANA, uses: [{
        opportunityIds: ["d1", "d2"], direction: "up",
        target: { kind: "signature", actorId: ANA, traitId: sabre.id, label: "Fake", dice: [4] }
      }]
    }), emptyTraitStore(), actors(), roll).value;
    expect(result.store.sceneBoosts).toEqual([{ actorId: ANA, traitId: sabre.id, steps: 1 }]);
    expect(result.changes).toEqual([expect.objectContaining({ from: 10, to: 12, lostSteps: 1 })]);
    expect(result.payment.line).toMatchObject({ reason: "OPPORTUNITY", label: "Old Sabre" });
    const ended = go(GM, request("endScene", {}, 1), result.store, actors()).value;
    expect(ended.store.sceneBoosts).toEqual([]);
  });

  it("End session removes the relationships bought for the session from every character", () => {
    const mentor = { id: id("Mentor Vale"), name: "Mentor Vale", dice: [8] };
    const ruiz = { id: id("Dockmaster Ruiz"), defId: null, name: "Dockmaster Ruiz", dice: [6], sessionOnly: true };
    const facts = actors(anaFacts([sabre], [mentor, ruiz]));
    expect(previewEnd(emptyTraitStore(), "session", facts).value.expiringRelationships).toEqual([
      { actorKey: ANA, setId: REL, entryId: ruiz.id, name: "Dockmaster Ruiz" }
    ]);
    expect(previewEnd(emptyTraitStore(), "scene", facts).value.expiringRelationships).toEqual([]);
    const ended = go(GM, request("endSession", {}), emptyTraitStore(), facts).value;
    expect(ended.actorEntries).toEqual([{ actorKey: ANA, setId: REL, entryId: ruiz.id, entry: null }]);
    expect(go(GM, request("endScene", {}), emptyTraitStore(), facts).value.actorEntries).toEqual([]);
  });

  describe("making an asset a signature asset with a growth mod on (RQ-077 A)", () => {
    const grow = (sender, req, store, facts = actors(), growth = true) => dispatchTraitStoreRequest({
      sender, request: req, store, actors: facts, growth
    });
    /** A store holding Ana's session asset Salvaged Rifle d8 (revision 1). */
    const withLoot = () => run(GM, request("addAsset", {
      id: id("Salvaged Rifle"), name: "Salvaged Rifle", size: 8, holder: holder(ANA), keepForSession: true
    }), emptyTraitStore(), actors()).value.store;
    const make = (extra = {}) => request("makeSignatureAsset", {
      traitId: id("Salvaged Rifle"), setId: SIG, id: id("Rifle Entry"), size: 6, ...extra
    }, 1);

    it("moves the asset off the tracker into the holder's signature asset set at the die the GM chose", () => {
      const result = grow(GM, make(), withLoot()).value;
      expect(result.store.traits).toEqual([]);
      expect(result.removedIds).toEqual([id("Salvaged Rifle")]);
      expect(result.payment).toBeNull();
      expect(result.actorEntries).toEqual([{
        actorKey: ANA, setId: SIG, entryId: id("Rifle Entry"),
        entry: { id: id("Rifle Entry"), defId: null, name: "Salvaged Rifle", dice: [6], sfx: [] }
      }]);
      expect(grow(GM, make({ size: 8 }), withLoot()).value.actorEntries[0].entry.dice).toEqual([8]);
    });

    it("is refused without a growth mod, and for a player", () => {
      expect(grow(GM, make(), withLoot(), actors(), false)).toEqual(refused("GROWTH_MOD_OFF"));
      expect(run(GM, make(), withLoot(), actors())).toEqual(refused("GROWTH_MOD_OFF"));
      expect(grow(PLAYER, make(), withLoot())).toEqual(refused("GM_ONLY"));
      expect(TRAIT_STORE_ACTIONS.makeSignatureAsset).toBe("gm");
    });

    it("refuses what can't become a signature asset", () => {
      const store = withLoot();
      expect(grow(GM, make({ traitId: id("Nothing") }), store)).toEqual(refused("TRAIT_NOT_FOUND"));
      expect(grow(GM, make({ setId: REL }), store)).toEqual(refused("SET_NOT_MARKED"));
      expect(grow(GM, make({ size: 5 }), store)).toEqual(refused("INVALID_DIE_SIZE"));
      expect(grow(GM, make({ id: "short" }), store)).toEqual(refused("INVALID_INPUT"));
      expect(grow(GM, make({ id: sabre.id }), store)).toEqual(refused("DUPLICATE_TRAIT_ID"));
      const scene = run(GM, request("addAsset", {
        id: id("Searchlight"), name: "Searchlight", size: 6, holder: { kind: "scene" }
      }), emptyTraitStore(), actors()).value.store;
      expect(grow(GM, make({ traitId: id("Searchlight") }), scene)).toEqual(refused("NOT_A_CHARACTER_ASSET"));
      const complication = run(GM, addComplication("Sprained Ankle", ANA), emptyTraitStore(), actors()).value.store;
      expect(grow(GM, make({ traitId: id("Sprained Ankle") }), complication)).toEqual(refused("NOT_A_CHARACTER_ASSET"));
      const noSet = { ...actors(), [ANA]: { ...ACTORS[ANA], marked: {} } };
      expect(grow(GM, make(), store, noSet)).toEqual(refused("SET_NOT_MARKED"));
    });
  });

  it("the new actions are a character owner's", () => {
    for ( const action of ["loseSignatureAsset", "recoverSignatureAsset", "createRelationship", "borrowSignatureAsset"] ) {
      expect(TRAIT_STORE_ACTIONS[action]).toBe("owner");
    }
  });
});

describe("pushed stress on the roll card (Pushing Stress, MOD, p. 40; RQ-071 A)", () => {
  const pushedDie = (dieId, size, result) => ({
    ...die(dieId, size, result), source: { kind: "pushedStress", actorId: ANA, traitId: "fatigue000000000", label: "Fatigue" }
  });

  it("adds up hitches on the pushed stress and names it for the step-up when the choice is finished", () => {
    const roll = playerRoll([pushedDie("d1", 10, 5), die("d2", 8, 1), die("d3", 6, 1)]);
    const first = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d2"], target: { kind: "pushedStress" } }], finish: false
    }), emptyTraitStore(), ACTORS, roll).value;
    expect(first.roll).toMatchObject({ pushedSteps: 1, hitchesDone: false });
    expect(first.roll.pushedStress).toBeUndefined();
    expect(first.roll.pendingLines.map(l => l.reason)).toEqual(["HITCH_PUSHED_STRESS"]);
    const second = run(GM, request("activateHitches", {
      allocations: [{ hitchIds: ["d3"], target: { kind: "pushedStress" } }], finish: true
    }, 1), first.store, ACTORS, { ...roll, rolled: first.roll.rolled, pushedSteps: 1 }).value;
    expect(second.roll).toMatchObject({ pushedSteps: 2, hitchesDone: true });
    expect(second.roll.pushedStress).toEqual({ actorKey: ANA, typeId: "fatigue000000000", hitches: 2 });
  });

  it("the roller finishes a roll with pushed stress and no hitches: one step, nothing to pay", () => {
    const roll = playerRoll([pushedDie("d1", 8, 5), die("d2", 6, 3)], { senderOwnsCard: true });
    const result = run(PLAYER, request("activateHitches", { allocations: [], finish: true }), emptyTraitStore(), ACTORS, roll).value;
    expect(result.roll.pushedStress).toEqual({ actorKey: ANA, typeId: "fatigue000000000", hitches: 0 });
    expect(result.roll.pendingLines).toEqual([]);
    expect(result.payment).toBeNull();
  });
});

describe("stress as a card's consequence (Stress, MOD, p. 39; RQ-070 reading C)", () => {
  it("the GM gives one consequence as stress and another as a complication, in one request", () => {
    const card = cardFacts({
      holderKey: ANA,
      offered: [{ key: "stayIn:e1", size: 10, cause: "stayIn", required: true }, { key: "contest:e2", size: 6, cause: "contest", required: true }]
    });
    const result = run(GM, request("applyConsequence", { messageId: "msg", items: [
      { key: "stayIn:e1", target: { kind: "stress", setId: "stressSet0000000", typeId: "fatigue000000000" } },
      { key: "contest:e2", target: { kind: "new", id: id("Pinned"), name: "Pinned" } }
    ] }), emptyTraitStore(), ACTORS, null, card).value;
    expect(result.stressHits).toEqual([
      { key: "stayIn:e1", actorKey: ANA, setId: "stressSet0000000", typeId: "fatigue000000000", incoming: 10 }
    ]);
    expect(result.store.traits).toEqual([expect.objectContaining({ name: "Pinned", dice: [6] })]);
    expect(result.card).toEqual({ consequenceKeys: ["stayIn:e1", "contest:e2"] });
  });

  it("a failed test's harm is given only as stress (RQ-074)", () => {
    const offered = [
      { key: "failedTestHarm:o1", size: 8, cause: "failedTestHarm", required: false },
      { key: "failedTest", size: 6, cause: "failedTest", required: false }
    ];
    const card = cardFacts({ type: "test", holderKey: ANA, offered });
    expect(run(GM, request("applyConsequence", { messageId: "msg", items: [
      { key: "failedTestHarm:o1", target: { kind: "new", id: id("Hurt"), name: "Hurt" } }
    ] }), emptyTraitStore(), ACTORS, null, card)).toEqual(refused("HARM_NEEDS_STRESS"));
    const given = run(GM, request("applyConsequence", { messageId: "msg", items: [
      { key: "failedTestHarm:o1", target: { kind: "stress", setId: "stressSet0000000", typeId: "fatigue000000000" } },
      { key: "failedTest", target: { kind: "new", id: id("Lost"), name: "Lost" } }
    ] }), emptyTraitStore(), ACTORS, null, card).value;
    expect(given.stressHits).toEqual([
      { key: "failedTestHarm:o1", actorKey: ANA, setId: "stressSet0000000", typeId: "fatigue000000000", incoming: 8 }
    ]);
    expect(given.store.traits).toEqual([expect.objectContaining({ name: "Lost", dice: [6], origin: "failedTest" })]);
    expect(given.card).toEqual({ consequenceKeys: ["failedTestHarm:o1", "failedTest"] });
  });

  it("stress alone writes no complication; a side without a character can't take stress", () => {
    const offered = [{ key: "failedTest", size: 6, cause: "failedTest", required: false }];
    const alone = run(GM, request("applyConsequence", { messageId: "msg", items: [
      { key: "failedTest", target: { kind: "stress", setId: "stressSet0000000", typeId: "fatigue000000000" } }
    ] }), emptyTraitStore(), ACTORS, null, cardFacts({ type: "test", holderKey: ANA, offered })).value;
    expect(alone.store.traits).toEqual([]);
    expect(alone.stressHits).toHaveLength(1);
    expect(run(GM, request("applyConsequence", { messageId: "msg", items: [
      { key: "failedTest", target: { kind: "stress", setId: "stressSet0000000", typeId: "fatigue000000000" } }
    ] }), emptyTraitStore(), ACTORS, null, cardFacts({ type: "test", holderKey: null, offered }))).toEqual(refused("STRESS_NEEDS_PC"));
  });
});
