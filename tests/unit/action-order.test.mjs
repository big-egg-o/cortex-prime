import { describe, expect, it } from "vitest";
import { handOff, handOffChoices } from "../../module/rules/action-order.mjs";

const entry = (id, { acted = false, defeated = false } = {}) => ({ id, acted, defeated });

describe("Action Order (Handbook p. 98; RQ-078)", () => {
  it("lets the GM pick anyone still in the fight to go first", () => {
    const entries = [entry("a"), entry("b"), entry("c", { defeated: true })];
    expect(handOffChoices(entries, null)).toEqual({ newRound: false, ids: ["a", "b"] });
    expect(handOff(entries, { round: 1, currentId: null, nextId: "b" }).value).toEqual({ round: 1, nextId: "b", actedId: null });
  });

  it("hands the turn only to those who haven't acted this round", () => {
    const entries = [entry("a", { acted: true }), entry("b"), entry("c"), entry("d", { defeated: true })];
    expect(handOffChoices(entries, "b")).toEqual({ newRound: false, ids: ["c"] });
    expect(handOff(entries, { round: 2, currentId: "b", nextId: "c" }).value).toEqual({ round: 2, nextId: "c", actedId: "b" });
    expect(handOff(entries, { round: 2, currentId: "b", nextId: "a" })).toEqual({ ok: false, code: "NOT_A_CHOICE" });
    expect(handOff(entries, { round: 2, currentId: "b", nextId: "b" })).toEqual({ ok: false, code: "NOT_A_CHOICE" });
    expect(handOff(entries, { round: 2, currentId: "b", nextId: "d" })).toEqual({ ok: false, code: "NOT_A_CHOICE" });
  });

  it("lets the last to act pick who opens the next round, themselves included", () => {
    const entries = [entry("a", { acted: true }), entry("b", { acted: true }), entry("c"), entry("d", { defeated: true })];
    expect(handOffChoices(entries, "c")).toEqual({ newRound: true, ids: ["a", "b", "c"] });
    expect(handOff(entries, { round: 3, currentId: "c", nextId: "c" }).value).toEqual({ round: 4, nextId: "c", actedId: "c" });
    expect(handOff(entries, { round: 3, currentId: "c", nextId: "a" }).value.round).toBe(4);
  });

  it("skips those still waiting once they are out of the fight", () => {
    const entries = [entry("a", { acted: true }), entry("b"), entry("c", { defeated: true })];
    expect(handOffChoices(entries, "b").newRound).toBe(true);
  });

  it("refuses a hand-off before the combat starts", () => {
    expect(handOff([entry("a")], { round: 0, currentId: null, nextId: "a" })).toEqual({ ok: false, code: "NOT_STARTED" });
  });

  it("offers nothing when everyone is out of the fight", () => {
    expect(handOffChoices([entry("a", { defeated: true })], null)).toEqual({ newRound: true, ids: [] });
  });
});
