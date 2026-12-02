import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultGameConfig, traitSetById } from "../../module/rules/game-config.mjs";
import { SPECIALTY_POOL_WARNINGS, specialtyMode } from "../../module/rules/specialties.mjs";
import {
  addTraitDice, poolDieGroupKey, poolTraitReport, poolTraits, specialtyPoolDice, traitPoolDice
} from "../../module/rules/pool-traits.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const lang = JSON.parse(readFileSync(resolve(ROOT, "lang/en.json"), "utf8"));

// Ids from the default configuration (ADR-040).
const PC = "cpKindPlayerChar";
const SKILLS = "cpSetSkills00000";
const ATTRIBUTES = "cpSetAttributes0";
const SHOOT = "cpSkillShoot0000";
const DRIVE = "cpSkillDrive0000";
const PHYSICAL = "cpAttrPhysical00";

const ACTOR = "actor00000000001";
const REF = `Actor.${ACTOR}`;
const GUNS = "subGuns000000000";
const RIFLES = "subRifles0000000";
const BOWS = "subBows000000000";
const MOTORCYCLES = "subMotorcycles00";

/** @returns {object} the object, frozen all the way down */
function deepFreeze(value) {
  if ( value && (typeof value === "object") ) {
    for ( const inner of Object.values(value) ) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * The defaults with sub-traits on the skills set and the given Specialties switches on.
 * @param {...string} mods
 * @returns {object}
 */
function configWith(...mods) {
  const config = defaultGameConfig();
  traitSetById(config, SKILLS).features.subTraits = true;
  for ( const id of mods ) config.mods[id] = { enabled: true };
  return deepFreeze(config);
}

/** A PC with Shoot d10 (Guns d6, Rifles d6 d6, Bows unrated), Drive d6 (Motorcycles d10) and Physical d8. */
const pc = deepFreeze({
  schemaVersion: 1,
  kindId: PC,
  traits: {
    [ATTRIBUTES]: { shutDown: false, sfx: [], entries: [
      { id: "entryPhysical000", defId: PHYSICAL, name: "Physical", dice: [8], sfx: [] }
    ] },
    [SKILLS]: { shutDown: false, sfx: [], entries: [
      { id: "entryShoot000000", defId: SHOOT, name: "Shoot", dice: [10], sfx: [], sub: [
        { id: GUNS, name: "Guns", dice: [6] },
        { id: RIFLES, name: "Rifles", dice: [6, 6] },
        { id: BOWS, name: "Bows", dice: [] }
      ] },
      { id: "entryDrive000000", defId: DRIVE, name: "Drive", dice: [6], sfx: [], sub: [
        { id: MOTORCYCLES, name: "Motorcycles", dice: [10] }
      ] }
    ] }
  },
  freeTraits: []
});

const refused = code => ({ ok: false, code });
const actors = { [REF]: { kindId: PC, traits: pc.traits } };

/**
 * The pool after each add: [setId, traitId] for a trait, [setId, traitId, subId] for a specialty.
 * @param {object} config
 * @param {string[][]} adds
 * @returns {object[]}
 */
function poolOf(config, adds) {
  let pool = [];
  for ( const [setId, traitId, subId] of adds ) {
    const dice = subId ? specialtyPoolDice(pc, config, setId, traitId, subId, { actorId: ACTOR })
      : traitPoolDice(pc, config, setId, traitId, { actorId: ACTOR });
    expect(dice.ok, `${subId ?? traitId}: ${dice.code}`).toBe(true);
    pool = addTraitDice(pool, dice.value, { actorRef: REF }).value.pool;
  }
  return pool;
}

const codes = report => report.value.warnings.map(w => w.code);

describe("which Specialties variant a world uses", () => {
  it("is off without either switch, add with Specialties, split with Skill and Specialty Split", () => {
    expect(specialtyMode(defaultGameConfig())).toBeNull();
    expect(specialtyMode(undefined)).toBeNull();
    expect(specialtyMode(configWith("specialties"))).toBe("add");
    expect(specialtyMode(configWith("skillSpecialtySplit"))).toBe("split");
    expect(specialtyMode(configWith("specialties", "skillSpecialtySplit"))).toBe("split");
  });
});

describe("a specialty's dice (Specialties MOD, p. 59)", () => {
  const config = configWith("specialties");

  it("are its own rating, labelled with its name and naming its skill (SP-S01, SP-S03)", () => {
    const guns = specialtyPoolDice(pc, config, SKILLS, SHOOT, GUNS, { actorId: ACTOR });
    expect(guns.ok).toBe(true);
    expect(guns.value).toMatchObject({ setId: SKILLS, traitId: SHOOT, subId: GUNS, option: null, mode: "add" });
    expect(guns.value.entries).toEqual([{ size: 6, source: { kind: "trait", actorId: ACTOR, traitId: SHOOT, label: "Guns" } }]);
    const rifles = specialtyPoolDice(pc, config, SKILLS, SHOOT, RIFLES);
    expect(rifles.value.entries.map(e => e.size)).toEqual([6, 6]);
  });

  it("are refused while both switches are off, or for a set without sub-traits (SP-S05)", () => {
    const off = defaultGameConfig();
    traitSetById(off, SKILLS).features.subTraits = true;
    expect(specialtyPoolDice(pc, off, SKILLS, SHOOT, GUNS)).toEqual(refused("SPECIALTY_UNAVAILABLE"));
    const noSubs = defaultGameConfig();
    noSubs.mods.specialties = { enabled: true };
    expect(specialtyPoolDice(pc, noSubs, SKILLS, SHOOT, GUNS)).toEqual(refused("SPECIALTY_UNAVAILABLE"));
  });

  it("are refused for an unknown set, skill or specialty, an unrated specialty, or unreadable input", () => {
    expect(specialtyPoolDice(pc, config, "cpSetMissing0000", SHOOT, GUNS)).toEqual(refused("UNKNOWN_TRAIT_SET"));
    expect(specialtyPoolDice(pc, config, SKILLS, "cpSkillFight0000", GUNS)).toEqual(refused("UNKNOWN_TRAIT"));
    expect(specialtyPoolDice(pc, config, SKILLS, SHOOT, "subMissing000000")).toEqual(refused("UNKNOWN_TRAIT"));
    expect(specialtyPoolDice(pc, config, SKILLS, SHOOT, BOWS)).toEqual(refused("TRAIT_UNRATED"));
    expect(specialtyPoolDice(pc, config, SKILLS, SHOOT, null)).toEqual(refused("INVALID_TRAIT_DATA"));
    expect(specialtyPoolDice(pc, config, SKILLS, SHOOT, GUNS, { actorId: 3 })).toEqual(refused("INVALID_TRAIT_DATA"));
  });
});

describe("specialties in a pool, add variant", () => {
  const config = configWith("specialties");

  it("join their skill's dice at no cost and with no warning (SP-S01, RQ-054)", () => {
    const pool = poolOf(config, [[ATTRIBUTES, PHYSICAL], [SKILLS, SHOOT], [SKILLS, SHOOT, GUNS]]);
    expect(pool.map(d => [d.id, d.size, d.source.label])).toEqual([["d1", 8, "Physical"], ["d2", 10, "Shoot"], ["d3", 6, "Guns"]]);
    expect(pool[2].source).toMatchObject({ setId: SKILLS, actorRef: REF, subId: GUNS });
    const report = poolTraitReport(pool, actors, config);
    expect(report.value).toMatchObject({ traitCount: 3, ppCost: 0, extraTraits: [] });
    expect(codes(report).filter(c => c.startsWith("SPECIALTY"))).toEqual([]);
  });

  it("form their own group, so the skill and its specialty can be cleared apart", () => {
    const pool = poolOf(config, [[SKILLS, SHOOT], [SKILLS, SHOOT, GUNS]]);
    expect(poolDieGroupKey(pool[0])).not.toBe(poolDieGroupKey(pool[1]));
    expect(poolTraits(pool).value.map(t => [t.label, t.subId])).toEqual([["Shoot", null], ["Guns", GUNS]]);
  });

  it("change nothing when the same specialty is added again", () => {
    const pool = poolOf(config, [[SKILLS, SHOOT], [SKILLS, SHOOT, GUNS]]);
    const again = addTraitDice(pool, specialtyPoolDice(pc, config, SKILLS, SHOOT, GUNS, { actorId: ACTOR }).value, { actorRef: REF });
    expect(again.value.changed).toBe(false);
  });

  it("warn without their skill and stay in the pool (SP-S04)", () => {
    const pool = poolOf(config, [[SKILLS, SHOOT, GUNS]]);
    const report = poolTraitReport(pool, actors, config);
    expect(report.value.ppCost).toBe(0);
    expect(report.value.warnings).toContainEqual({ code: "SPECIALTY_WITHOUT_SKILL", setId: SKILLS, actorId: ACTOR, traitId: SHOOT });
  });

  it("warn when a second specialty joins the roll, still at no cost (SP-S06, RQ-055)", () => {
    const pool = poolOf(config, [[SKILLS, SHOOT], [SKILLS, SHOOT, GUNS], [SKILLS, SHOOT, RIFLES]]);
    expect(pool.map(d => d.size)).toEqual([10, 6, 6, 6]);
    const report = poolTraitReport(pool, actors, config);
    expect(report.value.ppCost).toBe(0);
    expect(codes(report)).toEqual(["SPECIALTY_MORE_THAN_ONE", "PRIME_SET_MISSING"]);
  });
});

describe("specialties in a pool, Skill and Specialty Split", () => {
  const config = configWith("skillSpecialtySplit");

  it("replace their skill's dice, in place (SP-S02)", () => {
    const pool = poolOf(config, [[ATTRIBUTES, PHYSICAL], [SKILLS, DRIVE], [SKILLS, DRIVE, MOTORCYCLES]]);
    expect(pool.map(d => [d.size, d.source.label])).toEqual([[8, "Physical"], [10, "Motorcycles"]]);
    const report = poolTraitReport(pool, actors, config);
    expect(report.value.ppCost).toBe(0);
    expect(codes(report)).toEqual([]);
  });

  it("need no skill dice in the pool, and warn when the skill's own dice are added beside them", () => {
    const alone = poolOf(config, [[SKILLS, DRIVE, MOTORCYCLES]]);
    expect(codes(poolTraitReport(alone, actors, config)).filter(c => c.startsWith("SPECIALTY"))).toEqual([]);
    const both = poolOf(config, [[SKILLS, DRIVE, MOTORCYCLES], [SKILLS, DRIVE]]);
    expect(both.map(d => d.size)).toEqual([10, 6]);
    expect(poolTraitReport(both, actors, config).value.warnings)
      .toContainEqual({ code: "SPECIALTY_WITH_SKILL_DIE", setId: SKILLS, actorId: ACTOR, traitId: DRIVE });
  });

  it("leave another skill's dice alone", () => {
    const pool = poolOf(config, [[SKILLS, SHOOT], [SKILLS, DRIVE, MOTORCYCLES]]);
    expect(pool.map(d => d.source.label)).toEqual(["Shoot", "Motorcycles"]);
  });
});

describe("Specialties strings", () => {
  it("name every new warning, refusal and switch", () => {
    const reasons = lang.CORTEX.Chat.Nonstandard.Reasons;
    for ( const code of SPECIALTY_POOL_WARNINGS ) {
      expect(reasons[code], code).toEqual(expect.any(String));
    }
    expect(lang.CORTEX.Builder.Errors.SPECIALTY_UNAVAILABLE).toEqual(expect.any(String));
    expect(lang.CORTEX.Config.Mod.specialties).toEqual(expect.any(String));
    expect(lang.CORTEX.Config.Mod.skillSpecialtySplit).toEqual(expect.any(String));
    expect(lang.CORTEX.Sheet.Pool.Specialty).toContain("{sub}");
  });
});
