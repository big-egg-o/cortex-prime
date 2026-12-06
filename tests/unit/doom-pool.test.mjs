import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOOM_START, DOOM_KIND, doomAdd, doomFromHitch, doomPoolChoices, doomPoolWellFormed, doomSceneSpend, doomSpend,
  doomSpendForContest, doomSpendForPlotPoint, doomStart, doomStepSizes, doomStepUp, parseDoomDice
} from "../../module/rules/doom-pool.mjs";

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

describe("doomStart and parseDoomDice (Doom Pool, MOD, p. 32; RQ-064 C with A as the default)", () => {
  it("DM-02: by default the session starts with the starting dice and leftover dice are lost", () => {
    expect(doomStart([6, 10, 12], [6, 6], false)).toEqual({ ok: true, value: [6, 6] });
    expect(doomStart([], [8, 6, 6], false)).toEqual({ ok: true, value: [6, 6, 8] });
    expect(DEFAULT_DOOM_START).toEqual([6, 6]);
  });

  it("keeps leftover dice with the starting dice as a floor, and has no maximum", () => {
    expect(doomStart([6, 10, 12], [6, 6], true)).toEqual({ ok: true, value: [6, 10, 12] });
    expect(doomStart([8], [6, 6], true)).toEqual({ ok: true, value: [6, 8] });
    expect(doomStart([4, 4], [6, 6], true)).toEqual({ ok: true, value: [4, 4, 6, 6] });
    expect(doomStart([], [6, 6], true)).toEqual({ ok: true, value: [6, 6] });
    expect(doomStart([6, 8], [8, 6], true)).toEqual({ ok: true, value: [6, 8] });
    const big = Array(20).fill(12);
    expect(doomStart(big, [6, 6], true).value).toHaveLength(20);
  });

  it("refuses bad input", () => {
    expect(doomStart([6], [], false)).toEqual({ ok: false, code: "DOOM_START_EMPTY" });
    expect(doomStart([5], [6], false)).toEqual({ ok: false, code: "INVALID_DOOM_POOL" });
    expect(doomStart([6], [6], "yes")).toEqual({ ok: false, code: "INVALID_INPUT" });
  });

  it("reads starting dice written as text", () => {
    expect(parseDoomDice("d6 d6")).toEqual({ ok: true, value: [6, 6] });
    expect(parseDoomDice(" D8, d6  d10 ")).toEqual({ ok: true, value: [6, 8, 10] });
    expect(parseDoomDice("  ")).toEqual({ ok: false, code: "DOOM_START_EMPTY" });
    expect(parseDoomDice("d6 d7")).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
    expect(parseDoomDice("6 6")).toEqual({ ok: false, code: "INVALID_DIE_SIZE" });
    expect(parseDoomDice(null)).toEqual({ ok: false, code: "INVALID_INPUT" });
  });
});

describe("doom rolls (Doom Pool, MOD, p. 32, rules 6 and 7; RQ-068 A)", () => {
  const label = size => `Doom d${size}`;

  it("offers each doom die once, smallest first, as a doom source", () => {
    expect(doomPoolChoices([10, 6, 6], label)).toEqual([
      { group: "doom", traitId: "doom.0", name: "Doom d6", kind: "doom", size: 6, source: { kind: "doom", traitId: "doom.0", label: "Doom d6" }, warnings: [], d4Gain: false },
      { group: "doom", traitId: "doom.1", name: "Doom d6", kind: "doom", size: 6, source: { kind: "doom", traitId: "doom.1", label: "Doom d6" }, warnings: [], d4Gain: false },
      { group: "doom", traitId: "doom.2", name: "Doom d10", kind: "doom", size: 10, source: { kind: "doom", traitId: "doom.2", label: "Doom d10" }, warnings: [], d4Gain: false }
    ]);
    expect(doomPoolChoices([], label)).toEqual([]);
    expect(doomPoolChoices([5], label)).toEqual([]);
    expect(DOOM_KIND).toBe("doom");
  });

  it("DM-09: a contest pool spends its doom dice from the pool before the roll", () => {
    const pool = [{ size: 8, source: { kind: "doom" } }, { size: 6, source: { kind: "trait" } }, { size: 6, source: { kind: "doom" } }];
    expect(doomSpendForContest([6, 8, 10], pool)).toEqual({ ok: true, value: { dice: [10], spent: [6, 8] } });
    expect(doomSpendForContest([6, 10], pool)).toEqual({ ok: false, code: "DOOM_DIE_NOT_FOUND" });
    expect(doomSpendForContest([6], [{ size: 6, source: { kind: "trait" } }])).toEqual({ ok: true, value: { dice: [6], spent: [] } });
    expect(doomSpendForContest([3], pool)).toEqual({ ok: false, code: "INVALID_DOOM_POOL" });
  });
});

describe("doomStepSizes (RQ-066 A)", () => {
  it("offers pool dice from the smallest open hitch up, never a d12, each size once", () => {
    expect(doomStepSizes([6, 8, 8, 12], [8])).toEqual([8]);
    expect(doomStepSizes([12, 4, 10, 6], [6, 10])).toEqual([6, 10]);
    expect(doomStepSizes([6], [8])).toEqual([]);
    expect(doomStepSizes([6, 8], [])).toEqual([]);
    expect(doomStepSizes([7], [6])).toEqual([]);
  });
});
