/**
 * Quench batch "cortex-prime.taken-out": a character taken out is marked defeated in the combat
 * tracker and gets Foundry's defeated status, and coming back clears both (issue #102). Every
 * actor, scene and combat the batch creates carries a test flag and is deleted after each test;
 * the world's game configuration is put back afterwards.
 * @module tests/quench/taken-out
 */

import { GAME_CONFIG_SETTING, getGameConfig } from "../../module/config/settings.mjs";
import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import { defaultGameConfig } from "../../module/rules/index.mjs";

const SYSTEM_ID = "cortex-prime";
const TEST_FLAG = "quenchTakenOut";
const PREFIX = "[Quench Taken Out]";
const flags = { [SYSTEM_ID]: { [TEST_FLAG]: true } };

/** How long a test waits for the GM's marks, written after the update that caused them. */
const WAIT_MS = 3000;

/** @returns {Promise<void>} resolves when check() holds, or rejects after WAIT_MS */
async function waitFor(check, what) {
  const until = Date.now() + WAIT_MS;
  while ( !check() ) {
    if ( Date.now() > until ) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

/** Deletes this batch's combats, scenes and actors. */
async function cleanUp() {
  for ( const combat of game.combats.filter(c => c.getFlag(SYSTEM_ID, TEST_FLAG)) ) await combat.delete();
  for ( const scene of game.scenes.filter(s => s.getFlag(SYSTEM_ID, TEST_FLAG)) ) await scene.delete();
  for ( const actor of game.actors.filter(a => a.getFlag(SYSTEM_ID, TEST_FLAG)) ) await actor.delete();
}

/** @returns {boolean} whether the actor carries Foundry's defeated status */
function hasDefeatedStatus(actor) {
  return actor.statuses.has(CONFIG.specialStatusEffects.DEFEATED);
}

/**
 * A combat on a new scene with one combatant for a token of the actor.
 * @param {Actor} actor
 * @param {boolean} [actorLink] - whether the token is linked to the actor
 * @returns {Promise<Combatant>}
 */
async function inCombat(actor, actorLink = true) {
  const scene = await getDocumentClass("Scene").create({ name: `${PREFIX} Arena`, flags });
  const token = await actor.getTokenDocument({ x: 100, y: 100, actorLink });
  const [placed] = await scene.createEmbeddedDocuments("Token", [token.toObject()]);
  const combat = await getDocumentClass("Combat").create({ scene: scene.id, flags });
  const [combatant] = await combat.createEmbeddedDocuments("Combatant", [{ sceneId: scene.id, tokenId: placed.id, actorId: actor.id }]);
  return combatant;
}

/**
 * Register the batch with Quench.
 * @param {object} quench
 */
export function registerTakenOutBatch(quench) {
  quench.registerBatch(
    "cortex-prime.taken-out",
    ({ describe, it, assert, before, after, afterEach }) => {
      let storedConfig;
      let config;
      let stress;

      before(async () => {
        storedConfig = getGameConfig();
        await cleanUp();
        let index = 0;
        const makeId = () => `cpQuenchOut${String(++index).padStart(5, "0")}`;
        config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", makeId);
        stress = config.traitSets.at(-1);
        await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
      });
      after(async () => {
        if ( storedConfig ) await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, storedConfig);
      });
      afterEach(cleanUp);

      /** @returns {object[]} the PC's Fatigue entries at the given die, stressed out or not */
      const fatigue = (die, takenOut = false) => [
        { id: "cpQuenchFatigue1", defId: stress.traits[0].id, dice: [die], ...(takenOut ? { takenOut: true } : {}) }
      ];

      describe("a stressed-out PC (Stress, MOD, p. 40)", () => {
        it("is marked defeated in the combat and on its token, and back for a new scene clears both", async () => {
          const actor = await Actor.implementation.create({
            name: `${PREFIX} Rex`, type: "pc", flags, system: { traits: { [stress.id]: { entries: fatigue(10) } } }
          });
          const combatant = await inCombat(actor);
          assert.isFalse(combatant.isDefeated);

          await actor.update({ [`system.traits.${stress.id}.entries`]: fatigue(12, true) });
          await waitFor(() => combatant.defeated && hasDefeatedStatus(actor), "the defeated mark");

          await actor.update({ [`system.traits.${stress.id}.entries`]: fatigue(12) });
          await waitFor(() => !combatant.defeated && !hasDefeatedStatus(actor), "the mark to clear");
        });

        it("leaves a GM's own toggle alone while the state doesn't change", async () => {
          const actor = await Actor.implementation.create({
            name: `${PREFIX} Vex`, type: "pc", flags, system: { traits: { [stress.id]: { entries: fatigue(6) } } }
          });
          const combatant = await inCombat(actor);
          await combatant.update({ defeated: true });
          await actor.update({ [`system.traits.${stress.id}.entries`]: fatigue(8) });
          await new Promise(resolve => setTimeout(resolve, 200));
          assert.isTrue(combatant.defeated, "a change that takes no one out keeps the GM's mark");
        });
      });

      describe("a mob losing its last die (p. 117; RQ-075)", () => {
        it("is marked defeated", async () => {
          const actor = await Actor.implementation.create({
            name: `${PREFIX} Goons`, type: "gmc", flags,
            system: {
              blocks: ["mob"], mobTraitId: "cpQuenchMobTrait",
              freeTraits: [{ id: "cpQuenchMobTrait", name: "Goons", dice: [6] }]
            }
          });
          const combatant = await inCombat(actor);
          await actor.update({ "system.freeTraits": [{ id: "cpQuenchMobTrait", name: "Goons", dice: [] }] });
          await waitFor(() => combatant.defeated && hasDefeatedStatus(actor), "the defeated mark");
        });

        it("on an unlinked token marks the token's own actor and leaves the base actor alone", async () => {
          const actor = await Actor.implementation.create({
            name: `${PREFIX} Thugs`, type: "gmc", flags,
            system: {
              blocks: ["mob"], mobTraitId: "cpQuenchMobTrait",
              freeTraits: [{ id: "cpQuenchMobTrait", name: "Thugs", dice: [6] }]
            }
          });
          const combatant = await inCombat(actor, false);
          const synthetic = combatant.token.actor;
          assert.notStrictEqual(synthetic, actor, "the token has its own actor");
          await synthetic.update({ "system.freeTraits": [{ id: "cpQuenchMobTrait", name: "Thugs", dice: [] }] });
          await waitFor(() => combatant.defeated && hasDefeatedStatus(combatant.token.actor), "the defeated mark");
          assert.isFalse(hasDefeatedStatus(actor), "the base actor isn't marked");
        });
      });
    },
    { displayName: "Cortex Prime: taken out" }
  );
}
