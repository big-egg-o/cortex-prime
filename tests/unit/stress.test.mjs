import { describe, expect, it } from "vitest";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { defaultGameConfig, validateGameConfig } from "../../module/rules/game-config.mjs";
import { DEFAULT_MOB_SET, actorLayout } from "../../module/rules/actor-layout.mjs";
import {
  endStressedOutChanges, gmcThreat, harmStatus, holdsOwnTrackTypes, isOwnTrackEntry, opposingGmcKeys, pushStressChanges, pushableStress, pushedStressPoolDie, recoverTrackChanges, reinstateChanges, restStressChanges, stressPoolChoices, stressSetOfType, stressStayIn, stressedOutRoll, stressTypes, stressAfterHit, takeStressChanges, trackAfterRecovery, traumaAfterStressOut, traumaTypes
} from "../../module/rules/stress.mjs";

function tracks() {
  let index = 0;
  const makeId = () => String(++index).padStart(16, "0");
  const config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", makeId);
  const set = config.traitSets.at(-1);
  const defId = set.traits[0].id;
  const system = { traits: { [set.id]: { entries: [{ id: makeId(), defId, dice: [8], tags: ["keep"] }] } } };
  return { config, set, system, entries: system.traits[set.id].entries };
}

describe("Stress and Trauma tracks (MOD, Handbook pp. 39–41)", () => {
  it("uses a single die, with an empty rating for an unaffected type", () => {
    const { config, set } = tracks();
    expect(validateGameConfig(config).ok).toBe(true);
    for ( const change of [{ fallbackDie: 4 }, { startingRating: 6 }, { multiDice: true }, { hasDice: false }] ) {
      expect(validateGameConfig({ ...config, traitSets: [...config.traitSets.slice(0, -1), { ...set, ...change }] }).errors)
        .toContainEqual({ code: "INVALID_HARM_TRACK", path: `traitSets.${config.traitSets.length - 1}.features` });
    }
  });

  it("keeps all entry metadata and leaves orphaned definitions and the original state alone", () => {
    const { config, set, system, entries } = tracks();
    const orphan = { id: "orphan0000000000", defId: "retired000000000", dice: [10] };
    entries.push(orphan);
    expect(restStressChanges(config, system).value[set.id].entries).toEqual([{ ...entries[0], dice: [6] }, orphan]);
    expect(entries[0].dice).toEqual([8]);
    config.mods.stress.enabled = false;
    expect(restStressChanges(config, system).value).toEqual({});
  });

  it("gives the second track the first track's type names, so the types pair (ADR-061)", () => {
    let index = 0;
    const makeId = () => String(++index).padStart(16, "0");
    for ( const [first, second] of [["stress", "trauma"], ["trauma", "stress"]] ) {
      const name = { stress: "Stress", trauma: "Trauma" };
      let config = addHarmTrack(defaultGameConfig(), first, name[first], makeId);
      config.traitSets.at(-1).traits.push({ id: makeId(), name: "Mental" });
      config = addHarmTrack(config, second, name[second], makeId);
      const [a, b] = config.traitSets.slice(-2);
      expect(b.name).toBe(name[second]);
      expect(b.traits.map(def => def.name)).toEqual([name[first], "Mental"]);
      expect(new Set(b.traits.map(def => def.id)).size).toBe(2);
      expect(b.traits.some(def => a.traits.some(x => x.id === def.id))).toBe(false);
      expect(validateGameConfig(config).ok).toBe(true);
    }
    const alone = addHarmTrack(defaultGameConfig(), "trauma", "Trauma", makeId).traitSets.at(-1);
    expect(alone.traits.map(def => def.name)).toEqual(["Trauma"]);
  });

  it("refuses a stored multi-die rating without changing the actor", () => {
    const { config, system, entries } = tracks();
    entries[0].dice = [8, 8];
    expect(restStressChanges(config, system)).toEqual({ ok: false, code: "INVALID_STRESS_RATING" });
    expect(entries[0].dice).toEqual([8, 8]);
  });
});

function harm({ trauma = true, traumaName = "Fatigue" } = {}) {
  let index = 100;
  const makeId = () => String(++index).padStart(16, "0");
  let config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", makeId);
  if ( trauma ) config = addHarmTrack(config, "trauma", traumaName, makeId);
  else config.mods.trauma = { enabled: false };
  const stress = config.traitSets.find(set => set.features.stress);
  const traumaSet = config.traitSets.find(set => set.features.trauma) ?? null;
  return { config, stress, trauma: traumaSet, typeId: stress.traits[0].id, makeId, system: { traits: {} } };
}

/** Apply a partial traits update the way an actor update replaces each named set. */
function apply(system, traits) {
  return { ...system, traits: { ...system.traits, ...traits } };
}

