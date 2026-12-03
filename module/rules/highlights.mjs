/** Highlighting Other Traits (MOD), Handbook p. 50 and ADR-060. */
import { actorLayout } from "./actor-layout.mjs";
import { stepDie } from "./dice.mjs";
import { modEnabled } from "./mods.mjs";
import { ok, fail } from "./result.mjs";
import { DIE_SIZES } from "./types.mjs";

/** The visible targets on a PC. Fixed targets keep their definition id even before an entry exists. */
export function highlightGroups(config, system, sourceId) {
  if ( !modEnabled(config, "highlightTraits") ) return [];
  const visible = actorLayout("pc", system, config)?.traitSetIds ?? [];
  if ( !visible.includes(sourceId) || !config.traitSets.some(s => s.id === sourceId && s.role === "distinctions") ) return [];
  const groups = [];
  for ( const set of config.traitSets ) {
    if ( set.features?.stress || set.features?.trauma || set.id === sourceId || !set.hasDice || !visible.includes(set.id) ) continue;
    const entries = system.traits[set.id]?.entries ?? [];
    const fixed = set.list === "fixed";
    const choices = [];
    for ( const trait of fixed ? set.traits : entries ) {
      const entry = fixed ? entries.find(e => e.defId === trait.id) : trait;
      const dice = entry?.dice ?? [];
      const die = dice[0] ?? set.fallbackDie ?? set.startingRating;
      if ( dice.length > 1 || !DIE_SIZES.includes(die) ) continue;
      choices.push({ id: trait.id, name: trait.name, die, entry });
    }
    if ( choices.length >= 2 ) groups.push({ id: set.id, name: set.name, choices });
  }
  return groups;
}

/**
 * Save a pair, or apply the saved pair when called with makeId. Resolve both targets against
 * current data first. Return a single update for the distinction and any stepped ratings.
 */
export function changeHighlights(config, system, sourceId, entryId, selection, makeId) {
  const sources = system.traits[sourceId]?.entries ?? [];
  const source = sources.find(e => e.id === entryId);
  if ( !source || source.highlightsApplied ) return fail("HIGHLIGHTS_UNAVAILABLE");
  const pair = makeId ? source.highlights : selection;
  const group = highlightGroups(config, system, sourceId).find(g => g.id === pair?.setId);
  const ids = pair?.traitIds;
  if ( !group || !Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] ) return fail("INVALID_HIGHLIGHTS");
  const targets = ids.map(id => group.choices.find(t => t.id === id));
  if ( targets.some(t => !t) ) return fail("INVALID_HIGHLIGHTS");

  const patch = makeId ? { highlightsApplied: true } : { highlights: { setId: group.id, traitIds: [...ids] } };
  const traits = { [sourceId]: { entries: sources.map(e => e === source ? { ...e, ...patch } : e) } };
  const skipped = [];
  if ( makeId ) {
    const entries = [...(system.traits[group.id]?.entries ?? [])];
    for ( const target of targets ) {
      const step = stepDie(target.die, 1);
      if ( step.beyond ) {
        skipped.push(target.name);
        continue;
      }
      const dice = [step.size];
      if ( target.entry ) entries[entries.indexOf(target.entry)] = { ...target.entry, dice };
      else entries.push({ id: makeId(), defId: target.id, name: target.name, dice });
    }
    if ( skipped.length < targets.length ) traits[group.id] = { entries };
  }
  return ok({ traits, skipped });
}
