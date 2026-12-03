import { describe, expect, it } from "vitest";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { defaultGameConfig, validateGameConfig } from "../../module/rules/game-config.mjs";
import { restStressChanges } from "../../module/rules/stress.mjs";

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