describe("Taking stress (MOD, Handbook pp. 39–41)", () => {
  it("ST-01 to ST-03: no or smaller stress becomes the effect die, equal or larger steps up", () => {
    expect(stressAfterHit(null, 8).value).toEqual({ die: 8, pastD12: false });
    expect(stressAfterHit(8, 8).value).toEqual({ die: 10, pastD12: false });
    expect(stressAfterHit(8, 12).value).toEqual({ die: 12, pastD12: false });
    expect(stressAfterHit(10, 6).value).toEqual({ die: 12, pastD12: false });
    expect(stressAfterHit(12, 4).value).toEqual({ die: 12, pastD12: true });
    expect(stressAfterHit(null, 5)).toEqual({ ok: false, code: "INVALID_STRESS_DIE" });
  });

  it("trauma starts at d6 and steps up; past d12 the character is out of the game", () => {
    expect(traumaAfterStressOut(null).value).toEqual({ die: 6, pastD12: false });
    expect(traumaAfterStressOut(6).value).toEqual({ die: 8, pastD12: false });
    expect(traumaAfterStressOut(12).value).toEqual({ die: 12, pastD12: true });
  });

  it("creates the entry of an unaffected fixed type and keeps other fields of an existing one", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const first = takeStressChanges(config, system, { setId: stress.id, typeId, incoming: 8 }, makeId);
    expect(first.value.outcome).toEqual({ stress: 8, stressedOut: false, trauma: null, outOfGame: false });
    const [entry] = first.value.traits[stress.id].entries;
    expect(entry).toMatchObject({ defId: typeId, name: "Fatigue", dice: [8] });
    const tagged = apply(system, { [stress.id]: { entries: [{ ...entry, tags: ["keep"] }] } });
    const second = takeStressChanges(config, tagged, { setId: stress.id, typeId, incoming: 8 }, makeId);
    expect(second.value.traits[stress.id].entries).toEqual([{ ...entry, tags: ["keep"], dice: [10] }]);
    expect(tagged.traits[stress.id].entries[0].dice).toEqual([8]);
  });

  it("ST-04: stress past d12 stresses the PC out and gives d6 trauma of the same type", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const start = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12] }] } });
    const result = takeStressChanges(config, start, { setId: stress.id, typeId, incoming: 6 }, makeId);
    expect(result.value.outcome).toEqual({ stress: 12, stressedOut: true, trauma: 6, outOfGame: false });
    expect(result.value.traits[stress.id].entries[0]).toMatchObject({ dice: [12], takenOut: true });
    expect(result.value.traits[trauma.id].entries[0]).toMatchObject({ defId: trauma.traits[0].id, dice: [6] });
    const after = apply(start, result.value.traits);
    expect(harmStatus(config, after)).toEqual({ stressedOut: true, outOfGame: false });
  });

  it("ST-PT2: a stressed-out PC's roll is blocked for a player, and a GM may roll anyway", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const start = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12] }] } });
    const out = apply(start, takeStressChanges(config, start, { setId: stress.id, typeId, incoming: 6 }, makeId).value.traits);
    expect(stressedOutRoll(config, "pc", out, false)).toBe("blocked");
    expect(stressedOutRoll(config, "pc", out, true)).toBe("override");
    expect(stressedOutRoll(config, "pc", start, false)).toBeNull();
    expect(stressedOutRoll(config, "gmc", out, false)).toBeNull();
    expect(stressedOutRoll(config, null, null, false)).toBeNull();
    const back = apply(out, endStressedOutChanges(config, out).value);
    expect(stressedOutRoll(config, "pc", back, false)).toBeNull();
  });

  it("existing trauma steps up, and past d12 takes the character out of the game", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const make = traumaDie => apply(system, {
      [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12] }] },
      [trauma.id]: { entries: [{ id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [traumaDie] }] }
    });
    expect(takeStressChanges(config, make(6), { setId: stress.id, typeId, incoming: 12 }, makeId).value.outcome.trauma).toBe(8);
    const gone = takeStressChanges(config, make(12), { setId: stress.id, typeId, incoming: 12 }, makeId);
    expect(gone.value.outcome).toMatchObject({ trauma: 12, outOfGame: true });
    expect(gone.value.traits[trauma.id].entries[0].takenOut).toBe(true);
    const after = apply(make(12), gone.value.traits);
    expect(harmStatus(config, after).outOfGame).toBe(true);
    expect(takeStressChanges(config, after, { setId: stress.id, typeId, incoming: 4 }, makeId)).toEqual({ ok: false, code: "OUT_OF_GAME" });
  });

  it("reinstating clears only the out-of-the-game mark and keeps every rating", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const retired = { id: makeId(), defId: makeId(), dice: [12], takenOut: true };
    const out = apply(system, {
      [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12], takenOut: true }] },
      [trauma.id]: { entries: [{ id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [12], takenOut: true }, retired] }
    });
    expect(harmStatus(config, out)).toEqual({ stressedOut: true, outOfGame: true });
    const change = reinstateChanges(config, out);
    expect(change.ok).toBe(true);
    expect(Object.keys(change.value)).toEqual([trauma.id]);
    const back = apply(out, change.value);
    expect(back.traits[trauma.id].entries[0]).toEqual({ id: out.traits[trauma.id].entries[0].id, defId: trauma.traits[0].id, name: "Fatigue", dice: [12] });
    expect(back.traits[trauma.id].entries[1]).toEqual(retired);
    expect(back.traits[stress.id]).toBe(out.traits[stress.id]);
    expect(harmStatus(config, back)).toEqual({ stressedOut: true, outOfGame: false });
    expect(reinstateChanges(config, back).value).toEqual({});
    // Stress works again; one more stress still goes to the trauma die (RQ-069 A).
    expect(takeStressChanges(config, back, { setId: stress.id, typeId, incoming: 4 }, makeId).ok).toBe(true);
  });

  it("reinstating does nothing when the Stress or Trauma switch is off", () => {
    const { config, trauma, system, makeId } = harm();
    const out = apply(system, { [trauma.id]: { entries: [{ id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [12], takenOut: true }] } });
    config.mods.trauma = { enabled: false };
    expect(reinstateChanges(config, out).value).toEqual({});
    config.mods.trauma = { enabled: true };
    config.mods.stress = { enabled: false };
    expect(reinstateChanges(config, out).value).toEqual({});
  });

  it("more stress on a stressed-out PC changes nothing until the PC has trauma (p. 40)", () => {
    for ( const traumaOn of [false, true] ) {
      const { config, stress, typeId, makeId, system } = harm({ trauma: traumaOn });
      const out = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12], takenOut: true }] } });
      const result = takeStressChanges(config, out, { setId: stress.id, typeId, incoming: 4 }, makeId);
      expect(result.value).toEqual({ traits: {}, outcome: { unchanged: true, stressedOut: true } });
    }
  });

  it("more stress on a stressed-out PC with trauma follows the stress rule on that trauma (RQ-069 A)", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const out = traumaDie => apply(system, {
      [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12], takenOut: true }] },
      [trauma.id]: { entries: [{ id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [traumaDie], tags: ["keep"] }] }
    });
    const hit = (traumaDie, incoming) => takeStressChanges(config, out(traumaDie), { setId: stress.id, typeId, incoming }, makeId);
    // Equal or larger trauma steps up once; a smaller trauma becomes the incoming die.
    expect(hit(6, 4).value.outcome).toEqual({ stress: null, stressedOut: true, toTrauma: true, trauma: 8, outOfGame: false });
    expect(hit(6, 6).value.outcome.trauma).toBe(8);
    expect(hit(6, 10).value.outcome.trauma).toBe(10);
    const result = hit(8, 4);
    expect(result.value.traits[stress.id]).toBeUndefined();
    expect(result.value.traits[trauma.id].entries[0]).toMatchObject({ dice: [10], tags: ["keep"] });
    expect(result.value.traits[trauma.id].entries[0].takenOut).toBeUndefined();
    const gone = hit(12, 4);
    expect(gone.value.outcome).toMatchObject({ trauma: 12, outOfGame: true });
    expect(harmStatus(config, apply(out(12), gone.value.traits))).toEqual({ stressedOut: true, outOfGame: true });
  });

  it("stress of another type on a stressed-out PC goes to the trauma of that type (RQ-069 A)", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const injury = { ...stress.traits[0], id: makeId(), name: "Injury" };
    stress.traits.push(injury);
    const out = apply(system, {
      [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12], takenOut: true }] },
      [trauma.id]: { entries: [{ id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [6] }] }
    });
    expect(takeStressChanges(config, out, { setId: stress.id, typeId: injury.id, incoming: 8 }, makeId))
      .toEqual({ ok: false, code: "NO_MATCHING_TRAUMA" });
    const wound = { ...trauma.traits[0], id: makeId(), name: " injury " };
    trauma.traits.push(wound);
    const result = takeStressChanges(config, out, { setId: stress.id, typeId: injury.id, incoming: 8 }, makeId);
    expect(result.value.outcome).toMatchObject({ toTrauma: true, trauma: 8, outOfGame: false });
    const entries = result.value.traits[trauma.id].entries;
    expect(entries).toHaveLength(2);
    expect(entries[0].dice).toEqual([6]);
    expect(entries[1]).toMatchObject({ defId: wound.id, name: " injury ", dice: [8] });
  });

  it("refuses a stress past d12 when no trauma type has the same name, and stays off with the switch", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm({ traumaName: "Wounds" });
    trauma.traits[0].name = "Wounds";
    const start = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12] }] } });
    expect(takeStressChanges(config, start, { setId: stress.id, typeId, incoming: 8 }, makeId))
      .toEqual({ ok: false, code: "NO_MATCHING_TRAUMA" });
    expect(takeStressChanges(config, start, { setId: stress.id, typeId: "unknown000000000", incoming: 8 }, makeId))
      .toEqual({ ok: false, code: "NOT_A_STRESS_TYPE" });
    config.mods.stress.enabled = false;
    expect(takeStressChanges(config, start, { setId: stress.id, typeId, incoming: 8 }, makeId))
      .toEqual({ ok: false, code: "STRESS_OFF" });
  });

  it("preserves retired stress types at a scene change and ignores a disabled Stress mod", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const marked = { id: makeId(), defId: typeId, dice: [12], takenOut: true };
    const retired = { ...marked, id: makeId(), defId: makeId() };
    const out = apply(system, { [stress.id]: { entries: [marked, retired] } });
    const back = endStressedOutChanges(config, out).value;
    expect(back[stress.id].entries[1]).toEqual(retired);
    expect(endStressedOutChanges(config, apply(out, back)).value).toEqual({});
    config.mods.stress.enabled = false;
    expect(endStressedOutChanges(config, out).value).toEqual({});
  });

  it("a restful scene or a new scene ends stressed out; rest steps the d12 down and keeps trauma", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const traumaEntry = { id: makeId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [6] };
    const out = apply(system, {
      [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12], takenOut: true }] },
      [trauma.id]: { entries: [traumaEntry] }
    });
    const rested = restStressChanges(config, out).value;
    expect(rested[stress.id].entries[0].dice).toEqual([10]);
    expect(rested[stress.id].entries[0]).not.toHaveProperty("takenOut");
    expect(rested[trauma.id]).toBeUndefined();
    const back = endStressedOutChanges(config, out).value;
    expect(back[stress.id].entries[0]).toEqual({ id: out.traits[stress.id].entries[0].id, defId: typeId, name: "Fatigue", dice: [12] });
    expect(harmStatus(config, apply(out, back))).toEqual({ stressedOut: false, outOfGame: false });
    expect(endStressedOutChanges(config, apply(out, back)).value).toEqual({});
  });

  it("Pushing Stress: the pushed type steps up once after the roll, once more per activated hitch (p. 40; RQ-071 A)", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const pc = die => apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [die], tags: ["keep"] }] } });
    const push = (die, hitches) => pushStressChanges(config, pc(die), { setId: stress.id, typeId, hitches }, makeId);
    expect(push(10).value).toEqual({
      traits: { [stress.id]: { entries: [{ id: expect.any(String), defId: typeId, name: "Fatigue", dice: [12], tags: ["keep"] }] } },
      outcome: { stress: 12, stressedOut: false, trauma: null, outOfGame: false }
    });
    expect(push(6, 2).value.outcome.stress).toBe(12);
    expect(push(6, 1).value.outcome.stress).toBe(10);
    expect(pushStressChanges(config, pc(6), { setId: stress.id, typeId, hitches: -1 }, makeId))
      .toEqual({ ok: false, code: "INVALID_PUSH_HITCHES" });
  });

  it("Pushing Stress past d12 stresses the PC out with trauma, like any stress (pp. 40–41)", () => {
    const { config, stress, trauma, typeId, makeId, system } = harm();
    const pc = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [10] }] } });
    const result = pushStressChanges(config, pc, { setId: stress.id, typeId, hitches: 3 }, makeId);
    expect(result.value.outcome).toEqual({ stress: 12, stressedOut: true, trauma: 6, outOfGame: false });
    expect(result.value.traits[stress.id].entries[0]).toMatchObject({ dice: [12], takenOut: true });
    expect(result.value.traits[trauma.id].entries[0]).toMatchObject({ defId: trauma.traits[0].id, dice: [6] });
    const noTrauma = harm({ trauma: false });
    const lone = apply(noTrauma.system, { [noTrauma.stress.id]: { entries: [{ id: makeId(), defId: noTrauma.typeId, dice: [12] }] } });
    const out = pushStressChanges(noTrauma.config, lone, { setId: noTrauma.stress.id, typeId: noTrauma.typeId }, makeId);
    expect(out.value.outcome).toEqual({ stress: 12, stressedOut: true, trauma: null, outOfGame: false });
    expect(Object.keys(out.value.traits)).toEqual([noTrauma.stress.id]);
  });

  it("only a PC in the scene with a die in that stress type can push it", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const check = entries => pushableStress(config, apply(system, { [stress.id]: { entries } }), { setId: stress.id, typeId });
    expect(check([])).toEqual({ ok: false, code: "NO_STRESS_TO_PUSH" });
    expect(check([{ id: makeId(), defId: typeId, dice: [] }])).toEqual({ ok: false, code: "NO_STRESS_TO_PUSH" });
    expect(check([{ id: makeId(), defId: typeId, dice: [12], takenOut: true }])).toEqual({ ok: false, code: "STRESSED_OUT" });
    expect(check([{ id: makeId(), defId: typeId, dice: [8, 8] }])).toEqual({ ok: false, code: "INVALID_STRESS_RATING" });
    expect(check([{ id: makeId(), defId: typeId, dice: [8] }]).value.die).toBe(8);
    expect(pushableStress(config, system, { setId: stress.id, typeId: "unknown000000000" }))
      .toEqual({ ok: false, code: "NOT_A_STRESS_TYPE" });
    config.mods.stress.enabled = false;
    expect(check([{ id: makeId(), defId: typeId, dice: [8] }])).toEqual({ ok: false, code: "STRESS_OFF" });
  });

  it("Pushing Stress puts the type's die in the pool with the PC and type on its source (p. 40)", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const pc = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, dice: [8] }] } });
    expect(pushedStressPoolDie(config, pc, { setId: stress.id, typeId }, "Actor.Ana0000000000000"))
      .toEqual({ ok: false, code: "PUSHING_STRESS_OFF" });
    config.mods.pushingStress = { enabled: true };
    expect(pushedStressPoolDie(config, pc, { setId: stress.id, typeId }, "Actor.Ana0000000000000").value).toEqual({
      size: 8, source: { kind: "pushedStress", actorId: "Actor.Ana0000000000000", traitId: typeId, label: "Fatigue" }
    });
    expect(pushedStressPoolDie(config, system, { setId: stress.id, typeId }, "Actor.Ana0000000000000"))
      .toEqual({ ok: false, code: "NO_STRESS_TO_PUSH" });
    expect(stressSetOfType(config, pc, typeId)).toBe(stress.id);
    expect(stressSetOfType(config, pc, "unknown000000000")).toBeNull();
  });

  it("lists a PC's stress types with their dice for the GM's choice, and none with Stress off", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const pc = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, dice: [6] }] } });
    expect(stressTypes(config, pc)).toEqual([{ setId: stress.id, typeId, name: "Fatigue", die: 6 }]);
    expect(stressTypes(config, system)).toEqual([{ setId: stress.id, typeId, name: "Fatigue", die: null }]);
    config.mods.stress.enabled = false;
    expect(stressTypes(config, pc)).toEqual([]);
  });
});

