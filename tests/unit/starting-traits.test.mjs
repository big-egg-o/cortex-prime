import { describe, expect, it } from "vitest";
import { characterSheetView } from "../../module/apps/character-sheet-data.mjs";
import { actorLayout, startingFixedTraits } from "../../module/rules/actor-layout.mjs";
import { defaultGameConfig } from "../../module/rules/game-config.mjs";
import { traitPoolDice } from "../../module/rules/pool-traits.mjs";

const ATTRIBUTES = "cpSetAttributes0";
const SKILLS = "cpSetSkills00000";
const DISTINCTIONS = "cpSetDistinction";

/** @returns {() => string} ids e1, e2, ... in order */
function ids() {
  let n = 0;
  return () => `entry${String(++n).padStart(11, "0")}`;
}

const newPc = () => ({ kindId: null, traits: {}, freeTraits: [], plotPoints: 0 });

describe("startingFixedTraits", () => {
  it("stores every fixed-set trait of a new PC at its set's starting rating", () => {
    const config = defaultGameConfig();
    const added = startingFixedTraits(newPc(), config, ids());
    const skills = config.traitSets.find(s => s.id === SKILLS);
    const attributes = config.traitSets.find(s => s.id === ATTRIBUTES);

    expect(Object.keys(added).sort()).toEqual([ATTRIBUTES, SKILLS].sort());
    expect(added[SKILLS].entries.map(e => [e.defId, e.name, e.dice])).toEqual(skills.traits.map(d => [d.id, d.name, [4]]));
    expect(added[ATTRIBUTES].entries.map(e => e.dice)).toEqual(attributes.traits.map(() => [8]));
    expect(added[SKILLS].entries.every(e => Array.isArray(e.sfx) && e.sfx.length === 0)).toBe(true);
    const entryIds = Object.values(added).flatMap(s => s.entries.map(e => e.id));
    expect(new Set(entryIds).size).toBe(entryIds.length);
  });

  it("adds nothing to an open set, even one with a starting rating", () => {
    expect(startingFixedTraits(newPc(), defaultGameConfig(), ids())).not.toHaveProperty(DISTINCTIONS);
  });

  it("leaves a set without a starting rating to the fallback rule (p. 47)", () => {
    const config = defaultGameConfig();
    config.traitSets.find(s => s.id === SKILLS).startingRating = null;
    const added = startingFixedTraits(newPc(), config, ids());
    expect(added).not.toHaveProperty(SKILLS);

    const view = characterSheetView(newPc(), config, actorLayout("pc", newPc(), config));
    const fight = view.sets.find(s => s.id === SKILLS).traits[0];
    expect(fight.fallbackDie).toBe(4);
  });

  it("skips a set without dice", () => {
    const config = defaultGameConfig();
    config.traitSets.find(s => s.id === SKILLS).hasDice = false;
    expect(startingFixedTraits(newPc(), config, ids())).not.toHaveProperty(SKILLS);
  });

  it("fills nothing when the creation data brings any traits, so a copy matches its original", () => {
    const withSkills = { ...newPc(), traits: { [SKILLS]: { entries: [] } } };
    expect(startingFixedTraits(withSkills, defaultGameConfig(), ids())).toEqual({});
    const entry = { id: "entry00000000099", defId: null, name: "Strength", dice: [10], sfx: [] };
    const withAttributes = { ...newPc(), traits: { [ATTRIBUTES]: { entries: [entry] } } };
    expect(startingFixedTraits(withAttributes, defaultGameConfig(), ids())).toEqual({});
  });

  it("a stored starting d4 is an ordinary rating, not the fallback", () => {
    const config = defaultGameConfig();
    const pc = { ...newPc(), traits: startingFixedTraits(newPc(), config, ids()) };
    const skills = config.traitSets.find(s => s.id === SKILLS);
    const dice = traitPoolDice(pc, config, SKILLS, skills.traits[0].id, { actorId: "actor00000000001" });
    expect(dice.ok).toBe(true);
    expect(dice.value.entries.map(e => e.size)).toEqual([4]);
    const view = characterSheetView(pc, config, actorLayout("pc", pc, config));
    expect(view.sets.find(s => s.id === SKILLS).traits[0].fallbackDie).toBeNull();
  });

  it("doesn't change its input", () => {
    const pc = newPc();
    const before = structuredClone(pc);
    startingFixedTraits(pc, defaultGameConfig(), ids());
    expect(pc).toEqual(before);
  });
});
