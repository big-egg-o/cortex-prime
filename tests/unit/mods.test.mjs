import { describe, expect, it } from "vitest";
import { MOD_IDS, modEnabled } from "../../module/rules/mods.mjs";
import { defaultGameConfig, validateGameConfig } from "../../module/rules/game-config.mjs";

const MOD_ID = "ratingDistinctions";

function problems(mods) {
  return validateGameConfig({ ...defaultGameConfig(), mods }).errors;
}

describe("mod switch (M5 · MS-D1 to MS-D3)", () => {
  it("RD-01: offers Rating Distinctions with its world switch off by default", () => {
    expect(MOD_IDS).toContain(MOD_ID);
    expect(defaultGameConfig().mods[MOD_ID].enabled).toBe(false);
    expect(Object.isFrozen(MOD_IDS)).toBe(true);
  });

  it("MS-01: a configuration without mods is valid and every mod is off", () => {
    const config = defaultGameConfig();
    delete config.mods;
    expect(validateGameConfig(config).ok).toBe(true);
    expect(modEnabled(config, MOD_ID)).toBe(false);
    expect(modEnabled(undefined, MOD_ID)).toBe(false);
  });

  it("MS-02: a known mod switched on is reported on", () => {
    expect(problems({ [MOD_ID]: { enabled: true } })).toEqual([]);
    expect(modEnabled({ mods: { [MOD_ID]: { enabled: true } } }, MOD_ID)).toBe(true);
    expect(modEnabled({ mods: { [MOD_ID]: { enabled: false } } }, MOD_ID)).toBe(false);
  });

  it("MS-03: an unknown mod id is refused", () => {
    const config = { ...defaultGameConfig(), mods: { unknownThing: { enabled: true } } };
    const result = validateGameConfig(config);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual({ code: "UNKNOWN_MOD", path: "mods.unknownThing" });
  });

  it("MS-04: a switch that isn't a boolean is refused", () => {
    expect(problems({ [MOD_ID]: { enabled: "yes" } }))
      .toEqual([{ code: "INVALID_GAME_CONFIG", path: `mods.${MOD_ID}.enabled` }]);
    expect(problems({ [MOD_ID]: true })).toEqual([{ code: "INVALID_GAME_CONFIG", path: `mods.${MOD_ID}` }]);
    expect(problems([])).toEqual([{ code: "INVALID_GAME_CONFIG", path: "mods" }]);
  });
});
