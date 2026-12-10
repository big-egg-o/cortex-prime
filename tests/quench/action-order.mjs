/**
 * Quench batch "cortex-prime.action-order": the combat tracker runs Action Order instead of
 * initiative (Handbook p. 98; RQ-078; issue #99). Every actor, scene and combat the batch creates
 * carries a test flag and is deleted after each test.
 * @module tests/quench/action-order
 */

import { actionOrderChoices, handOffTurn, hasActed } from "../../module/combat/action-order.mjs";

const SYSTEM_ID = "cortex-prime";
const TEST_FLAG = "quenchActionOrder";
const PREFIX = "[Quench Order]";
const flags = { [SYSTEM_ID]: { [TEST_FLAG]: true } };

/** Deletes this batch's combats, scenes and actors. */
async function cleanUp() {
  for ( const combat of game.combats.filter(c => c.getFlag(SYSTEM_ID, TEST_FLAG)) ) await combat.delete();
  for ( const scene of game.scenes.filter(s => s.getFlag(SYSTEM_ID, TEST_FLAG)) ) await scene.delete();
  for ( const actor of game.actors.filter(a => a.getFlag(SYSTEM_ID, TEST_FLAG)) ) await actor.delete();
}

/**
 * A combat on a new scene with one combatant per name, in name order.
 * @returns {Promise<{combat: Combat, ids: Record<string, string>}>} the combat and its combatant ids by name
 */
async function combatOf(...names) {
  const scene = await getDocumentClass("Scene").create({ name: `${PREFIX} Arena`, flags });
  const tokens = [];
  for ( const [i, name] of names.entries() ) {
    const actor = await Actor.implementation.create({ name, type: "gmc", flags });
    tokens.push((await actor.getTokenDocument({ x: 100 * (i + 1), y: 100, actorLink: true })).toObject());
  }
  const placed = await scene.createEmbeddedDocuments("Token", tokens);
  const combat = await getDocumentClass("Combat").create({ scene: scene.id, flags });
  const combatants = await combat.createEmbeddedDocuments("Combatant",
    placed.map(token => ({ sceneId: scene.id, tokenId: token.id, actorId: token.actorId })));
  return { combat, ids: Object.fromEntries(combatants.map(c => [c.name, c.id])) };
}

/**
 * Register the batch with Quench.
 * @param {object} quench
 */
export function registerActionOrderBatch(quench) {
  quench.registerBatch(
    "cortex-prime.action-order",
    ({ describe, it, assert, before, afterEach }) => {
      before(cleanUp);
      afterEach(cleanUp);

      describe("the hand-off (p. 98)", () => {
        it("starts with no one acting, so the GM picks who goes first", async () => {
          const { combat, ids } = await combatOf("Ada", "Bo", "Cy");
          await combat.startCombat();
          assert.equal(combat.round, 1);
          assert.isNull(combat.turn);
          assert.sameMembers(actionOrderChoices(combat).ids, Object.values(ids));

          const result = await handOffTurn(combat, ids.Bo);
          assert.isTrue(result.ok);
          assert.equal(combat.combatant.id, ids.Bo);
        });

        it("hands the turn on, greys out who acted, and lets the last pick the next opener", async () => {
          const { combat, ids } = await combatOf("Ada", "Bo", "Cy");
          await combat.startCombat();
          await handOffTurn(combat, ids.Bo);
          await handOffTurn(combat, ids.Ada);
          assert.isTrue(hasActed(combat, combat.combatants.get(ids.Bo)));
          assert.deepEqual(actionOrderChoices(combat), { newRound: false, ids: [ids.Cy] });
          assert.deepEqual(await handOffTurn(combat, ids.Bo), { ok: false, code: "NOT_A_CHOICE" });

          await handOffTurn(combat, ids.Cy);
          const opener = actionOrderChoices(combat);
          assert.isTrue(opener.newRound);
          assert.sameMembers(opener.ids, Object.values(ids), "the last to act may pick themselves");

          await handOffTurn(combat, ids.Cy);
          assert.equal(combat.round, 2);
          assert.equal(combat.combatant.id, ids.Cy);
          for ( const combatant of combat.combatants ) assert.isFalse(hasActed(combat, combatant), combatant.name);
        });

        it("skips a defeated combatant", async () => {
          const { combat, ids } = await combatOf("Ada", "Bo", "Cy");
          await combat.combatants.get(ids.Cy).update({ defeated: true });
          await combat.startCombat();
          assert.notInclude(actionOrderChoices(combat).ids, ids.Cy);
          await handOffTurn(combat, ids.Ada);
          await handOffTurn(combat, ids.Bo);
          assert.isTrue(actionOrderChoices(combat).newRound);
        });
      });

      describe("no initiative", () => {
        it("rolls nothing", async () => {
          const { combat } = await combatOf("Ada", "Bo");
          await combat.rollAll();
          for ( const combatant of combat.combatants ) assert.isNull(combatant.initiative);
        });

        it("shows hand-off buttons and no roll controls in the tracker", async () => {
          const { combat, ids } = await combatOf("Ada", "Bo");
          await combat.activate();
          await combat.startCombat();
          await ui.combat.render({ force: true, combat });
          const element = ui.combat.element;
          assert.isNull(element.querySelector('[data-action="rollAll"], [data-action="rollNPC"], [data-action="rollInitiative"]'));
          assert.lengthOf(element.querySelectorAll('[data-action="handOff"]'), 2);

          await handOffTurn(combat, ids.Ada);
          await ui.combat.render({ force: true, combat });
          const buttons = [...ui.combat.element.querySelectorAll('[data-action="handOff"]')];
          assert.deepEqual(buttons.map(b => b.closest("[data-combatant-id]").dataset.combatantId), [ids.Bo]);
          assert.include(ui.combat.element.querySelector(".cp-order-status").textContent, "Ada");
        });
      });
    },
    { displayName: "Cortex Prime: Action Order" }
  );
}
