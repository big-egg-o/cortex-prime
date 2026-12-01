import { afterEach, describe, expect, it, vi } from "vitest";
import { startPlotPointSession } from "../../module/plot-points/accounts.mjs";

/** Exercise the GM action while capturing writes at the Foundry batch boundary. */
function world({ mods, bank = 0, storedBank = false, wallet = 3 } = {}) {
  const pc = { id: "shared", type: "pc", name: "Shared PC", system: { plotPoints: wallet } };
  const gm = { isGM: true, isSelf: true, character: pc };
  const users = [gm, { character: pc }, { character: pc }, { character: null }, { character: { type: "gmc" } }];
  users.activeGM = gm;
  const modifyBatch = vi.fn(async operations => operations.map(op => op.updates ?? op.data));
  vi.stubGlobal("game", {
    user: gm, users, actors: new Map([[pc.id, pc]]),
    i18n: { localize: key => key, format: key => key },
    settings: { get(_system, key, options) {
      if ( key === "gameConfig" ) return { toObject: () => ({ mods }) };
      if ( options?.document ) return { _id: storedBank ? "bank" : null };
      return bank;
    } }
  });
  vi.stubGlobal("foundry", { documents: { modifyBatch }, utils: { escapeHTML: text => text } });
  vi.stubGlobal("ChatMessage", { implementation: { getSpeaker: () => ({ actor: pc.id }) } });
  return { modifyBatch, users };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GM session accounting", () => {
  const mods = { startingPlotPoints: { enabled: true } };

  it("creates the first bank and combines two eligible players' credits into one wallet entry", async () => {
    const { modifyBatch } = world({ mods });
    const [first, repeat] = await Promise.all([startPlotPointSession(), startPlotPointSession()]);
    expect(first.ok).toBe(true);
    expect(repeat).toEqual(first);
    expect(modifyBatch).toHaveBeenCalledTimes(1);
    const [bank, actors, ledger] = modifyBatch.mock.calls[0][0];
    expect(bank.data).toEqual([{ key: "cortex-prime.plotPointBank", value: "2" }]);
    expect(actors.updates).toEqual([{ _id: "shared", "system.plotPoints": 5 }]);
    expect(ledger.data.map(m => [m.system.account.kind, m.system.delta, m.system.balance]))
      .toEqual([["actor", 2, 5], ["bank", 2, 2]]);
  });

  it("a legacy configuration keeps carried PP and updates the existing bank", async () => {
    const { modifyBatch } = world({ bank: 2, storedBank: true });
    expect((await startPlotPointSession()).ok).toBe(true);
    const [bank, ledger] = modifyBatch.mock.calls[0][0];
    expect(bank.updates).toEqual([{ _id: "bank", value: "4" }]);
    expect(ledger.data.map(m => m.system.account.kind)).toEqual(["bank"]);
  });

  it("aborts before dispatch if V14 preparation removes a ledger entry, and releases the pending start", async () => {
    const { modifyBatch } = world({ mods });
    const dispatch = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    modifyBatch.mockImplementationOnce(async operations => {
      const ledger = operations.find(op => op.documentName === "ChatMessage");
      ledger.data = ledger.data.slice(0, 1);
      return dispatch(operations);
    });
    expect(await startPlotPointSession()).toEqual({ ok: false, code: "WRITE_FAILED" });
    expect(dispatch).not.toHaveBeenCalled();
    expect((await startPlotPointSession()).ok).toBe(true);
  });

  it("reports an incomplete server response", async () => {
    const { modifyBatch } = world({ mods });
    modifyBatch.mockResolvedValueOnce([]);
    expect(await startPlotPointSession()).toEqual({ ok: false, code: "WRITE_FAILED" });
  });

  it("relays overlapping clicks from a second GM only once", async () => {
    const { modifyBatch, users } = world({ mods });
    const query = vi.fn().mockResolvedValue({ ok: true });
    users.activeGM = { isSelf: false, query };
    await Promise.all([startPlotPointSession(), startPlotPointSession()]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(modifyBatch).not.toHaveBeenCalled();
  });
});
