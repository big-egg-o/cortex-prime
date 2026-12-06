/**
 * Quench batch "cortex-prime.retire-character": retiring the classic "character" Actor type. The
 * create dialog no longer offers it, and retireClassicCharacters turns stored characters into PCs
 * or GMCs in place: world actors, an unlinked token's actor through its base, and actors in a
 * world compendium. Every actor, scene and compendium the batch creates carries a test flag or
 * name and is deleted afterwards; only flagged actors are converted, so a world's own characters
 * are left to the ready hook. The batch stores the ADR-036 defaults as the world's game
 * configuration while it runs and puts the stored one back afterwards.
 * @module tests/quench/retire-character
 */

import { GAME_CONFIG_SETTING, getGameConfig } from "../../module/config/settings.mjs";
import { retireClassicCharacters } from "../../module/documents/actor.mjs";
import { blocksFromCharacter, DEFAULT_PC_KIND } from "../../module/rules/actor-layout.mjs";
import { defaultGameConfig } from "../../module/rules/index.mjs";

const SYSTEM_ID = "cortex-prime";
const FLAG_KEY = "quenchRetireCharacter";
const PACK_LABEL = "Quench retire character";
const MOB_KIND = "cpKindMob0000000";

/** @returns {boolean} whether a document carries this batch's flag */
const flagged = doc => doc.getFlag?.(SYSTEM_ID, FLAG_KEY) === true;

/** @returns {string} a new 16-character id */
function newId() {
  return foundry.utils.randomID();
}

/** @returns {object} plain stored data */
function plain(data) {
  return JSON.parse(JSON.stringify(data));
}

/** @returns {object} a classic character's system data of a kind, with a trait and a free trait */
function classicSystem(kindId) {
  const set = defaultGameConfig().traitSets[0].id;
  return {
    kindId,
    traits: { [set]: { shutDown: false, sfx: [], entries: [{ id: newId(), defId: null, name: "Bold", dice: [8] }] } },
    freeTraits: [{ id: newId(), name: "Old map", dice: [6] }]
  };
}

/** @returns {Promise<Actor>} a flagged classic character */
function createClassic(name, kindId, data = {}) {
  return Actor.implementation.create({
    name: `[Quench] ${name}`, type: "character", system: classicSystem(kindId),
    flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }, ...data
  });
}

/** @returns {CompendiumCollection|undefined} the batch's world compendium, if one is left */
function testPack() {
  return game.packs.find(p => p.metadata.label === PACK_LABEL);
}

/** Deletes what this batch created, including what an interrupted run left behind. */
async function cleanUp() {
  const sceneIds = game.scenes.filter(flagged).map(s => s.id);
  if ( sceneIds.length ) await getDocumentClass("Scene").deleteDocuments(sceneIds);
  const actorIds = game.actors.filter(flagged).map(a => a.id);
  if ( actorIds.length ) await Actor.implementation.deleteDocuments(actorIds);
  await testPack()?.deleteCompendium();
}

/**
 * Register the batch with Quench.
 * @param {object} quench
 */
export function registerRetireCharacterBatch(quench) {
  quench.registerBatch(
    "cortex-prime.retire-character",
    ({ describe, it, assert, before, after, afterEach }) => {
      let storedConfig;
      before(async () => {
        storedConfig = getGameConfig();
        await cleanUp();
        await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, defaultGameConfig());
      });
      after(async () => {
        if ( storedConfig ) await game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, storedConfig);
      });
      afterEach(cleanUp);

      describe("retiring the classic character", () => {
        it("is still registered, so stored characters load, but the create dialog doesn't offer it", async () => {
          assert.include(game.documentTypes.Actor, "character");
          const before = new Set(foundry.applications.instances.keys());
          const closed = Actor.implementation.createDialog();
          let dialog;
          for ( let i = 0; (i < 50) && !dialog; i++ ) {
            await new Promise(resolve => setTimeout(resolve, 20));
            dialog = [...foundry.applications.instances.values()].find(app => !before.has(app.id)
              && app.rendered && app.element?.querySelector("select[name=type]"));
          }
          assert.isOk(dialog, "the create dialog opened");
          const offered = [...dialog.element.querySelectorAll("select[name=type] option")].map(o => o.value);
          await dialog.close();
          await closed;
          assert.includeMembers(offered, ["pc", "gmc"]);
          assert.notInclude(offered, "character");
        });

        it("turns a character of the PC kind into a PC and others into GMCs, keeping ids, names and traits", async () => {
          const pc = await createClassic("classic PC", DEFAULT_PC_KIND);
          const mob = await createClassic("classic mob", MOB_KIND);
          const loose = await createClassic("classic without a kind", null);
          const sources = new Map([pc, mob, loose].map(a => [a.id, plain(a.system.toObject())]));
          const result = await retireClassicCharacters({ filter: flagged, packs: false });
          assert.deepEqual(result, { converted: 3, failed: 0 });

          const stored = id => game.actors.get(id);
          assert.equal(stored(pc.id).type, "pc");
          assert.equal(stored(pc.id).name, "[Quench] classic PC");
          assert.deepInclude(plain(stored(pc.id).system.toObject()), sources.get(pc.id));
          assert.equal(stored(pc.id).system.plotPoints, 0);
          for ( const actor of [mob, loose] ) {
            const source = sources.get(actor.id);
            const now = stored(actor.id);
            assert.equal(now.type, "gmc");
            assert.deepInclude(plain(now.system.toObject()), { ...source, blocks: blocksFromCharacter(source, getGameConfig()) });
          }
          assert.deepEqual(await retireClassicCharacters({ filter: flagged, packs: false }), { converted: 0, failed: 0 },
            "a second run finds nothing left");
        });

        it("an unlinked token's actor follows its converted base and keeps its own changes", async () => {
          const base = await createClassic("token base", MOB_KIND, { prototypeToken: { actorLink: false } });
          const scene = await getDocumentClass("Scene").create({
            name: "[Quench] retire character", flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const tokenData = (await base.getTokenDocument({ x: 0, y: 0 })).toObject();
          const [token] = await scene.createEmbeddedDocuments("Token", [tokenData]);
          const own = { id: newId(), name: "Only this token", dice: [10] };
          await token.actor.update({ "system.freeTraits": [own] });

          await retireClassicCharacters({ filter: flagged, packs: false });
          assert.equal(game.actors.get(base.id).type, "gmc");
          assert.equal(token.actor.type, "gmc");
          assert.deepEqual(plain(token.actor.system.freeTraits), [own]);
          const rebuilt = getDocumentClass("ActorDelta").applyDelta(token.delta, game.actors.get(base.id));
          assert.equal(rebuilt.type, "gmc");
          assert.deepEqual(plain(rebuilt.system.toObject().freeTraits), [own]);
        });

        it("converts a character in a world compendium", async () => {
          const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
            label: PACK_LABEL, type: "Actor"
          });
          const [stored] = await Actor.implementation.createDocuments([{
            _id: newId(), name: "[Quench] packed", type: "character", system: classicSystem(DEFAULT_PC_KIND)
          }], { pack: pack.collection, keepId: true });
          const result = await retireClassicCharacters({ filter: actor => actor.pack === pack.collection });
          assert.deepEqual(result, { converted: 1, failed: 0 });
          const now = await pack.getDocument(stored.id);
          assert.equal(now.type, "pc");
        });
      });
    },
    { displayName: "Cortex Prime: retiring the classic character" }
  );
}