describe("stressStayIn (Stress, MOD, p. 39; RQ-070)", () => {
  const stayIn = { side: "b", complications: [{ effectId: "e1", size: 8 }], routes: [{ route: "pay", changes: [{ delta: -1 }] }] };

  it("replaces paying a PP with taking stress for a PC who has a stress type", () => {
    const { config, system } = harm();
    expect(stressStayIn(config, system, stayIn)).toEqual({
      side: "b", complications: [{ effectId: "e1", size: 8 }], routes: [{ route: "stress", changes: [] }], stress: true
    });
  });

  it("keeps the PP routes while Stress is off, for a character without a stress type, and for a side with none", () => {
    const { config, system } = harm();
    expect(stressStayIn(config, null, stayIn)).toEqual({ ...stayIn, stress: false });
    expect(stressStayIn(defaultGameConfig(), { traits: {} }, stayIn)).toEqual({ ...stayIn, stress: false });
    config.mods.stress.enabled = false;
    expect(stressStayIn(config, system, stayIn)).toEqual({ ...stayIn, stress: false });
  });
});

describe("stressPoolChoices (Stress, MOD, p. 39; RQ-059 A)", () => {
  it("offers other PCs' stress of d6 or more and the roller's own d4 only", () => {
    const { config, stress, typeId, makeId, system } = harm();
    const at = die => apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, dice: [die] }] } });
    const holders = [
      { actorKey: "A", name: "Ada", system: at(8) }, { actorKey: "B", name: "Bo", system: at(4) },
      { actorKey: "R", name: "Rex", system: at(4) }, { actorKey: "S", name: "Sol", system }
    ];
    expect(stressPoolChoices(config, holders, "R")).toEqual([
      { group: "own", traitId: `R#${typeId}`, name: "Rex: Fatigue", kind: "stress", size: 4,
        source: { kind: "stress", actorId: "R", traitId: typeId, label: "Rex: Fatigue" }, warnings: [], d4Gain: true, trauma: false },
      { group: "stress", traitId: `A#${typeId}`, name: "Ada: Fatigue", kind: "stress", size: 8,
        source: { kind: "stress", actorId: "A", traitId: typeId, label: "Ada: Fatigue" }, warnings: [], d4Gain: false, trauma: false }
    ]);
    expect(stressPoolChoices(config, [{ actorKey: "A", name: "Ada", system: at(8) }], "A")).toEqual([]);
    config.mods.stress.enabled = false;
    expect(stressPoolChoices(config, holders, null)).toEqual([]);
  });
});

