import { describe, expect, it } from "vitest";
import { ROLE_COUNT_MAX, ROLE_COUNT_MIN, roleGuidance, usualRoleArray } from "../../module/rules/roles.mjs";
import { MOD_IDS, modEnabled } from "../../module/rules/mods.mjs";
import { defaultGameConfig, validateGameConfig } from "../../module/rules/game-config.mjs";

describe("Roles (MOD), Handbook p. 58", () => {
  it("RO-01: an older configuration has the switch off and no set marked, and stays valid", () => {
    const config = defaultGameConfig();
    expect(MOD_IDS).toContain("roles");
    expect(config.mods.roles.enabled).toBe(false);
    expect(config.traitSets.every(set => set.features.roles === false)).toBe(true);
    delete config.mods;
    for ( const set of config.traitSets ) delete set.features.roles;
    expect(validateGameConfig(config).ok).toBe(true);
    expect(modEnabled(config, "roles")).toBe(false);
  });

  it("RO-01: a roles feature that isn't a boolean is refused", () => {
    const config = defaultGameConfig();
    config.traitSets[2].features.roles = "yes";
    expect(validateGameConfig(config).errors)
      .toContainEqual({ code: "INVALID_TRAIT_SET", path: "traitSets.2.features.roles" });
  });

  it("RO-02: gives the usual array for three to six roles", () => {
    expect([ROLE_COUNT_MIN, ROLE_COUNT_MAX]).toEqual([3, 6]);
    expect(usualRoleArray(3)).toEqual([10, 8, 4]);
    expect(usualRoleArray(4)).toEqual([10, 8, 6, 4]);
    expect(usualRoleArray(5)).toEqual([10, 8, 6, 6, 4]);
    expect(usualRoleArray(6)).toEqual([10, 8, 6, 6, 6, 4]);
  });

  it("RO-03: ratings in any order that make up the usual array match", () => {
    expect(roleGuidance([[6], [10], [4], [8], [6]]))
      .toEqual({ count: 5, usual: [10, 8, 6, 6, 4], countOutside: false, matches: true });
  });

  it("RO-04: other ratings, an unrated role or a role with several dice differ, and nothing is changed", () => {
    const ratings = [[10], [10], [6], [4], [4]];
    const before = structuredClone(ratings);
    expect(roleGuidance(ratings).matches).toBe(false);
    expect(ratings).toEqual(before);
    expect(roleGuidance([[10], [8], []]).matches).toBe(false);
    expect(roleGuidance([[10], [8], [4, 4]]).matches).toBe(false);
  });

  it("RO-05: outside three to six roles there is no usual array", () => {
    for ( const count of [0, 2, 7] ) {
      const result = roleGuidance(Array(count).fill([6]));
      expect(result).toEqual({ count, usual: null, countOutside: true, matches: false });
    }
    expect(usualRoleArray(4.5)).toBeNull();
    expect(roleGuidance(undefined).countOutside).toBe(true);
  });
});
