import { describe, expect, it } from "vitest";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { defaultGameConfig, validateGameConfig } from "../../module/rules/game-config.mjs";
import {
  endStressedOutChanges, harmStatus, pushStressChanges, pushableStress, pushedStressPoolDie, recoverTrackChanges, reinstateChanges, restStressChanges, stressPoolChoices, stressSetOfType, stressStayIn, stressTypes, stressAfterHit, takeStressChanges, trackAfterRecovery, traumaAfterStressOut, traumaTypes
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
    const { config, stress, typeId, makeId, system } = harm({ traumaName: "Wounds" });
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

  it("keeps the PP routes while Stress is off, for a PC without a stress type, and for a GMC", () => {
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
        source: { kind: "stress", actorId: "R", traitId: typeId, label: "Rex: Fatigue" }, warnings: [], d4Gain: true },
      { group: "stress", traitId: `A#${typeId}`, name: "Ada: Fatigue", kind: "stress", size: 8,
        source: { kind: "stress", actorId: "A", traitId: typeId, label: "Ada: Fatigue" }, warnings: [], d4Gain: false }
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
        source: { kind: "stress", actorId: "R", traitId: traumaId, label: `Rex: ${h.trauma.name}: Fatigue` }, warnings: [], d4Gain: true }
    ]);
    expect(stressPoolChoices(h.config, [{ actorKey: "R", name: "Rex", system: with2(h, null, 8) }], "R")).toEqual([]);
    h.config.mods.trauma.enabled = false;
    expect(stressPoolChoices(h.config, holders, "R")).toEqual([]);
  });
});