describe("Recovery tests on stress and trauma (MOD, Handbook pp. 40–41; RQ-061 A, RQ-062 A)", () => {
  const with2 = (h, stressDie, traumaDie, extra = {}) => apply(h.system, {
    [h.stress.id]: { entries: [{ id: "s000000000000001", defId: h.typeId, name: "Fatigue", dice: stressDie ? [stressDie] : [], ...extra }] },
    [h.trauma.id]: { entries: [{ id: "t000000000000001", defId: h.trauma.traits[0].id, name: "Fatigue", dice: traumaDie ? [traumaDie] : [], tags: ["keep"] }] }
  });

  it("stress beaten with a larger effect die is gone, otherwise it steps down once", () => {
    expect(trackAfterRecovery("stress", 8, { beaten: true, effect: 10 }).value).toEqual({ die: null, pastD12: false, gmOption: false });
    expect(trackAfterRecovery("stress", 8, { beaten: true, effect: 8 }).value).toEqual({ die: 6, pastD12: false, gmOption: false });
    expect(trackAfterRecovery("stress", 4, { beaten: true, effect: 4 }).value.die).toBeNull();
    expect(trackAfterRecovery("stress", 8, { beaten: true, effect: 6, hitches: 1 }).value).toEqual({ die: 6, pastD12: false, gmOption: true });
    expect(trackAfterRecovery("stress", 8, { beaten: true })).toEqual({ ok: false, code: "INVALID_EFFECT_DIE" });
  });

  it("trauma beaten only steps down once, whatever the effect die (RQ-062 A)", () => {
    expect(trackAfterRecovery("trauma", 8, { beaten: true, effect: 12 }).value).toEqual({ die: 6, pastD12: false, gmOption: false });
    expect(trackAfterRecovery("trauma", 6, { beaten: true }).value.die).toBe(4);
    expect(trackAfterRecovery("trauma", 4, { beaten: true }).value.die).toBeNull();
    expect(trackAfterRecovery("trauma", 6, { beaten: true, hitches: 2 }).value).toEqual({ die: 4, pastD12: false, gmOption: true });
  });

  it("ST-08 and ST-09: a failed test changes nothing, each hitch steps the die up, past d12 is reported", () => {
    expect(trackAfterRecovery("trauma", 8, { beaten: false }).value).toEqual({ die: 8, pastD12: false, gmOption: false });
    expect(trackAfterRecovery("trauma", 6, { beaten: false, hitches: 3 }).value).toEqual({ die: 12, pastD12: false, gmOption: false });
    expect(trackAfterRecovery("trauma", 12, { beaten: false, hitches: 1 }).value).toEqual({ die: 12, pastD12: true, gmOption: false });
    expect(trackAfterRecovery("stress", 6, { beaten: false, hitches: -1 })).toEqual({ ok: false, code: "INVALID_RECOVERY_HITCHES" });
    expect(trackAfterRecovery("trauma", 5, { beaten: false })).toEqual({ ok: false, code: "INVALID_STRESS_RATING" });
    expect(trackAfterRecovery("other", 6, { beaten: false })).toEqual({ ok: false, code: "INVALID_INPUT" });
  });

  it("writes a trauma recovery to the PC, keeping the entry and its other fields", () => {
    const h = harm();
    const system = with2(h, null, 6);
    const down = recoverTrackChanges(h.config, system, { track: "trauma", setId: h.trauma.id, typeId: h.trauma.traits[0].id, beaten: true }, h.makeId);
    expect(down.value.outcome).toEqual({ track: "trauma", die: 4, stressedOut: false, trauma: 4, outOfGame: false, gmOption: false });
    expect(down.value.traits[h.trauma.id].entries[0]).toEqual({ id: "t000000000000001", defId: h.trauma.traits[0].id, name: "Fatigue", dice: [4], tags: ["keep"] });
    const gone = recoverTrackChanges(h.config, apply(system, down.value.traits),
      { track: "trauma", setId: h.trauma.id, typeId: h.trauma.traits[0].id, beaten: true }, h.makeId);
    expect(gone.value.traits[h.trauma.id].entries[0].dice).toEqual([]);
    expect(system.traits[h.trauma.id].entries[0].dice).toEqual([6]);
  });

  it("trauma failed past d12 takes the PC out of the game", () => {
    const h = harm();
    const result = recoverTrackChanges(h.config, with2(h, null, 12),
      { track: "trauma", setId: h.trauma.id, typeId: h.trauma.traits[0].id, beaten: false, hitches: 1 }, h.makeId);
    expect(result.value.outcome.outOfGame).toBe(true);
    expect(harmStatus(h.config, apply(with2(h, null, 12), result.value.traits)).outOfGame).toBe(true);
  });

  it("stress failed past d12 stresses the PC out with trauma, as any stress does", () => {
    const h = harm();
    const result = recoverTrackChanges(h.config, with2(h, 12, null),
      { track: "stress", setId: h.stress.id, typeId: h.typeId, beaten: false, effect: 6, hitches: 2 }, h.makeId);
    expect(result.value.outcome).toEqual({ track: "stress", die: 12, stressedOut: true, trauma: 6, outOfGame: false, gmOption: false });
    expect(result.value.traits[h.stress.id].entries[0]).toMatchObject({ dice: [12], takenOut: true });
  });

  it("refuses a PC out of the scene or the game, a type with no die, and switched-off mods", () => {
    const h = harm();
    const stressTest = { track: "stress", setId: h.stress.id, typeId: h.typeId, beaten: true, effect: 6 };
    expect(recoverTrackChanges(h.config, with2(h, 12, 6, { takenOut: true }), stressTest, h.makeId))
      .toEqual({ ok: false, code: "STRESSED_OUT_RECOVERY" });
    expect(recoverTrackChanges(h.config, with2(h, 8, null), { ...stressTest, track: "trauma", setId: h.trauma.id, typeId: h.trauma.traits[0].id }, h.makeId))
      .toEqual({ ok: false, code: "NO_HARM_TO_RECOVER" });
    expect(recoverTrackChanges(h.config, h.system, stressTest, h.makeId)).toEqual({ ok: false, code: "NO_HARM_TO_RECOVER" });
    expect(recoverTrackChanges(h.config, with2(h, 8, null), { ...stressTest, setId: h.trauma.id }, h.makeId))
      .toEqual({ ok: false, code: "NOT_A_TRACK_TYPE" });
    h.config.mods.trauma.enabled = false;
    expect(recoverTrackChanges(h.config, with2(h, 8, 6), { ...stressTest, track: "trauma", setId: h.trauma.id }, h.makeId))
      .toEqual({ ok: false, code: "TRAUMA_OFF" });
    h.config.mods.stress.enabled = false;
    expect(recoverTrackChanges(h.config, with2(h, 8, 6), stressTest, h.makeId)).toEqual({ ok: false, code: "STRESS_OFF" });
  });

  it("offers the roller's own d4 trauma for their own pool, like d4 stress, and no one else's (RQ-061 A)", () => {
    const h = harm();
    const holders = [{ actorKey: "R", name: "Rex", system: with2(h, null, 4) }, { actorKey: "A", name: "Ada", system: with2(h, null, 4) }];
    const traumaId = h.trauma.traits[0].id;
    expect(traumaTypes(h.config, holders[0].system)).toEqual([{ setId: h.trauma.id, setName: h.trauma.name, typeId: traumaId, name: "Fatigue", die: 4 }]);
    expect(stressPoolChoices(h.config, holders, "R")).toEqual([
      { group: "own", traitId: `R#${traumaId}`, name: `Rex: ${h.trauma.name}: Fatigue`, kind: "stress", size: 4,
        source: { kind: "stress", actorId: "R", traitId: traumaId, label: `Rex: ${h.trauma.name}: Fatigue` }, warnings: [], d4Gain: true, trauma: true }
    ]);
    expect(stressPoolChoices(h.config, [{ actorKey: "R", name: "Rex", system: with2(h, null, 8) }], "R")).toEqual([]);
    h.config.mods.trauma.enabled = false;
    expect(stressPoolChoices(h.config, holders, "R")).toEqual([]);
  });
});

