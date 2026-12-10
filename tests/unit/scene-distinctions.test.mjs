import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCENE_DISTINCTIONS_SET, GAME_CONFIG_SCHEMA_VERSION, defaultGameConfig, markDefaultSceneDistinctions, validateGameConfig
} from "../../module/rules/game-config.mjs";
import { isSceneDistinction, sceneDistinctionChoices, sceneDistinctionSets } from "../../module/rules/scene-distinctions.mjs";

const SCENE = DEFAULT_SCENE_DISTINCTIONS_SET;
const CROWD = "crowd00000000001";

/** A location GMC with the default scene distinctions set as a block, and a free trait. */
function location(entries = [{ id: CROWD, defId: null, name: "Panicked Crowd", dice: [8] }]) {
  return {
    blocks: [SCENE, "free"], traits: { [SCENE]: { entries } }, sfx: [],
    freeTraits: [{ id: "trap000000000001", name: "Collapsing Floor", dice: [10] }]
  };
}

describe("Scene distinctions for anyone in the scene (Prime Core, p. 116; RQ-031; #101)", () => {
  it("marks the default scene distinctions set, and only it", () => {
    const config = defaultGameConfig();
    expect(config.traitSets.filter(set => set.features.sceneDistinctions).map(set => set.id)).toEqual([SCENE]);
    expect(validateGameConfig(config).ok).toBe(true);
  });

  it("offers only the rated scene distinctions of a location, with Hinder, never its other traits", () => {
    const config = defaultGameConfig();
    const system = location([
      { id: CROWD, defId: null, name: " Panicked Crowd ", dice: [6, 6] },
      { id: "fog0000000000001", defId: null, name: "Thick Fog", dice: [] }
    ]);
    expect(sceneDistinctionChoices(config, [{ actorKey: "Actor.loc", name: "Market", system }])).toEqual([{
      actorKey: "Actor.loc", location: "Market", setId: SCENE, traitId: CROWD, name: "Panicked Crowd", dice: [6, 6], canHinder: true
    }]);
    expect(isSceneDistinction(config, system, SCENE, CROWD)).toBe(true);
    expect(isSceneDistinction(config, system, null, "trap000000000001")).toBe(false);
    expect(isSceneDistinction(config, system, SCENE, "nope000000000001")).toBe(false);
  });

  it("offers nothing for a PC, a GMC without the block, or a set without the feature", () => {
    const config = defaultGameConfig();
    expect(sceneDistinctionSets(config, { traits: location().traits })).toEqual([]);
    expect(sceneDistinctionSets(config, { ...location(), blocks: ["free"] })).toEqual([]);
    config.traitSets.find(set => set.id === SCENE).features.sceneDistinctions = false;
    expect(sceneDistinctionChoices(config, [{ actorKey: "Actor.loc", name: "Market", system: location() }])).toEqual([]);
  });

  it("migrates a stored version 1 configuration: the default set gets the feature, nothing else changes", () => {
    expect(GAME_CONFIG_SCHEMA_VERSION).toBe(2);
    const old = defaultGameConfig();
    for ( const set of old.traitSets ) delete set.features.sceneDistinctions;
    old.traitSets.push({ ...structuredClone(old.traitSets.find(s => s.id === SCENE)), id: "custom0000000001" });
    const migrated = markDefaultSceneDistinctions(structuredClone(old));
    expect(migrated.traitSets.find(s => s.id === SCENE).features.sceneDistinctions).toBe(true);
    expect(migrated.traitSets.find(s => s.id === "custom0000000001").features.sceneDistinctions).toBeUndefined();
    const off = structuredClone(old);
    off.traitSets.find(s => s.id === SCENE).features.sceneDistinctions = false;
    expect(markDefaultSceneDistinctions(off).traitSets.find(s => s.id === SCENE).features.sceneDistinctions).toBe(false);
    expect(markDefaultSceneDistinctions({ mods: {} })).toEqual({ mods: {} });
    expect(markDefaultSceneDistinctions(structuredClone(migrated))).toEqual(migrated);
  });
});
