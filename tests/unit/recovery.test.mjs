import { describe, expect, it } from "vitest";
import {
  RECOVERY_KIND, complicationAfterRecovery, recoveryDie, recoveryPoolDice, recoveryTargetOf, recoveryTargetOfSource, recoveryTestFacts
} from "../../module/rules/recovery.mjs";

const STRESS = { track: "stress", actorKey: "Actor.pc0000000000001", setId: "setStress0000001", typeId: "typeFatigue00001" };
const COMPLICATION = { track: "complication", actorKey: "Actor.pc0000000000001", traitId: "brokenArm0000001" };

describe("Recovery tests linked to what they recover (#105; pp. 37–38, 40, 41)", () => {
  it("puts d8 d8 and the recovered die in the difficulty pool, and finds the target again", () => {
    const dice = recoveryPoolDice(STRESS, 10, { base: "Recovery difficulty", die: "Rex: Fatigue" }).value;
    expect(dice.map(d => [d.size, d.source.kind])).toEqual([[8, "difficulty"], [8, "difficulty"], [10, RECOVERY_KIND]]);
    expect(dice[2].source).toEqual({
      kind: RECOVERY_KIND, actorId: STRESS.actorKey, traitId: "stress:setStress0000001:typeFatigue00001", label: "Rex: Fatigue"
    });
    expect(recoveryTargetOf(dice)).toEqual(STRESS);
    const trauma = { ...STRESS, track: "trauma" };
    expect(recoveryTargetOfSource(recoveryDie(trauma, 6, "x").value.source)).toEqual(trauma);
  });

  it("round-trips a complication, with or without a holder", () => {
    expect(recoveryTargetOfSource(recoveryDie(COMPLICATION, 8, "Broken Arm").value.source)).toEqual(COMPLICATION);
    const scene = { ...COMPLICATION, actorKey: null };
    expect(recoveryTargetOfSource(recoveryDie(scene, 8, "Fire").value.source)).toEqual(scene);
  });

  it("refuses what isn't a target, and finds none in a pool with two or none", () => {
    expect(recoveryDie({ ...STRESS, setId: "a:b" }, 8, "x").code).toBe("INVALID_INPUT");
    expect(recoveryDie({ ...STRESS, actorKey: null }, 8, "x").code).toBe("INVALID_INPUT");
    expect(recoveryDie(STRESS, 7, "x").code).toBe("INVALID_DIE_SIZE");
    expect(recoveryDie(STRESS, 8, " ").code).toBe("INVALID_INPUT");
    const a = recoveryDie(STRESS, 8, "a").value;
    const b = recoveryDie(COMPLICATION, 8, "b").value;
    expect(recoveryTargetOf([a, b])).toBeNull();
    expect(recoveryTargetOf([a, { ...a }])).toEqual(STRESS);
    expect(recoveryTargetOf([{ size: 8, source: { kind: "difficulty", label: "d" } }])).toBeNull();
    expect(recoveryTargetOfSource({ kind: RECOVERY_KIND, traitId: "stress:only", label: "x" })).toBeNull();
  });

  it("reads the test's result: beaten, the largest effect die and the roller's hitches (a tie fails, p. 41)", () => {
    const result = { success: true, effects: [{ id: "e1", size: 6 }, { id: "e2", size: 10 }] };
    const rolled = [{ hitch: true }, { hitch: false }, { hitch: true }];
    expect(recoveryTestFacts(result, rolled)).toEqual({ beaten: true, effect: 10, hitches: 2 });
    expect(recoveryTestFacts({ success: false, effects: [] }, null)).toEqual({ beaten: false, effect: null, hitches: null });
  });

  it("recovers a complication as pp. 37–38 say", () => {
    expect(complicationAfterRecovery(10, { beaten: true, effect: 12 }).value).toEqual({ remove: true, steps: 0, gmOption: false });
    expect(complicationAfterRecovery(10, { beaten: true, effect: 10, hitches: 1 }).value).toEqual({ remove: false, steps: -1, gmOption: true });
    expect(complicationAfterRecovery(4, { beaten: true, effect: 4 }).value).toEqual({ remove: true, steps: 0, gmOption: false });
    expect(complicationAfterRecovery(10, { beaten: false, hitches: 0 }).value).toEqual({ remove: false, steps: 0, gmOption: false });
    expect(complicationAfterRecovery(10, { beaten: false, hitches: 2 }).value).toEqual({ remove: false, steps: 2, gmOption: false });
    expect(complicationAfterRecovery(10, { beaten: true }).code).toBe("INVALID_EFFECT_DIE");
  });
});