/** A GMC with the harm fixture's stress set as a block, and optionally an extra, mob or boss block. */
function gmc({ block = null, dice = [], trauma = false } = {}) {
  const h = harm({ trauma });
  const blocks = [h.stress.id, ...(trauma ? [h.trauma.id] : []), ...(block ? [block] : [])];
  const system = {
    blocks, traits: {}, sfx: [], mobTraitId: null, bossTraitId: null, extraTraitId: null,
    freeTraits: [{ id: "threatTrait00001", name: "Threat", dice }, { id: "otherTrait000001", name: "Keen", dice: [8] }]
  };
  if ( block && (block !== DEFAULT_MOB_SET) ) system[`${block}TraitId`] = "threatTrait00001";
  return { ...h, system };
}

/** The GMC after a stress update, as the actor update would store it. */
function applyGmc(system, { traits, freeTraits }) {
  return { ...apply(system, traits), ...(freeTraits ? { freeTraits } : {}) };
}

describe("GMCs take stress (Stress, MOD, p. 39; RQ-075 A)", () => {
  it("finds a GMC's stress types in its blocks, and hides Stress and Trauma blocks while their mod is off", () => {
    const { config, stress, trauma, system } = gmc({ trauma: true });
    expect(stressTypes(config, system)).toEqual([{ setId: stress.id, typeId: stress.traits[0].id, name: "Fatigue", die: null }]);
    expect(traumaTypes(config, system).map(t => t.setId)).toEqual([trauma.id]);
    expect(actorLayout("gmc", system, config).traitSetIds).toEqual([stress.id, trauma.id]);
    config.mods.trauma.enabled = false;
    expect(actorLayout("gmc", system, config).traitSetIds).toEqual([stress.id]);
    config.mods.stress.enabled = false;
    expect(actorLayout("gmc", system, config).traitSetIds).toEqual([]);
    expect(stressTypes(config, system)).toEqual([]);
  });

  it("gives an ordinary GMC stress, stresses it out past d12 and steps it down when it rests", () => {
    const { config, stress, typeId, makeId, system } = gmc();
    const hit = takeStressChanges(config, system, { setId: stress.id, typeId, incoming: 8 }, makeId);
    expect(hit.value.outcome).toEqual({ stress: 8, stressedOut: false, trauma: null, outOfGame: false });
    expect(hit.value.freeTraits).toBeUndefined();
    let now = applyGmc(system, hit.value);
    for ( const incoming of [8, 8, 8] ) now = applyGmc(now, takeStressChanges(config, now, { setId: stress.id, typeId, incoming }, makeId).value);
    expect(harmStatus(config, now)).toEqual({ stressedOut: true, outOfGame: false });
    const rested = apply(now, restStressChanges(config, now).value);
    expect(rested.traits[stress.id].entries[0].dice).toEqual([10]);
    expect(harmStatus(config, rested).stressedOut).toBe(false);
  });

  it("gives a GMC with trauma blocks trauma when stress steps past d12 (pp. 40–41)", () => {
    const { config, stress, trauma, typeId, makeId, system } = gmc({ trauma: true });
    const at12 = apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, name: "Fatigue", dice: [12] }] } });
    const hit = takeStressChanges(config, at12, { setId: stress.id, typeId, incoming: 6 }, makeId);
    expect(hit.value.outcome).toMatchObject({ stressedOut: true, trauma: 6 });
    expect(hit.value.traits[trauma.id].entries[0].dice).toEqual([6]);
  });

  it("records a recovery test on a GMC's stress", () => {
    const { config, stress, typeId, makeId, system } = gmc();
    const at8 = apply(system, { [stress.id]: { entries: [{ id: "s000000000000009", defId: typeId, name: "Fatigue", dice: [8] }] } });
    const change = recoverTrackChanges(config, at8, { track: "stress", setId: stress.id, typeId, beaten: true, effect: 6 }, makeId);
    expect(change.value.traits[stress.id].entries[0].dice).toEqual([6]);
  });

  it("takes stress in place of the bank's PP when the GMC has a stress type (RQ-070, RQ-075)", () => {
    const { config, system } = gmc();
    const stayIn = { side: "b", complications: [{ effectId: "e1", size: 8 }], routes: [{ route: "bank", changes: [{ delta: -1 }] }] };
    expect(stressStayIn(config, system, stayIn)).toEqual({ ...stayIn, routes: [{ route: "stress", changes: [] }], stress: true });
    expect(stressStayIn(config, { ...system, blocks: [] }, stayIn)).toEqual({ ...stayIn, stress: false });
  });

  it("offers a GMC's stress to the opposing pool and its own d4 to its own (RQ-059 as amended by RQ-075)", () => {
    const { config, stress, typeId, makeId, system } = gmc();
    const at = die => apply(system, { [stress.id]: { entries: [{ id: makeId(), defId: typeId, dice: [die] }] } });
    const holders = [{ actorKey: "G", name: "Ogre", system: at(8) }, { actorKey: "H", name: "Imp", system: at(4) }];
    expect(stressPoolChoices(config, holders, "H").map(c => [c.group, c.traitId, c.size])).toEqual([
      ["own", `H#${typeId}`, 4], ["stress", `G#${typeId}`, 8]
    ]);
  });
});

