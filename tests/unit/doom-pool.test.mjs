import { describe, expect, it } from "vitest";
import { doomAdd, doomFromHitch, doomPoolWellFormed, doomSceneSpend, doomSpend, doomSpendForPlotPoint, doomStepUp } from "../../module/rules/doom-pool.mjs";

describe("Doom Pool (MOD, Handbook p. 32)", () => {
  it("DM-03: a hitch on a d10 adds a d10", () => {
    expect(doomAdd([10, 10], 10).value).toEqual([10, 10, 10]);
    expect(doomAdd([8, 6], 4).value).toEqual([4, 6, 8]);
    expect(doomAdd([6], 5)).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
  });

  it("DM-04 and DM-05: steps a chosen die up once, never a d12 (RQ-006)", () => {
    expect(doomStepUp([10, 10], 1).value).toEqual([10, 12]);
    expect(doomStepUp([12, 10], 1)).toEqual({ ok: false, code: "DOOM_D12_STEP" });
    expect(doomStepUp([12, 10], 0).value).toEqual([12, 12]);
    expect(doomStepUp([6], 1)).toEqual({ ok: false, code: "DOOM_DIE_NOT_FOUND" });
  });

  it("DM-06 and DM-07: a PP costs the d6, or the smallest larger die", () => {
    expect(doomSpendForPlotPoint([8, 6]).value).toEqual({ dice: [8], spent: 6 });
    expect(doomSpendForPlotPoint([10, 8]).value).toEqual({ dice: [10], spent: 8 });
    expect(doomSpendForPlotPoint([4, 12]).value).toEqual({ dice: [4], spent: 12 });
    expect(doomSpendForPlotPoint([4, 4])).toEqual({ ok: false, code: "NO_DOOM_DIE_FOR_PP" });
    expect(doomSpendForPlotPoint([])).toEqual({ ok: false, code: "NO_DOOM_DIE_FOR_PP" });
  });

  it("DM-09: a spent die leaves the pool", () => {
    expect(doomSpend([8, 6, 10], 1).value).toEqual({ dice: [6, 10], spent: 8 });
    expect(doomSpend([12, 12, 6], 2).value).toEqual({ dice: [6, 12], spent: 12 });
  });

  it("DM-10: removes the selected dice together, including two equal dice to end a scene", () => {
    const pool = [12, 6, 12];
    expect(doomSceneSpend(pool, "endScene", [12, 12]).value).toEqual([6]);
    expect(doomSceneSpend(pool, "endScene", [6, 12]).value).toEqual([12]);
    expect(doomSceneSpend(pool, "split", [6]).value).toEqual([12, 12]);
    expect(doomSceneSpend(pool, "endScene", [6, 6]).code).toBe("DOOM_DIE_NOT_FOUND");
    expect(doomSceneSpend(pool, "endScene", [12]).code).toBe("SELECT_TWO_DOOM_DICE");
    expect(doomSceneSpend(pool, "asset", [6, 12]).code).toBe("SELECT_ONE_DOOM_DIE");
    expect(doomSceneSpend(pool, "unknown", [6]).code).toBe("INVALID_INPUT");
    expect(pool).toEqual([12, 6, 12]);
  });

  it("refuses a pool that isn't a list of die sizes and leaves its input alone", () => {
    expect(doomPoolWellFormed([6, 7])).toBe(false);
    expect(doomAdd(null, 6)).toEqual({ ok: false, code: "INVALID_DOOM_POOL" });
    const pool = [10, 6];
    doomStepUp(pool, 0);
    doomSpend(pool, 0);
    expect(pool).toEqual([10, 6]);
  });
});

describe("doomFromHitch (Doom Pool, MOD, p. 32; RQ-065 A, RQ-066 A)", () => {
  it("adds a die the size of the largest hitch die, stepped once per further hitch", () => {
    expect(doomFromHitch([10, 10], [10])).toEqual({ ok: true, value: { dice: [10, 10, 10], die: 10, from: null } });
    expect(doomFromHitch([6], [6, 6])).toEqual({ ok: true, value: { dice: [6, 8], die: 8, from: null } });
    expect(doomFromHitch([], [4, 8, 6])).toEqual({ ok: true, value: { dice: [12], die: 12, from: null } });
  });

  it("steps a doom die of the same size or larger, once plus once per further hitch", () => {
    expect(doomFromHitch([10, 10], [10], 10)).toEqual({ ok: true, value: { dice: [10, 12], die: 12, from: 10 } });
    expect(doomFromHitch([6, 8], [6], 8)).toEqual({ ok: true, value: { dice: [6, 10], die: 10, from: 8 } });
    expect(doomFromHitch([6], [4, 4], 6)).toEqual({ ok: true, value: { dice: [10], die: 10, from: 6 } });
  });

  it("refuses a smaller target, a missing one, a d12, steps past d12 and bad input", () => {
    expect(doomFromHitch([8], [10], 8)).toEqual({ ok: false, code: "DOOM_STEP_SMALLER" });
    expect(doomFromHitch([8], [6], 10)).toEqual({ ok: false, code: "DOOM_DIE_NOT_FOUND" });
    expect(doomFromHitch([12], [6], 12)).toEqual({ ok: false, code: "DOOM_D12_STEP" });
    expect(doomFromHitch([], [12, 4])).toEqual({ ok: false, code: "DOOM_D12_STEP" });
    expect(doomFromHitch([6], [])).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
    expect(doomFromHitch([6], [7])).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
    expect(doomFromHitch([6], [6], 5)).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
    expect(doomFromHitch([3], [6])).toEqual({ ok: false, code: "INVALID_DOOM_POOL" });
  });
});
