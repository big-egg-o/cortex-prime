/**
 * Quench batch "cortex-prime.builder": assembling a dice pool by hand (Step 3.7; Decisions
 * ADR-012, ADR-015; Dice & Pools rules 2-7, DP-04, DP-04b).
 * @module tests/quench/builder
 */

import PoolBuilder from "../../module/apps/pool-builder.mjs";

const FLAG_SCOPE = "cortex-prime";
const FLAG_KEY = "pool";

/**
 * Register the batch with Quench.
 * @param {object} quench
 */
export function registerBuilderBatch(quench) {
  quench.registerBatch(
    "cortex-prime.builder",
    ({ describe, it, assert, afterEach }) => {
      /** @type {PoolBuilder[]} */
      let apps = [];
      /** @type {ChatMessage[]} */
      let messages = [];

      afterEach(async () => {
        for ( const app of apps ) app.close();
        apps = [];
        for ( const message of messages ) await message.delete();
        messages = [];
        await game.user.unsetFlag(FLAG_SCOPE, FLAG_KEY);
      });

      /** @returns {Promise<PoolBuilder>} a rendered builder, tracked for cleanup */
      async function openBuilder() {
        const app = new PoolBuilder();
        apps.push(app);
        await app.render({ force: true });
        return app;
      }

      describe("building a pool by hand", () => {
        it("builds d8 d8 d10 d6 from two sources, doubles one, and steps the d10 up twice " +
          "to d12 plus a d6, checking the stored flag after every change", async () => {
          const app = await openBuilder();

          await app.addDie(8, "Source A");
          let stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 1);
          assert.equal(stored[0].size, 8);
          assert.equal(stored[0].source.label, "Source A");

          await app.addDie(8, "Source A");
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 2);
          assert.equal(stored[1].size, 8);
          assert.equal(stored[1].source.label, "Source A");

          await app.addDie(10, "Source B");
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 3);
          assert.equal(stored[2].size, 10);
          assert.equal(stored[2].source.label, "Source B");

          await app.addDie(6, "Source B");
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 4);
          assert.equal(stored[3].size, 6);
          assert.equal(stored[3].source.label, "Source B");

          const firstEightId = stored[0].id;
          const tenId = stored[2].id;

          await app.doubleDie(firstEightId);
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 5, "doubling adds one die");
          const doubled = stored.find(d => d.origin === "doubled");
          assert.isDefined(doubled, "a doubled die should be stored");
          assert.equal(doubled.size, 8);
          assert.equal(doubled.source.label, "Source A");

          await app.stepDie(tenId, 1); // d10 -> d12, still within the ladder
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 5, "stepping within the ladder adds no die");
          assert.equal(stored.find(d => d.id === tenId).size, 12);

          await app.stepDie(tenId, 1); // d12 stepped again: overflow d6 (rule 4, DP-04b)
          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          assert.lengthOf(stored, 6, "a step past d12 adds an overflow d6");
          assert.equal(stored.find(d => d.id === tenId).size, 12);
          const overflow = stored.find(d => d.origin === "overflow");
          assert.isDefined(overflow, "an overflow die should be stored");
          assert.equal(overflow.size, 6);
          assert.equal(overflow.source.label, "Source B", "the overflow die carries its source");
        });

        it("keeps the pool across a reopen (a fresh builder instance)", async () => {
          const first = await openBuilder();
          await first.addDie(8, "Source A");
          await first.addDie(6, "Source A");
          first.close();

          const second = await openBuilder();
          assert.lengthOf(second.pool, 2);
          assert.sameMembers(second.pool.map(d => d.size), [8, 6]);
        });

        it("rolls the pool with fixed results and posts it, then empties the pool (DP-PT1)", async () => {
          const app = await openBuilder();
          await app.addDie(8, "Source A");
          await app.addDie(6, "Source A");
          const pool = foundry.utils.deepClone(app.pool);

          const message = await app.rollPool([5, 3]);
          messages.push(message);

          assert.equal(message.type, "poolRoll");
          const fields = d => [d.id, d.size, d.origin, d.source.kind, d.source.label];
          assert.deepEqual(message.system.toObject().pool.map(fields), pool.map(fields));
          assert.equal(message.system.rolled[0].result, 5);
          assert.equal(message.system.rolled[1].result, 3);
          assert.deepEqual(app.pool, [], "the next roll starts from an empty pool");
          assert.deepEqual(game.user.getFlag(FLAG_SCOPE, FLAG_KEY), []);
          // A pool of dice from no trait posts no warnings (ADR-029, RQ-030).
          assert.deepEqual(message.system.toObject().warnings, []);
          assert.deepEqual(message.system.toObject().unpricedTraits, []);
        });

        it("keeps every id unique through remove, add, double and a d12 step-up overflow, " +
          "also after reopening from the stored flag", async () => {
          const app = await openBuilder();

          await app.addDie(8, "Source A");
          await app.addDie(6, "Source A");
          await app.addDie(10, "Source B");
          let stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          const [eightId, sixId, tenId] = stored.map(d => d.id);

          await app.removeDie(eightId);
          await app.addDie(4, "Source C");
          await app.doubleDie(sixId);
          await app.stepDie(tenId, 1); // d10 -> d12, still within the ladder
          await app.stepDie(tenId, 1); // d12 stepped again: overflow d6

          stored = game.user.getFlag(FLAG_SCOPE, FLAG_KEY);
          const ids = stored.map(d => d.id);
          assert.lengthOf(new Set(ids), ids.length, "every die id should be unique");

          app.close();
          const reopened = await openBuilder();
          const reopenedIds = reopened.pool.map(d => d.id);
          assert.lengthOf(new Set(reopenedIds), reopenedIds.length, "ids stay unique after reopening");
          assert.deepEqual(reopenedIds, ids, "reopening from the flag should not change ids");
        });

        it("renders core form layout inside .window-content: a fieldset per source, a row per die, " +
          "a form footer with Roll", async () => {
          const app = await openBuilder();
          const content = app.element.querySelector(".window-content");
          assert.isTrue(content.classList.contains("standard-form"), "standard-form goes on window-content");
          assert.isNotNull(content.querySelector(".hint"), "an empty pool shows a hint");
          assert.isTrue(content.querySelector('.form-footer [data-action="rollPool"]').disabled);

          await app.addDie(8, "Source A");
          await app.addDie(6, "Source A");
          await app.addDie(10, "Source B");

          const fieldsets = content.querySelectorAll("fieldset.cp-source");
          assert.deepEqual([...fieldsets].map(f => f.querySelector("legend").textContent.trim()), ["Source A", "Source B"]);
          assert.lengthOf(fieldsets[0].querySelectorAll(".form-group.cp-die-row"), 2);
          const firstRow = fieldsets[0].querySelector(".cp-die-row");
          assert.isNotNull(firstRow.querySelector("i.fa-dice-d8"));
          assert.deepEqual([...firstRow.querySelectorAll("button[data-action]")].map(b => b.dataset.action),
            ["stepDie", "stepDie", "doubleDie", "removeDie"]);
          assert.isFalse(content.querySelector('.form-footer [data-action="rollPool"]').disabled);
          assert.isAtMost(content.scrollWidth, content.clientWidth, "nothing overflows sideways");
        });

        it("scrolls large pools inside the builder and keeps Roll visible", async () => {
          const app = await openBuilder();
          for ( const size of [4, 6, 8, 10, 12] ) await app.addDie(size, `Source d${size}`);
          app.setPosition({ height: 400 });
          const body = app.element.querySelector(".cp-builder-body");
          const footer = app.element.querySelector(".form-footer");
          assert.isAbove(body.scrollHeight, body.clientHeight);
          assert.isAtMost(footer.getBoundingClientRect().bottom, app.element.getBoundingClientRect().bottom);
          body.scrollTop = body.scrollHeight;
          assert.isAbove(body.scrollTop, 0);
        });

        it("keeps a pending die and difficulty choice when the builder refreshes", async () => {
          const app = await openBuilder();
          const field = name => app.element.querySelector(`[name="${name}"]`);
          field("size").value = "10";
          field("label").value = "Dust-blinded";
          field("difficultyLevel").value = "hard";
          await app.addDie(6, "Another source");
          assert.equal(field("size").value, "10");
          assert.equal(field("label").value, "Dust-blinded");
          assert.equal(field("difficultyLevel").value, "hard");
          await app.setDifficulty("hard");
          await app.setDifficulty("easy");
          assert.equal(field("difficultyLevel").value, "easy", "a submitted choice follows the stored dice");
        });

        it("a pool with no character's trait speaks as the rolling user, not the user's character (#100)", async () => {
          const actor = await Actor.implementation.create({ name: "[Quench] builder speaker", type: "pc" });
          const character = game.user.character?.id ?? null;
          try {
            // An assigned character is what ChatMessage.getSpeaker() falls back on, like a selected token.
            await game.user.update({ character: actor.id });
            const app = await openBuilder();
            await app.addDie(8, "Difficulty");
            await app.addDie(8, "Difficulty");

            const message = await app.rollPool([4, 6]);
            messages.push(message);

            assert.isNull(message.speaker.actor, "no actor speaks for a pool without traits");
            assert.isNull(message.speaker.token);
            assert.equal(message.speaker.alias, game.user.name);
          }
          finally {
            await game.user.update({ character });
            await actor.delete();
          }
        });

        it("can't roll an empty pool", async () => {
          const app = await openBuilder();
          assert.lengthOf(app.pool, 0);

          const before = game.messages.size;
          const result = await app.rollPool();

          assert.isUndefined(result);
          assert.equal(game.messages.size, before, "nothing should be posted");
        });
      });
    },
    { displayName: "Cortex Prime: builder" }
  );
}