describe("Extras, mobs and bosses lose dice to stress (pp. 116–118; RQ-075 A)", () => {
  const hitOn = (h, current, incoming) => {
    const system = current ? apply(h.system, { [h.stress.id]: { entries: [{ id: "s000000000000002", defId: h.typeId, name: "Fatigue", dice: [current] }] } }) : h.system;
    return { system, hit: takeStressChanges(h.config, system, { setId: h.stress.id, typeId: h.typeId, incoming }, h.makeId) };
  };

  it("finds the die to measure against: boss, then mob, then extra", () => {
    expect(gmcThreat({ traits: {} })).toBeNull();
    expect(gmcThreat(gmc().system)).toBeNull();
    expect(gmcThreat(gmc({ block: "boss", dice: [10, 10] }).system)).toMatchObject({ kind: "boss", setId: null });
    const both = gmc({ block: "mob", dice: [6, 6] }).system;
    both.blocks.push("extra");
    both.extraTraitId = "otherTrait000001";
    expect(gmcThreat(both)).toMatchObject({ kind: "mob" });
  });

  it("keeps stress that is no larger than a mob's die", () => {
    const h = gmc({ block: "mob", dice: [6, 6, 6] });
    const { hit } = hitOn(h, null, 6);
    expect(hit.value.outcome).toEqual({ stress: 6, stressedOut: false, trauma: null, outOfGame: false });
    expect(hit.value.freeTraits).toBeUndefined();
  });

  it("knocks a die off a mob when stress steps up past its die, and removes the stress", () => {
    const h = gmc({ block: "mob", dice: [6, 6, 6] });
    const { system, hit } = hitOn(h, 6, 4);
    expect(hit.value.outcome).toEqual({
      stress: null, stressedOut: false, trauma: null, outOfGame: false, threat: "mob", lostDie: 6, defeated: false
    });
    expect(hit.value.traits[h.stress.id].entries[0]).toMatchObject({ dice: [] });
    expect(hit.value.freeTraits).toEqual([{ id: "threatTrait00001", name: "Threat", dice: [6, 6] }, system.freeTraits[1]]);
    expect(system.freeTraits[0].dice).toEqual([6, 6, 6]);
  });

  it("knocks a die off when new stress is larger than the die, and takes the mob out with its last die", () => {
    const h = gmc({ block: "mob", dice: [8] });
    const { hit } = hitOn(h, null, 10);
    expect(hit.value.outcome).toMatchObject({ lostDie: 8, defeated: true, stressedOut: false });
    expect(hit.value.traits[h.stress.id].entries).toEqual([]);
    const after = applyGmc(h.system, hit.value);
    expect(takeStressChanges(h.config, after, { setId: h.stress.id, typeId: h.typeId, incoming: 6 }, h.makeId))
      .toEqual({ ok: false, code: "THREAT_DEFEATED" });
  });

  it("knocks a die off a boss whose d12 stress steps past d12 instead of stressing it out (p. 118)", () => {
    const h = gmc({ block: "boss", dice: [12, 12, 12], trauma: true });
    const { hit } = hitOn(h, 12, 6);
    expect(hit.value.outcome).toMatchObject({ threat: "boss", lostDie: 12, defeated: false, stressedOut: false, trauma: null });
    expect(hit.value.traits[h.trauma.id]).toBeUndefined();
  });

  it("uses the one rated entry of the Mob trait set when that set is a block", () => {
    const h = gmc({ block: DEFAULT_MOB_SET });
    h.system.traits[DEFAULT_MOB_SET] = { entries: [{ id: "mobEntry00000001", defId: null, name: "Goons", dice: [6, 6] }] };
    const { hit } = hitOn(h, null, 8);
    expect(hit.value.traits[DEFAULT_MOB_SET].entries[0].dice).toEqual([6]);
    expect(hit.value.freeTraits).toBeUndefined();
    h.system.traits[DEFAULT_MOB_SET].entries.push({ id: "mobEntry00000002", defId: null, name: "More", dice: [6] });
    expect(hitOn(h, null, 8).hit).toEqual({ ok: false, code: "AMBIGUOUS_MOB_TRAIT" });
  });

  it("leaves mixed dice to the GM when the stress falls between them", () => {
    const h = gmc({ block: "boss", dice: [10, 6] });
    expect(hitOn(h, null, 8).hit).toEqual({ ok: false, code: "MIXED_THREAT_RATING" });
    expect(hitOn(h, null, 12).hit).toEqual({ ok: false, code: "MIXED_THREAT_RATING" });
    expect(hitOn(h, null, 6).hit.value.outcome.stress).toBe(6);
  });

  it("takes an extra out when stress is larger than its die (p. 116)", () => {
    const h = gmc({ block: "extra", dice: [8] });
    expect(hitOn(h, null, 8).hit.value.outcome).toEqual({ stress: 8, stressedOut: false, trauma: null, outOfGame: false });
    const { hit } = hitOn(h, 8, 6);
    expect(hit.value.outcome).toEqual({ stress: 10, stressedOut: true, takenOut: true, trauma: null, outOfGame: false });
    expect(hit.value.traits[h.stress.id].entries[0]).toMatchObject({ dice: [10], takenOut: true });
    expect(harmStatus(h.config, apply(h.system, hit.value.traits)).stressedOut).toBe(true);
    expect(hit.value.freeTraits).toBeUndefined();
  });

  it("follows the usual stress-out for an extra whose stress steps past d12, and refuses an extra with no die", () => {
    const h = gmc({ block: "extra", dice: [12] });
    expect(hitOn(h, 12, 4).hit.value.outcome).toEqual({ stress: 12, stressedOut: true, trauma: null, outOfGame: false });
    const bare = gmc({ block: "extra", dice: [] });
    expect(hitOn(bare, null, 4).hit).toEqual({ ok: false, code: "NO_THREAT_DIE" });
  });
});

