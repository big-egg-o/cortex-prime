import { describe, expect, it } from "vitest";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { DEFAULT_MOB_SET } from "../../module/rules/actor-layout.mjs";
import { defaultGameConfig } from "../../module/rules/game-config.mjs";
import { takeStressChanges } from "../../module/rules/stress.mjs";
import { complicationTakenOutKeys, defeatedChange, isTakenOut } from "../../module/rules/taken-out.mjs";

function setup() {
  let index = 0;
  const makeId = () => String(++index).padStart(16, "0");
  let config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", makeId);
  config = addHarmTrack(config, "trauma", "Fatigue", makeId);
  const stress = config.traitSets.find(set => set.features.stress);
  const trauma = config.traitSets.find(set => set.features.trauma);
  return { config, stress, trauma, makeId };
}

function pc({ stressDie = null, traumaDie = null, stressOut = false, traumaOut = false } = {}) {
  const { config, stress, trauma, makeId } = setup();
  const entry = (set, die, out) => ({ id: makeId(), defId: set.traits[0].id, dice: die ? [die] : [], ...(out ? { takenOut: true } : {}) });
  const system = { traits: {
    [stress.id]: { entries: [entry(stress, stressDie, stressOut)] },
    [trauma.id]: { entries: [entry(trauma, traumaDie, traumaOut)] }
  } };
  return { config, stress, trauma, system, makeId };
}

/** A GMC with a threat block whose free trait has the given dice. */
function threat(block, dice) {
  const { config, stress } = setup();
  return {
    config, stress,
    system: {
      blocks: [stress.id, block], traits: {}, sfx: [], mobTraitId: null, bossTraitId: null, extraTraitId: null,
      [`${block}TraitId`]: "threatTrait00001",
      freeTraits: [{ id: "threatTrait00001", name: "Threat", dice }]
    }
  };
}

describe("Taken out for the combat tracker (#102)", () => {
  it("is out when stressed out or out of the game (Stress and Trauma, MOD, pp. 40–41)", () => {
    expect(isTakenOut(pc({ stressDie: 10 }).config, pc({ stressDie: 10 }).system)).toBe(false);
    const out = pc({ stressDie: 12, stressOut: true });
    expect(isTakenOut(out.config, out.system)).toBe(true);
    const dead = pc({ traumaDie: 12, traumaOut: true });
    expect(isTakenOut(dead.config, dead.system)).toBe(true);
  });

  it("follows a real stress-out and its end", () => {
    const { config, stress, system, makeId } = pc({ stressDie: 12 });
    const hit = takeStressChanges(config, system, { setId: stress.id, typeId: stress.traits[0].id, incoming: 4 }, makeId);
    const after = { ...system, traits: { ...system.traits, ...hit.value.traits } };
    expect(defeatedChange(isTakenOut(config, system), isTakenOut(config, after))).toBe(true);
    expect(defeatedChange(isTakenOut(config, after), isTakenOut(config, system))).toBe(false);
  });

  it("ignores the stress marks while the Stress mod is off", () => {
    const { config, system } = pc({ stressDie: 12, stressOut: true });
    config.mods.stress.enabled = false;
    expect(isTakenOut(config, system)).toBe(false);
  });

  it("is out with a complication past d12 (p. 37)", () => {
    const { config, system } = pc();
    expect(isTakenOut(config, system, { complicationPastD12: true })).toBe(true);
    expect(isTakenOut(config, null, { complicationPastD12: true })).toBe(true);
    expect(isTakenOut(config, null)).toBe(false);
  });

  it("is out when a mob or boss has lost its last die (pp. 117–118), but an extra only through stress", () => {
    for ( const block of ["mob", "boss"] ) {
      const rated = threat(block, [6, 6]);
      expect(isTakenOut(rated.config, rated.system)).toBe(false);
      const gone = threat(block, []);
      expect(isTakenOut(gone.config, gone.system)).toBe(true);
    }
    const { config, stress } = setup();
    const mobSet = entries => ({ blocks: [stress.id, DEFAULT_MOB_SET], traits: { [DEFAULT_MOB_SET]: { entries } }, freeTraits: [] });
    expect(isTakenOut(config, mobSet([{ id: "mobEntry00000001", dice: [8, 8] }]))).toBe(false);
    expect(isTakenOut(config, mobSet([{ id: "mobEntry00000001", dice: [] }]))).toBe(true);
    expect(isTakenOut(config, mobSet([]))).toBe(false);
    const extra = threat("extra", []);
    expect(isTakenOut(extra.config, extra.system)).toBe(false);
  });

  it("only changes the mark when the state crosses the line", () => {
    expect(defeatedChange(false, false)).toBeNull();
    expect(defeatedChange(true, true)).toBeNull();
    expect(defeatedChange(false, true)).toBe(true);
    expect(defeatedChange(true, false)).toBe(false);
  });

  it("lists the holders of complications past d12 in the trait store", () => {
    const store = { traits: [
      { beyondD12: true, holder: { kind: "actor", actorId: "Actor.a" } },
      { beyondD12: false, holder: { kind: "actor", actorId: "Actor.b" } },
      { beyondD12: true, holder: { kind: "scene" } }
    ] };
    expect([...complicationTakenOutKeys(store)]).toEqual(["Actor.a"]);
    expect(complicationTakenOutKeys(null).size).toBe(0);
  });
});
