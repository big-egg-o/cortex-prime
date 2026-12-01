/**
 * Specialties (MOD, Handbook p. 59; draft "Specialties"): which variant a world uses. A specialty
 * is a sub-trait of a skill (Traits & Trait Sets rule 19, ADR-046). With the `specialties` switch
 * its dice join the skill's dice in a pool; with `skillSpecialtySplit` (Skill and Specialty Split)
 * they replace the skill's dice. A specialty rides with its skill: it costs no plot point and is
 * never a further trait of its set (RQ-054), and one specialty is used per roll (RQ-055). Both
 * are shown as warnings, never refused (ADR-029). Pure: no Foundry.
 * @module rules/specialties
 */

import { modEnabled } from "./mods.mjs";

/**
 * The warnings poolTraitReport gives a pool's specialties (RQ-055; ADR-029): more than one
 * specialty in a roll, a specialty without its skill (add variant), and a skill's own dice beside
 * the specialty that replaces them (Skill and Specialty Split).
 * @type {readonly string[]}
 */
export const SPECIALTY_POOL_WARNINGS = Object.freeze([
  "SPECIALTY_MORE_THAN_ONE", "SPECIALTY_WITHOUT_SKILL", "SPECIALTY_WITH_SKILL_DIE"
]);

/**
 * How a world's specialties work. Skill and Specialty Split wins when both switches are on,
 * since its specialty dice replace the skill's dice and can't also be added to them.
 * @param {{mods?: object}|undefined|null} config
 * @returns {"add"|"split"|null} null when neither switch is on
 */
export function specialtyMode(config) {
  if ( modEnabled(config, "skillSpecialtySplit") ) return "split";
  if ( modEnabled(config, "specialties") ) return "add";
  return null;
}