describe("opposingGmcKeys (RQ-076 A)", () => {
  const sides = (opposing) => [
    { key: "initiator", actorKey: "Actor.ana", gmc: false },
    { key: "opposition", ...opposing }
  ];

  it("is the GMC on the other side of the card", () => {
    expect(opposingGmcKeys({ side: "initiator", sides: sides({ actorKey: "Actor.drake", gmc: true }) }, ["Actor.kobold"]))
      .toEqual(["Actor.drake"]);
  });

  it("is no GMC when a PC is on the other side", () => {
    expect(opposingGmcKeys({ side: "initiator", sides: sides({ actorKey: "Actor.bren", gmc: false }) }, ["Actor.kobold"]))
      .toEqual([]);
  });

  it("falls back to the scene's GMCs when the other side has no character or there is no card", () => {
    expect(opposingGmcKeys({ side: "roller", sides: [
      { key: "roller", actorKey: "Actor.ana", gmc: false }, { key: "setter", actorKey: null, gmc: false }
    ] }, ["Actor.kobold", "Actor.ratkin", "Actor.kobold"])).toEqual(["Actor.kobold", "Actor.ratkin"]);
    expect(opposingGmcKeys(null, ["Actor.kobold"])).toEqual(["Actor.kobold"]);
    expect(opposingGmcKeys(null, null)).toEqual([]);
  });

  it("reads the rolling side's opposition, whichever side rolls", () => {
    const card = { side: "opposition", sides: [
      { key: "initiator", actorKey: "Scene.s.Token.t.Actor.drake", gmc: true }, { key: "opposition", actorKey: "Actor.ana", gmc: false }
    ] };
    expect(opposingGmcKeys(card, [])).toEqual(["Scene.s.Token.t.Actor.drake"]);
  });
});

