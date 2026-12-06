import { describe, expect, it } from "vitest";
import {
  blocksFromCharacter, creatableActorTypes, DEFAULT_PC_KIND, retiredCharacter, RETIRED_ACTOR_TYPES
} from "../../module/rules/actor-layout.mjs";
import { defaultGameConfig } from "../../module/rules/game-config.mjs";

const config = defaultGameConfig();

/** @returns {object} a classic character's system data of the given kind */
function classic(kindId) {
  return {
    schemaVersion: 1, kindId,
    traits: { [config.traitSets[0].id]: { shutDown: false, sfx: [], entries: [{ id: "e1", defId: null, name: "Bold", dice: [8] }] } },
    freeTraits: [{ id: "f1", name: "Old map", dice: [6] }]
  };
}

describe("retiring the classic character type", () => {
  it("lists character as retired and leaves it and Foundry's base out of the create dialog", () => {
    expect(RETIRED_ACTOR_TYPES).toEqual(["character"]);
    expect(creatableActorTypes(["base", "pc", "gmc", "character"])).toEqual(["pc", "gmc"]);
    expect(creatableActorTypes(undefined)).toEqual([]);
  });

  it("turns a character of the PC layout's kind into a PC with the same data", () => {
    const system = Object.freeze(classic(DEFAULT_PC_KIND));
    expect(retiredCharacter(system, config)).toEqual({ type: "pc", system: classic(DEFAULT_PC_KIND) });
  });

  it("follows a world's own PC kind", () => {
    const world = { ...config, pcKindId: "cpKindMajorGmc00" };
    expect(retiredCharacter(classic("cpKindMajorGmc00"), world).type).toBe("pc");
    expect(retiredCharacter(classic(DEFAULT_PC_KIND), world).type).toBe("gmc");
  });

  it("turns every other kind into a GMC with the blocks a GMC copy gets", () => {
    for ( const kind of config.actorKinds.filter(k => k.id !== DEFAULT_PC_KIND) ) {
      const system = classic(kind.id);
      const result = retiredCharacter(system, config);
      expect(result.type).toBe("gmc");
      expect(result.system).toEqual({ ...system, blocks: blocksFromCharacter(system, config) });
      expect(system).not.toHaveProperty("blocks");
    }
  });

  it("makes a character without a kind, or with an unknown one, a GMC that shows its stored sets", () => {
    for ( const kindId of [null, "unknownKind00000"] ) {
      const result = retiredCharacter(classic(kindId), { ...config, pcKindId: null });
      expect(result.type).toBe("gmc");
      expect(result.system.blocks).toEqual([config.traitSets[0].id, "free"]);
    }
    expect(retiredCharacter(undefined, config)).toEqual({ type: "gmc", system: { blocks: [] } });
  });
});
