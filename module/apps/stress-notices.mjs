/**
 * The notices the GM sees after stress is taken, from a sheet or a card's consequence (Stress,
 * MOD, pp. 39–41; RQ-075 for extras, mobs and bosses).
 * @module apps/stress-notices
 */

/**
 * Shows what stress did to a character, if anything beyond a new rating.
 * @param {string} name - the character's name
 * @param {{outOfGame?: boolean, toTrauma?: boolean, trauma?: number|null, stressedOut?: boolean,
 *   takenOut?: boolean, lostDie?: number, defeated?: boolean, threat?: string}} outcome - from takeStressChanges
 */
export function notifyStressOutcome(name, outcome) {
  const i18n = game.i18n;
  const warn = (key, data = {}) => ui.notifications.warn(i18n.format(`CORTEX.Sheet.Stress.${key}`, { name, ...data }));
  if ( outcome.lostDie ) {
    if ( outcome.defeated ) warn(outcome.threat === "boss" ? "BossDefeated" : "MobTakenOut", { die: outcome.lostDie });
    else warn("LostDie", { die: outcome.lostDie });
  }
  else if ( outcome.outOfGame ) warn("NowOutOfGame");
  else if ( outcome.toTrauma ) warn("ToTrauma", { die: outcome.trauma });
  else if ( outcome.takenOut ) warn("ExtraNowTakenOut");
  else if ( outcome.stressedOut ) warn("NowStressedOut");
}
