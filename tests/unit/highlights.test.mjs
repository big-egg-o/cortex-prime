import { describe, expect, it } from "vitest";
import { defaultGameConfig } from "../../module/rules/game-config.mjs";
import { changeHighlights } from "../../module/rules/highlights.mjs";

function fixture() {
  const config = defaultGameConfig();
  config.mods.highlightTraits.enabled = true;
  const [distinctions, attributes] = config.traitSets;
  const pair = { setId: attributes.id, traitIds: attributes.traits.slice(0, 2).map(t => t.id) };
  const entry = { id: "distinction00001", dice: [8], highlights: pair };
  const system = { traits: { [distinctions.id]: { entries: [entry] } } };
  const change = (selection, makeId) => changeHighlights(config, system, distinctions.id, entry.id, selection, makeId);
  let next = 0;
  const apply = () => change(null, () => String(++next).padStart(16, "0"));
  return { config, system, distinctions, attributes, entry, pair, change, apply };
}

describe("Highlighting Other Traits (MOD, Handbook p. 50)", () => {
  it("uses the starting rating without a fallback and keeps both new entries distinct", () => {
    const { apply, attributes, system } = fixture();
    attributes.fallbackDie = null;
    const before = structuredClone(system);
    const { traits } = apply().value;
    const entries = traits[attributes.id].entries;
    expect(entries.map(e => e.dice)).toEqual([[10], [10]]);
    expect(entries[0].id).not.toBe(entries[1].id);
    expect(system).toEqual(before);
  });

  it("keeps a capped open trait and steps its partner without losing its other fields", () => {
    const { attributes, system, pair, apply, distinctions } = fixture();
    attributes.list = "open";
    const [a, b] = pair.traitIds;
    system.traits[attributes.id] = { entries: [
      { id: a, name: "Scout", dice: [12] }, { id: b, name: "Guide", dice: [8], tags: ["River"] }
    ] };
    const { traits, skipped } = apply().value;
    expect(skipped).toEqual(["Scout"]);
    expect(traits[attributes.id].entries.map(e => e.dice)).toEqual([[12], [10]]);
    expect(traits[attributes.id].entries[1].tags).toEqual(["River"]);
    expect(traits[distinctions.id].entries[0].highlightsApplied).toBe(true);
    Object.assign(system.traits, traits);
    expect(apply().ok).toBe(false);
  });

  it("refuses a repeated or missing target without spending the distinction", () => {
    const { pair, entry, change, attributes, apply } = fixture();
    expect(change({ ...pair, traitIds: [pair.traitIds[0], pair.traitIds[0]] }).ok).toBe(false);
    attributes.traits.shift();
    expect(apply().ok).toBe(false);
    expect(entry.highlightsApplied).toBeUndefined();
  });

  it("requires the switch and a distinction in the current PC layout", () => {
    const { config, apply } = fixture();
    delete config.mods.highlightTraits;
    expect(apply().ok).toBe(false);
    config.mods.highlightTraits = { enabled: true };
    config.mods.statementsAsDistinctionAlternates.enabled = true;
    expect(apply().ok).toBe(false);
  });
});