describe("A GMC's own stress types in a fixed Stress set (#103; Stress, MOD, p. 39; p. 115; RQ-075 A)", () => {
  const ownId = "chained000000001";
  const own = (dice = []) => ({ id: ownId, defId: null, name: "Chained down", dice });
  const withOwn = (h, dice) => apply(h.system, { [h.stress.id]: { entries: [own(dice)] } });

  it("lists a GMC's own entry after the set's types, and ignores one on a PC or one without a name", () => {
    const h = gmc();
    expect(holdsOwnTrackTypes(h.system, h.stress)).toBe(true);
    expect(stressTypes(h.config, withOwn(h, [6]))).toEqual([
      { setId: h.stress.id, typeId: h.typeId, name: "Fatigue", die: null },
      { setId: h.stress.id, typeId: ownId, name: "Chained down", die: 6 }
    ]);
    const pc = { traits: { [h.stress.id]: { entries: [own([6])] } } };
    expect(holdsOwnTrackTypes(pc, h.stress)).toBe(false);
    expect(stressTypes(h.config, pc).map(t => t.typeId)).toEqual([h.typeId]);
    const nameless = apply(h.system, { [h.stress.id]: { entries: [{ ...own([6]), name: " " }] } });
    expect(stressTypes(h.config, nameless).map(t => t.typeId)).toEqual([h.typeId]);
    expect(isOwnTrackEntry(h.system, h.stress, { ...own(), defId: h.typeId })).toBe(false);
  });

  it("takes, rests and recovers stress on an own type like any other", () => {
    const h = gmc();
    const hit = takeStressChanges(h.config, withOwn(h, []), { setId: h.stress.id, typeId: ownId, incoming: 8 }, h.makeId);
    expect(hit.value.outcome).toMatchObject({ stress: 8, stressedOut: false });
    const now = applyGmc(withOwn(h, []), hit.value);
    expect(now.traits[h.stress.id].entries).toEqual([own([8])]);
    expect(restStressChanges(h.config, now).value[h.stress.id].entries).toEqual([own([6])]);
    const recovered = recoverTrackChanges(h.config, now,
      { track: "stress", setId: h.stress.id, typeId: ownId, beaten: true, effect: 10 }, h.makeId);
    expect(recovered.value.traits[h.stress.id].entries).toEqual([own([])]);
    expect(stressSetOfType(h.config, now, ownId)).toBe(h.stress.id);
  });

  it("stresses the GMC out past d12 with trauma of the own type's name (p. 41)", () => {
    const h = gmc({ trauma: true });
    const hit = takeStressChanges(h.config, withOwn(h, [12]), { setId: h.stress.id, typeId: ownId, incoming: 6 }, h.makeId);
    expect(hit.value.outcome).toMatchObject({ stressedOut: true, trauma: 6 });
    const traumaEntry = hit.value.traits[h.trauma.id].entries.at(-1);
    expect(traumaEntry).toMatchObject({ defId: null, name: "Chained down", dice: [6] });
    const now = applyGmc(withOwn(h, [12]), hit.value);
    expect(harmStatus(h.config, now).stressedOut).toBe(true);
    expect(traumaTypes(h.config, now).map(t => t.name)).toEqual(["Fatigue", "Chained down"]);
    const again = takeStressChanges(h.config, now, { setId: h.stress.id, typeId: ownId, incoming: 8 }, h.makeId);
    expect(again.value.outcome).toMatchObject({ toTrauma: true, trauma: 8 });
    expect(again.value.traits[h.trauma.id].entries.at(-1)).toMatchObject({ id: traumaEntry.id, dice: [8] });
  });

  it("offers an own type in the pool builder", () => {
    const h = gmc();
    const choices = stressPoolChoices(h.config, [{ actorKey: "G", name: "Dragonling", system: withOwn(h, [8]) }], null);
    expect(choices.map(c => [c.traitId, c.name, c.size])).toEqual([[`G#${ownId}`, "Dragonling: Chained down", 8]]);
  });
});
