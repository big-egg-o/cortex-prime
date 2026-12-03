/** Stress (MOD), Handbook pp. 39–40. Tracks use ordinary trait entries. */
import { actorLayout } from "./actor-layout.mjs";
import { stepDie } from "./dice.mjs";
import { modEnabled } from "./mods.mjs";
import { fail, ok } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** Partial actor update for a restful scene. Keep entry ids and other fields even at zero stress. */
export function restStressChanges(config, system) {
  const traits = {};
  if ( !modEnabled(config, "stress") ) return ok(traits);
  const layout = actorLayout("pc", system, config);
  for ( const set of config.traitSets ) {
    if ( !set.features?.stress || !layout?.traitSetIds.includes(set.id) ) continue;
    const stored = system.traits[set.id]?.entries ?? [];
    const entries = [];
    let changed = false;
    for ( const entry of stored ) {
      const visible = set.list !== "fixed" || set.traits.some(def => def.id === entry.defId);
      if ( !visible || !entry.dice.length ) {
        entries.push(entry);
        continue;
      }
      if ( entry.dice.length !== 1 || !DIE_SIZES.includes(entry.dice[0]) ) return fail("INVALID_STRESS_RATING");
      const next = stepDie(entry.dice[0], -1);
      entries.push({ ...entry, dice: next.removed ? [] : [next.size] });
      changed = true;
    }
    if ( changed ) traits[set.id] = { entries };
  }
  return ok(traits);
}
