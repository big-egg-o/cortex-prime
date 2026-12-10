/**
 * Quench batch "cortex-prime.character-sheet": the ApplicationV2 character sheet (Roadmap M2,
 * first slice). It renders the sets of an actor's kind as the game configuration names them, and
 * an edited rating is saved through Actor#update and is there when the sheet is opened again. A
 * rating its set doesn't allow is refused before anything is written (ADR-037 point 3). Every
 * actor and scene it creates carries a test flag and is deleted after each test, with its sheets
 * closed; those left behind by an interrupted run are deleted before the batch. The batch stores the
 * ADR-036 defaults as the world's game configuration while it runs, changes it where a test needs
 * a set of its own, and puts the stored configuration back afterwards.
 * @module tests/quench/character-sheet
 */

import { addHarmTrack } from "../../module/config/game-config-draft.mjs";
import CharacterSheet from "../../module/apps/character-sheet.mjs";
import { GAME_CONFIG_SETTING, getGameConfig } from "../../module/config/settings.mjs";
import { defaultGameConfig, traitSetById } from "../../module/rules/index.mjs";
import { LEGACY_MOB_KIND } from "../../module/rules/actor-layout.mjs";

// Ids from the ADR-036 defaults, which the batch stores as the world's configuration while it runs.
const PC_KIND = "cpKindPlayerChar";
const MOB_KIND = LEGACY_MOB_KIND.id;
const MINOR_GMC_KIND = "cpKindMinorGmc00";
const DISTINCTIONS = "cpSetDistinction";
const ATTRIBUTES = "cpSetAttributes0";
const SKILLS = "cpSetSkills00000";
const MOB_TRAIT = "cpSetMobTrait000";
const PHYSICAL = "cpAttrPhysical00";
const SOCIAL = "cpAttrSocial0000";

const SYSTEM_ID = "cortex-prime";
const FLAG_KEY = "quenchCharacterSheet";

/** How long a test waits for a render or an update it caused. */
const WAIT_MS = 5000;

/** @returns {string} a new id in Foundry's 16-character format */
function newId() {
  return foundry.utils.randomID();
}

/** @returns {Actor[]} the actors this batch created, including ones left by an interrupted run */
function testActors() {
  return game.actors.filter(a => a.getFlag(SYSTEM_ID, FLAG_KEY));
}

/** @returns {Scene[]} the scenes this batch created, including ones left by an interrupted run */
function testScenes() {
  return game.scenes.filter(s => s.getFlag(SYSTEM_ID, FLAG_KEY));
}

/**
 * Closes the sheets of this batch's actors and tokens, and deletes its scenes and actors. The batch
 * closes windows without their closing animation: a page in the background never finishes one, so
 * each close would wait a full second and a test or hook could pass Mocha's two-second limit.
 */
async function cleanUp() {
  const tokenActors = testScenes().flatMap(scene => scene.tokens.map(token => token.actor)).filter(Boolean);
  for ( const actor of [...tokenActors, ...testActors()] ) {
    for ( const app of Object.values(actor.apps) ) await app.close({ animate: false });
  }
  const sceneIds = testScenes().map(s => s.id);
  if ( sceneIds.length ) await getDocumentClass("Scene").deleteDocuments(sceneIds);
  const ids = testActors().map(a => a.id);
  if ( ids.length ) await Actor.implementation.deleteDocuments(ids);
}

/**
 * Creates a flagged test character.
 * @param {object} system
 * @param {string} [name]
 * @param {object} [data] - further actor data, such as a prototype token
 * @returns {Promise<Actor>}
 */
function createCharacter(system, name = "sheet", data = {}) {
  return Actor.implementation.create({
    ...data, name: `[Quench] ${name}`, type: "character", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
  });
}

/** @returns {Promise<void>} stores a game configuration as the world's */
function storeConfig(config) {
  return game.settings.set(SYSTEM_ID, GAME_CONFIG_SETTING, config);
}

/**
 * Stores the defaults plus the Mob kind earlier defaults had, as a world that stored them keeps it.
 * @returns {Promise<void>}
 */
function storeConfigWithMobKind() {
  const config = defaultGameConfig();
  config.actorKinds.push({ ...LEGACY_MOB_KIND, traitSetIds: [...LEGACY_MOB_KIND.traitSetIds] });
  return storeConfig(config);
}

/** @returns {object} the stored system data of a character, as plain data */
function storedSystem(actor) {
  return JSON.parse(JSON.stringify(game.actors.get(actor.id).system.toObject()));
}

/**
 * Waits for the next render of a sheet that happens after this call, for renders the sheet
 * starts itself (after an update, a refusal or a configuration change).
 * @param {CharacterSheet} sheet
 * @returns {Promise<void>} rejects after WAIT_MS
 */
function nextRender(sheet) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      Hooks.off("renderCharacterSheet", id);
      reject(new Error("the sheet didn't render again"));
    }, WAIT_MS);
    const id = Hooks.on("renderCharacterSheet", app => {
      if ( app !== sheet ) return;
      clearTimeout(timer);
      Hooks.off("renderCharacterSheet", id);
      resolve();
    });
  });
}

/**
 * Lets a render that an update has just started finish: Foundry renders a document's sheets
 * after the update hook, so a test that reads the sheet right after the hook waits for it.
 * @param {CharacterSheet} sheet
 * @returns {Promise<void>}
 */
async function nextRenderOrNow(sheet) {
  await Promise.race([nextRender(sheet).catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
}

/**
 * Clicks a control on the sheet and waits for the actor's update and then a render after it. A
 * render that lands before the update (say, from a status effect another hook toggled) doesn't count.
 * @param {foundry.applications.api.ApplicationV2} sheet
 * @param {Actor} actor
 * @param {string} selector
 * @returns {Promise<void>}
 */
async function clickAndSettle(sheet, actor, selector) {
  const updated = nextUpdate(actor);
  sheet.element.querySelector(selector).click();
  await updated;
  await nextRenderOrNow(sheet);
}

/**
 * Waits for the next stored update of an actor.
 * @param {Actor} actor
 * @returns {Promise<object>} the update's changes; rejects after WAIT_MS
 */
function nextUpdate(actor) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      Hooks.off("updateActor", id);
      reject(new Error("the actor wasn't updated"));
    }, WAIT_MS);
    const id = Hooks.on("updateActor", (doc, changes) => {
      if ( doc.id !== actor.id ) return;
      clearTimeout(timer);
      Hooks.off("updateActor", id);
      resolve(changes);
    });
  });
}

/**
 * Runs something and collects the error notifications it shows instead of showing them.
 * @param {() => Promise<unknown>} run
 * @returns {Promise<string[]>}
 */
async function errorsShownBy(run) {
  const shown = [];
  const showError = ui.notifications.error;
  ui.notifications.error = message => shown.push(String(message));
  try {
    await run();
  }
  finally {
    ui.notifications.error = showError;
  }
  return shown;
}

/** @returns {Promise<CharacterSheet>} the actor's sheet, rendered */
async function openSheet(actor) {
  const sheet = actor.sheet;
  await sheet.render({ force: true });
  return sheet;
}

/** @returns {string[]} the set names a rendered sheet shows, in order */
function setNames(sheet) {
  return [...sheet.element.querySelectorAll("fieldset.cp-trait-set > legend .cp-set-name")].map(el => el.textContent.trim());
}

/** @returns {HTMLSelectElement|null} the input of one die of a trait's rating */
function dieInput(sheet, setId, entryId, index) {
  return sheet.element.querySelector(`select[name="ratings.${setId}.${entryId}.${index}"]`);
}

/** @returns {HTMLElement|null} a trait's row, found by its label */
function traitRow(sheet, setId, label) {
  return [...sheet.element.querySelectorAll(`fieldset[data-set-id="${setId}"] .cp-trait`)]
    .find(row => row.querySelector("label")?.textContent.trim() === label) ?? null;
}

/**
 * A player character with Physical d8, a Social entry holding a challenged statement, an SFX and
 * a shut-down reason, an entry whose definition doesn't exist (TS-E03) and one distinction.
 * @returns {{system: object, physical: string, social: string, orphan: string, distinction: string}}
 */
function pcSystem() {
  const physical = newId();
  const social = newId();
  const orphan = newId();
  const distinction = newId();
  const system = {
    kindId: PC_KIND,
    traits: {
      [DISTINCTIONS]: { shutDown: false, sfx: [], entries: [
        { id: distinction, defId: null, name: "Cult Survivor", dice: [8], description: "Saw too much", sfx: [] }
      ] },
      [ATTRIBUTES]: { shutDown: false, sfx: [], entries: [
        { id: physical, defId: PHYSICAL, name: "Physical", dice: [8], sfx: [] },
        { id: orphan, defId: newId(), name: "Gone", dice: [6], sfx: [] },
        { id: social, defId: SOCIAL, name: "Social", dice: [6], statement: "I trust no one", challenged: true,
          preChallengeDice: [8], sfx: [{ text: "Hard to fool", unlocked: true }], shutDown: { reason: "manual" } }
      ] }
    }
  };
  return { system, physical, social, orphan, distinction };
}

/**
 * Register the batch with Quench.
 * @param {object} quench
 */
export function registerCharacterSheetBatch(quench) {
  quench.registerBatch(
    "cortex-prime.character-sheet",
    ({ describe, it, assert, before, after, afterEach }) => {
      let storedConfig;

      describe("Native sheets and reversible copies", () => {
        it("SA-03: switching to statements hides the PC distinctions section and restores its entries", async () => {
          const config = defaultGameConfig();
          config.traitSets[0].name = "Callings";
          config.traitSets[1].features.statements = true;
          await storeConfig(config);
          const { system } = pcSystem();
          system.traits[ATTRIBUTES].entries[0].statement = "I stand my ground.";
          const actor = await Actor.implementation.create({
            name: "[Quench] Statement layout", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const before = actor.system.toObject();
          const sheet = await openSheet(actor);
          for ( const enabled of [true, false] ) {
            config.mods.statementsAsDistinctionAlternates.enabled = enabled;
            const rendered = nextRender(sheet);
            await storeConfig(config);
            await rendered;
            assert.equal(setNames(sheet).includes("Callings"), !enabled);
            assert.include(setNames(sheet), "Attributes");
            assert.include(sheet.element.textContent, "I stand my ground.");
            assert.deepEqual(actor.system.toObject(), before);
          }
        });

        it("rests all stress types on a PC while keeping trauma and unrelated ratings", async () => {
          let config = addHarmTrack(defaultGameConfig(), "stress", "Stress", newId);
          config = addHarmTrack(config, "trauma", "Trauma", newId);
          const [stress, trauma] = config.traitSets.slice(-2);
          stress.traits.push({ id: newId(), name: "Fatigue" });
          await storeConfig(config);
          const { system } = pcSystem();
          system.traits[stress.id] = { entries: stress.traits.map((def, i) => ({
            id: newId(), defId: def.id, name: def.name, dice: [i === 0 ? 8 : 4]
          })) };
          system.traits[trauma.id] = { entries: [{ id: newId(), defId: trauma.traits[0].id, dice: [6] }] };
          const actor = await Actor.implementation.create({
            name: "[Quench] Rest", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const sheet = await openSheet(actor);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.confirm;
          try {
            dialog.confirm = async () => true;
            const rendered = nextRender(sheet);
            sheet.element.querySelector('[data-action="restPc"]').click();
            await rendered;
          } finally {
            dialog.confirm = original;
          }
          const stored = storedSystem(actor).traits;
          assert.deepEqual(stored[stress.id].entries.map(e => e.dice), [[6], []]);
          assert.deepEqual(stored[trauma.id].entries[0].dice, [6]);
          assert.deepEqual(stored[ATTRIBUTES].entries[0].dice, [8]);
          const rendered = nextRender(sheet);
          config.mods.stress.enabled = false;
          await storeConfig(config);
          await rendered;
          assert.notExists(sheet.element.querySelector('[data-action="restPc"]'));
          assert.notInclude(setNames(sheet), "Trauma");
          assert.deepEqual(storedSystem(actor).traits, stored);
        });

        it("takes stress from an effect die, stresses the PC out with trauma, and brings it back (ST-01 to ST-05)", async () => {
          let config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", newId);
          config = addHarmTrack(config, "trauma", "Fatigue", newId);
          const [stress, trauma] = config.traitSets.slice(-2);
          await storeConfig(config);
          const { system } = pcSystem();
          const actor = await Actor.implementation.create({
            name: "[Quench] Take stress", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const sheet = await openSheet(actor);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.input;
          const take = async incoming => {
            dialog.input = async () => ({ incoming: String(incoming) });
            await clickAndSettle(sheet, actor, `[data-set-id="${stress.id}"] [data-action="takeStress"]`);
          };
          try {
            await take(8);
            assert.deepEqual(storedSystem(actor).traits[stress.id].entries.map(e => e.dice), [[8]]);
            await take(8);
            await take(6);
            assert.deepEqual(storedSystem(actor).traits[stress.id].entries[0].dice, [12]);
            assert.notExists(sheet.element.querySelector(".cp-harm-notice"));
            await take(4);
            assert.deepEqual(storedSystem(actor).traits[trauma.id].entries.map(e => e.dice), [[6]]);
            // RQ-069 A: while stressed out, a larger effect die replaces the smaller trauma.
            await take(10);
          } finally {
            dialog.input = original;
          }
          const stored = storedSystem(actor).traits;
          assert.deepEqual(stored[stress.id].entries[0].dice, [12]);
          assert.isTrue(stored[stress.id].entries[0].takenOut);
          assert.deepEqual(stored[trauma.id].entries.map(e => e.dice), [[10]]);
          assert.exists(sheet.element.querySelector(".cp-harm-notice"));
          await clickAndSettle(sheet, actor, '[data-action="endStressedOut"]');
          assert.notProperty(storedSystem(actor).traits[stress.id].entries[0], "takenOut");
          assert.deepEqual(storedSystem(actor).traits[stress.id].entries[0].dice, [12]);
          assert.notExists(sheet.element.querySelector(".cp-harm-notice"));
        });

        it("gives a mob GMC stress from its sheet and knocks off a die when the stress is larger (RQ-075)", async () => {
          const config = addHarmTrack(defaultGameConfig(), "stress", "Harm", newId);
          const stress = config.traitSets.at(-1);
          await storeConfig(config);
          const mobId = newId();
          const actor = await Actor.implementation.create({
            name: "[Quench] Mob stress", type: "gmc", flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } },
            system: { blocks: [stress.id, "mob"], mobTraitId: mobId, freeTraits: [{ id: mobId, name: "Thugs", dice: [6, 6] }] }
          });
          const sheet = await openSheet(actor);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.input;
          const take = async incoming => {
            dialog.input = async () => ({ incoming: String(incoming) });
            const rendered = nextRender(sheet);
            sheet.element.querySelector(`[data-set-id="${stress.id}"] [data-action="takeStress"]`).click();
            await rendered;
          };
          try {
            await take(6);
            assert.deepEqual(storedSystem(actor).traits[stress.id].entries.map(e => e.dice), [[6]]);
            assert.exists(sheet.element.querySelector(`[data-set-id="${stress.id}"] [data-action="recoverTrack"]`));
            await take(4);
          } finally {
            dialog.input = original;
          }
          const stored = storedSystem(actor);
          assert.deepEqual(stored.traits[stress.id].entries.map(e => e.dice), [[]]);
          assert.deepEqual(stored.freeTraits.find(t => t.id === mobId).dice, [6]);
          assert.notExists(sheet.element.querySelector(".cp-harm-notice"));
        });

        it("lets the GM add a GMC's own stress type to a fixed Stress block and give it stress (#103)", async () => {
          const config = addHarmTrack(defaultGameConfig(), "stress", "Harm", newId);
          const stress = config.traitSets.at(-1);
          await storeConfig(config);
          const actor = await Actor.implementation.create({
            name: "[Quench] Own stress", type: "gmc", flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }, system: { blocks: [stress.id] }
          });
          const sheet = await openSheet(actor);
          const block = () => sheet.element.querySelector(`[data-set-id="${stress.id}"]`);
          const clickAndRender = async button => {
            const rendered = nextRender(sheet);
            button.click();
            await rendered;
          };
          await clickAndRender(sheet.element.querySelector('[data-action="toggleEdit"]'));
          const updated = nextUpdate(actor);
          block().querySelector('[data-action="addTrait"]').click();
          await updated;
          const [own] = storedSystem(actor).traits[stress.id].entries;
          assert.isNull(own.defId);
          await nextRenderOrNow(sheet);
          assert.exists(block().querySelector(`input[name="names.${stress.id}.${own.id}"]`));
          await clickAndRender(sheet.element.querySelector('[data-action="toggleEdit"]'));
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.input;
          try {
            dialog.input = async () => ({ incoming: "8" });
            await clickAndRender(block().querySelector(`[data-pool-trait-id="${own.id}"] [data-action="takeStress"]`));
          } finally {
            dialog.input = original;
          }
          assert.deepEqual(storedSystem(actor).traits[stress.id].entries.find(e => e.id === own.id).dice, [8]);
          assert.exists(block().querySelector(`[data-pool-trait-id="${own.id}"] [data-action="recoverTrack"]`));
        });

        it("the GM reinstates a PC who is out of the game, after confirming (Trauma, p. 41)", async () => {
          let config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", newId);
          config = addHarmTrack(config, "trauma", "Fatigue", newId);
          const [stress, trauma] = config.traitSets.slice(-2);
          await storeConfig(config);
          const { system } = pcSystem();
          system.traits[stress.id] = { entries: [{ id: newId(), defId: stress.traits[0].id, name: "Fatigue", dice: [12], takenOut: true }] };
          system.traits[trauma.id] = { entries: [{ id: newId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [12], takenOut: true }] };
          const actor = await Actor.implementation.create({
            name: "[Quench] Reinstate", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const sheet = await openSheet(actor);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.confirm;
          try {
            assert.exists(sheet.element.querySelector('[data-action="reinstatePc"]'));
            dialog.confirm = async () => false;
            sheet.element.querySelector('[data-action="reinstatePc"]').click();
            await new Promise(resolve => setTimeout(resolve, 200));
            assert.isTrue(storedSystem(actor).traits[trauma.id].entries[0].takenOut);
            dialog.confirm = async () => true;
            const rendered = nextRender(sheet);
            sheet.element.querySelector('[data-action="reinstatePc"]').click();
            await rendered;
          } finally {
            dialog.confirm = original;
          }
          const stored = storedSystem(actor).traits;
          assert.notProperty(stored[trauma.id].entries[0], "takenOut");
          assert.deepEqual(stored[trauma.id].entries[0].dice, [12]);
          assert.isTrue(stored[stress.id].entries[0].takenOut);
          assert.notExists(sheet.element.querySelector('[data-action="reinstatePc"]'));
          assert.exists(sheet.element.querySelector('[data-action="endStressedOut"]'));
        });

        it("records recovery tests on stress and trauma from the sheet (pp. 40–41; RQ-062 A)", async () => {
          let config = addHarmTrack(defaultGameConfig(), "stress", "Fatigue", newId);
          config = addHarmTrack(config, "trauma", "Fatigue", newId);
          const [stress, trauma] = config.traitSets.slice(-2);
          await storeConfig(config);
          const { system } = pcSystem();
          system.traits[stress.id] = { entries: [{ id: newId(), defId: stress.traits[0].id, name: "Fatigue", dice: [8] }] };
          system.traits[trauma.id] = { entries: [{ id: newId(), defId: trauma.traits[0].id, name: "Fatigue", dice: [6] }] };
          const actor = await Actor.implementation.create({
            name: "[Quench] Recovery", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const sheet = await openSheet(actor);
          const dialog = foundry.applications.api.DialogV2;
          const original = dialog.input;
          const recover = async (setId, result) => {
            dialog.input = async () => result;
            const rendered = nextRender(sheet);
            sheet.element.querySelector(`[data-set-id="${setId}"] [data-action="recoverTrack"]`).click();
            await rendered;
          };
          const dice = setId => storedSystem(actor).traits[setId].entries[0].dice;
          try {
            // Trauma beaten steps down once even with a large effect die (RQ-062 A).
            await recover(trauma.id, { beaten: "true", hitches: "0" });
            assert.deepEqual(dice(trauma.id), [4]);
            // A failed test with two hitches steps it up twice.
            await recover(trauma.id, { beaten: "false", hitches: "2" });
            assert.deepEqual(dice(trauma.id), [8]);
            // Stress beaten with a smaller effect die steps down; a larger one removes it.
            await recover(stress.id, { beaten: "true", effect: "6", hitches: "0" });
            assert.deepEqual(dice(stress.id), [6]);
            await recover(stress.id, { beaten: "true", effect: "8", hitches: "0" });
            assert.deepEqual(dice(stress.id), []);
          } finally {
            dialog.input = original;
          }
          assert.notExists(sheet.element.querySelector(`[data-set-id="${stress.id}"] [data-action="recoverTrack"]`));
          assert.exists(sheet.element.querySelector(`[data-set-id="${trauma.id}"] [data-action="recoverTrack"][data-track="trauma"]`));

          // A recovery test from the trauma row (#105): the GM's pool becomes d8 d8 plus that die.
          const poolBefore = game.user.getFlag(SYSTEM_ID, "pool") ?? [];
          try {
            sheet.element.querySelector(`[data-set-id="${trauma.id}"] [data-action="startRecoveryTest"]`).click();
            const start = Date.now();
            while ( ((game.user.getFlag(SYSTEM_ID, "pool") ?? []).length !== 3) && ((Date.now() - start) < 2000) ) {
              await new Promise(resolve => { setTimeout(resolve, 20); });
            }
            const pool = game.user.getFlag(SYSTEM_ID, "pool") ?? [];
            assert.deepEqual(pool.map(d => [d.size, d.source.kind]), [[8, "difficulty"], [8, "difficulty"], [8, "recovery"]]);
            assert.equal(pool[2].source.traitId, `trauma:${trauma.id}:${trauma.traits[0].id}`);
            assert.equal(pool[2].source.actorId, actor.uuid);
          } finally {
            await game.user.setFlag(SYSTEM_ID, "pool", poolBefore);
            foundry.applications.instances.get("cortex-prime-pool-builder")?.close();
          }
        });

        it("saves and applies a distinction's highlights once from the PC edit sheet", async () => {
          const config = defaultGameConfig();
          config.mods.highlightTraits.enabled = true;
          await storeConfig(config);
          const { system, distinction } = pcSystem();
          const actor = await Actor.implementation.create({
            name: "[Quench] Highlighted traits", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const sheet = await openSheet(actor);
          const row = () => sheet.element.querySelector(`[data-entry-id="${distinction}"]`);
          const clickAndRender = async button => {
            const rendered = nextRender(sheet);
            button.click();
            await rendered;
          };
          assert.notExists(row().querySelector(".cp-highlights"));
          await clickAndRender(sheet.element.querySelector('[data-action="toggleEdit"]'));
          row().querySelector("details.cp-highlight-picker").open = true;
          const choices = row().querySelectorAll(".cp-highlight-choice");
          choices[0].value = PHYSICAL;
          choices[1].value = "cpAttrMental0000";
          await clickAndRender(row().querySelector('[data-action="saveHighlights"]'));
          const entries = () => storedSystem(actor).traits;
          assert.deepEqual(entries()[DISTINCTIONS].entries[0].highlights, {
            setId: ATTRIBUTES, traitIds: [PHYSICAL, "cpAttrMental0000"]
          });
          await clickAndRender(row().querySelector('[data-action="applyHighlights"]'));
          assert.isTrue(entries()[DISTINCTIONS].entries[0].highlightsApplied);
          assert.deepEqual(entries()[ATTRIBUTES].entries.find(e => e.defId === PHYSICAL).dice, [10]);
          assert.deepEqual(entries()[ATTRIBUTES].entries.find(e => e.defId === "cpAttrMental0000").dice, [6]);
          assert.notExists(row().querySelector('[data-action="applyHighlights"]'));
          assert.include(row().textContent, "Physical, Mental");
          const before = entries();
          config.mods.highlightTraits.enabled = false;
          const rendered = nextRender(sheet);
          await storeConfig(config);
          await rendered;
          assert.notExists(row().querySelector(".cp-highlights"));
          assert.deepEqual(entries(), before);
        });

        it("shows creation guidance only in edit mode and preserves ratings across mod changes (RD-01, RD-02, RD-05)", async () => {
          const config = defaultGameConfig();
          config.traitSets[0].name = "Callings";
          await storeConfig(config);
          const { system } = pcSystem();
          system.traits[DISTINCTIONS].entries = [4, 6, 10, 12].map(die => ({
            id: newId(), name: `Calling ${die}`, dice: [die], sfx: [{ text: "Prepared", unlocked: false }]
          }));
          const actor = await Actor.implementation.create({
            name: "[Quench] Rated distinctions", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const before = actor.system.toObject();
          const sheet = await openSheet(actor);
          const guidance = () => sheet.element.querySelectorAll(".cp-creation-guidance");
          assert.lengthOf(guidance(), 0);
          const editing = nextRender(sheet);
          sheet.element.querySelector('[data-action="toggleEdit"]').click();
          await editing;
          for ( const [enabled, key] of [[false, "CoreDistinctions"], [true, "RatedDistinctions"], [false, "CoreDistinctions"]] ) {
            if ( config.mods.ratingDistinctions.enabled !== enabled ) {
              config.mods.ratingDistinctions.enabled = enabled;
              const rendered = nextRender(sheet);
              await storeConfig(config);
              await rendered;
            }
            assert.lengthOf(guidance(), 1);
            assert.equal(guidance()[0].closest("fieldset").dataset.setId, DISTINCTIONS);
            assert.equal(guidance()[0].textContent.trim(), game.i18n.localize(`CORTEX.Sheet.Design.${key}`));
            assert.deepEqual(actor.system.toObject(), before);
          }
        });

        it("shows the usual roles array beside a set marked Roles while the mod is on (RO-03, RO-04, RO-06)", async () => {
          const config = defaultGameConfig();
          traitSetById(config, ATTRIBUTES).features.roles = true;
          await storeConfig(config);
          const system = {
            kindId: PC_KIND,
            traits: {
              [ATTRIBUTES]: { shutDown: false, sfx: [], entries: [
                { id: newId(), defId: PHYSICAL, name: "Physical", dice: [10], sfx: [] },
                { id: newId(), defId: "cpAttrMental0000", name: "Mental", dice: [8], sfx: [] },
                { id: newId(), defId: SOCIAL, name: "Social", dice: [4], sfx: [{ text: "Smooth", unlocked: false }] }
              ] }
            }
          };
          const actor = await Actor.implementation.create({
            name: "[Quench] Roles", type: "pc", system, flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const before = actor.system.toObject();
          const sheet = await openSheet(actor);
          const guidance = () => [...sheet.element.querySelectorAll(".cp-creation-guidance")]
            .filter(el => el.closest("fieldset").dataset.setId === ATTRIBUTES);
          const usual = game.i18n.format("CORTEX.Sheet.Design.RolesUsual", { count: 3, array: "d10 d8 d4" });
          const editing = nextRender(sheet);
          sheet.element.querySelector('[data-action="toggleEdit"]').click();
          await editing;
          assert.lengthOf(guidance(), 0);
          for ( const enabled of [true, false, true] ) {
            config.mods.roles.enabled = enabled;
            const rendered = nextRender(sheet);
            await storeConfig(config);
            await rendered;
            assert.lengthOf(guidance(), enabled ? 1 : 0);
            if ( enabled ) assert.equal(guidance()[0].textContent.trim(), usual);
            assert.deepEqual(actor.system.toObject(), before);
          }
          const changed = nextRender(sheet);
          await actor.update({ [`system.traits.${ATTRIBUTES}.entries`]: before.traits[ATTRIBUTES].entries.map(
            entry => (entry.defId === SOCIAL ? { ...entry, dice: [6] } : entry)) });
          await changed;
          assert.equal(guidance()[0].textContent.trim(),
            `${usual} ${game.i18n.localize("CORTEX.Sheet.Design.RolesDiffer")}`);
          assert.deepEqual(actor.system.toObject().traits[ATTRIBUTES].entries.map(entry => entry.dice), [[10], [8], [6]]);
        });

        it("adds a skill's specialty to the pool from the play sheet while Specialties is on (SP-S01, SP-S05)", async () => {
          const config = defaultGameConfig();
          traitSetById(config, SKILLS).features.subTraits = true;
          config.mods.specialties = { enabled: true };
          await storeConfig(config);
          const guns = newId();
          const actor = await Actor.implementation.create({
            name: "[Quench] Specialties", type: "pc",
            system: { kindId: PC_KIND, traits: { [SKILLS]: { shutDown: false, sfx: [], entries: [
              { id: newId(), defId: "cpSkillShoot0000", name: "Shoot", dice: [10], sfx: [], sub: [{ id: guns, name: "Guns", dice: [6] }] }
            ] } } },
            flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const before = actor.system.toObject();
          const storedPool = game.user.getFlag(SYSTEM_ID, "pool");
          await game.user.unsetFlag(SYSTEM_ID, "pool");
          try {
            const sheet = await openSheet(actor);
            const button = () => sheet.element.querySelector(
              `fieldset[data-set-id="${SKILLS}"] [data-sub-id="${guns}"] button[data-action="addToPool"]`);
            assert.exists(button());
            button().click();
            const deadline = Date.now() + WAIT_MS;
            while ( !game.user.getFlag(SYSTEM_ID, "pool")?.length && (Date.now() < deadline) ) {
              await new Promise(resolve => { setTimeout(resolve, 50); });
            }
            const pool = game.user.getFlag(SYSTEM_ID, "pool");
            assert.deepEqual(pool.map(die => [die.size, die.source.label, die.source.traitId, die.source.subId]),
              [[6, "Guns", "cpSkillShoot0000", guns]]);
            config.mods.specialties.enabled = false;
            const rendered = nextRender(sheet);
            await storeConfig(config);
            await rendered;
            assert.notExists(button());
            assert.deepEqual(actor.system.toObject(), before);
          }
          finally {
            if ( storedPool === undefined ) await game.user.unsetFlag(SYSTEM_ID, "pool");
            else await game.user.setFlag(SYSTEM_ID, "pool", storedPool);
          }
        });

        it("makes a PC copy with working ratings and an independent id, leaving the classic source intact", async () => {
          const original = await createCharacter(pcSystem().system);
          const before = original.toObject();
          const copy = await original.sheet.copyAs("pc");
          assert.notEqual(copy.id, original.id);
          assert.deepEqual(original.toObject(), before);
          assert.deepEqual(copy.system.toObject().traits, before.system.traits);
          const sheet = await openSheet(copy);
          assert.deepEqual(setNames(sheet), ["Distinctions", "Attributes", "Skills"]);
          assert.isNull(sheet.element.querySelector("select.cp-die"));
          assert.exists(sheet.element.querySelector(".cp-pick-trait"));
          assert.exists(sheet.element.querySelector('[data-action="reviewPool"]'));
          const rendered = nextRender(sheet);
          sheet.element.querySelector('[data-action="toggleEdit"]').click();
          await rendered;
          assert.exists(sheet.element.querySelector("select.cp-die"));
          assert.exists(sheet.element.querySelector('[data-action="ppGain"]'));
        });

        it("copies a compendium entry into the world and preserves the pack entry", async () => {
          const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
            type: "Actor", label: "Quench sheet copy " + newId()
          });
          try {
            const source = await Actor.implementation.create({
              name: "Pack scout", type: "character", system: pcSystem().system,
              flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
            }, { pack: pack.collection });
            const before = source.toObject();
            const copy = await source.sheet.copyAs("pc");
            assert.isTrue(game.actors.has(copy.id));
            assert.notEqual(copy.id, source.id);
            assert.deepEqual(copy.system.toObject().traits, before.system.traits);
            assert.deepEqual((await pack.getDocument(source.id)).toObject(), before);
          }
          finally {
            await pack.deleteCompendium();
          }
        });

        it("lets the GM hide and restore a GMC block with the same rated entry", async () => {
          const id = newId();
          const original = await createCharacter({ kindId: MINOR_GMC_KIND, freeTraits: [{ id, name: "Scout", dice: [8] }] });
          const gmc = await original.sheet.copyAs("gmc");
          const sheet = await openSheet(gmc);
          assert.deepEqual(setNames(sheet), [game.i18n.localize("CORTEX.Sheet.Design.free")]);
          const rendered = nextRender(sheet);
          sheet.element.querySelector('[data-action="toggleEdit"]').click();
          await rendered;
          let saved = nextUpdate(gmc);
          sheet.element.querySelector('[data-action="hideBlock"]').click();
          await saved;
          await sheet.render();
          assert.deepEqual(gmc.system.blocks, []);
          assert.deepEqual(gmc.system.freeTraits[0].dice, [8]);
          sheet.element.querySelector(".cp-block-choice").value = "free";
          saved = nextUpdate(gmc);
          sheet.element.querySelector('[data-action="addBlock"]').click();
          await saved;
          await sheet.render();
          assert.exists(sheet.element.querySelector(`[data-entry-id="${id}"]`));
          assert.deepEqual(original.system.freeTraits[0].dice, [8]);
        });
      });
      before(async () => {
        storedConfig = getGameConfig();
        await cleanUp();
        await storeConfig(defaultGameConfig());
      });
      after(async () => {
        if ( storedConfig ) await storeConfig(storedConfig);
      });
      afterEach(async () => {
        await cleanUp();
        await storeConfig(defaultGameConfig());
      });

      describe("registration", () => {
        it("is the default sheet of a character, built on ActorSheetV2", async () => {
          const actor = await createCharacter({ kindId: PC_KIND });
          assert.instanceOf(actor.sheet, CharacterSheet);
          assert.instanceOf(actor.sheet, foundry.applications.sheets.ActorSheetV2);
          assert.instanceOf(actor.sheet, foundry.applications.api.ApplicationV2);
        });
      });

      describe("a limited user (CS-D4)", () => {
        it("sees the name and portrait only, and an owner the whole sheet again", async () => {
          const actor = await createCharacter(pcSystem().system, "limited");
          // The batch runs as a GM, who owns every actor; this actor reports limited permission
          // until the override is removed.
          Object.defineProperty(actor, "limited", { get: () => true, configurable: true });
          const sheet = new CharacterSheet({ document: actor });
          try {
            await sheet.render({ force: true });
            const content = sheet.element.querySelector(".window-content");
            assert.equal(content.querySelector(".cp-limited .cp-actor-name")?.textContent.trim(), actor.name);
            assert.equal(content.querySelector(".cp-limited img.cp-portrait")?.getAttribute("src"), actor.img);
            assert.isNull(content.querySelector("[data-action]"), "the portrait and the rest are no controls");
            assert.lengthOf(content.querySelectorAll("fieldset, input, select, textarea, button"), 0);
            for ( const text of ["Cult Survivor", "Saw too much", "Physical", "I trust no one", "Hard to fool"] ) {
              assert.notInclude(content.textContent, text);
            }
            assert.equal(sheet.options.position.height, "auto", "the window fits the name and portrait");

            delete actor.limited;
            await sheet.render();
            assert.isNull(sheet.element.querySelector(".cp-limited"), "the limited view is replaced, not kept");
            assert.deepEqual(setNames(sheet), ["Distinctions", "Attributes", "Skills"]);
          }
          finally {
            delete actor.limited;
            await sheet.close({ animate: false });
          }
        });
      });

      describe("trait sets from the game configuration", () => {
        it("shows the sets of the actor's kind, in the kind's order, by their configured names", async () => {
          const actor = await createCharacter(pcSystem().system);
          const sheet = await openSheet(actor);
          assert.deepEqual(setNames(sheet), ["Distinctions", "Attributes", "Skills"]);
        });

        it("shows a set the GM adds under a name of their own, and its new name after a rename, without a code change", async () => {
          const setId = newId();
          const kindId = newId();
          const entryId = newId();
          const first = `Quench Values ${newId()}`;
          const config = defaultGameConfig();
          config.traitSets.push({
            ...foundry.utils.deepClone(traitSetById(config, DISTINCTIONS)), id: setId, name: first, role: "other"
          });
          config.actorKinds.push({ id: kindId, name: "Quench kind", traitSetIds: [setId], freeTraits: false });
          await storeConfig(config);

          const actor = await createCharacter({ kindId, traits: { [setId]: { entries: [
            { id: entryId, defId: null, name: "Honesty", dice: [10], sfx: [] }
          ] } } });
          let sheet = await openSheet(actor);
          assert.deepEqual(setNames(sheet), [first]);
          assert.equal(dieInput(sheet, setId, entryId, 0)?.value, "10");
          assert.isNotNull(traitRow(sheet, setId, "Honesty"));

          const second = `Quench Virtues ${newId()}`;
          traitSetById(config, setId).name = second;
          await storeConfig(config);
          await sheet.close({ animate: false });
          sheet = await openSheet(actor);
          assert.deepEqual(setNames(sheet), [second]);
          assert.notInclude(sheet.element.textContent, first);
        });

        it("renders an open sheet again when the game configuration changes", async () => {
          const actor = await createCharacter(pcSystem().system);
          const sheet = await openSheet(actor);
          const config = defaultGameConfig();
          traitSetById(config, ATTRIBUTES).name = "Approaches";
          const rendered = nextRender(sheet);
          await storeConfig(config);
          await rendered;
          assert.deepEqual(setNames(sheet), ["Distinctions", "Approaches", "Skills"]);
        });

        it("shows a fixed set's trait the actor holds no entry for with its fallback die and an input that creates the entry", async () => {
          const actor = await createCharacter(pcSystem().system);
          const sheet = await openSheet(actor);
          const fight = traitRow(sheet, SKILLS, "Fight");
          assert.isNotNull(fight);
          assert.include(fight.textContent, "d4");
          const input = fight.querySelector("select");
          assert.match(input.name, /^newRatings\./);
          assert.equal(input.value, "", "nothing is chosen until the user chooses");
        });

        it("says when the character has no actor kind, and shows no sets", async () => {
          const actor = await createCharacter({});
          const sheet = await openSheet(actor);
          assert.deepEqual(setNames(sheet), []);
          assert.include(sheet.element.querySelector(".notification")?.textContent ?? "",
            game.i18n.localize("CORTEX.Sheet.NoKind"));
        });
      });

      describe("trait management (behaviours 13 and 14, CS-D1, CS-D3)", () => {
        /** Turns the sheet's edit mode on or off through its header button. */
        async function toggleEdit(sheet) {
          const rendered = nextRender(sheet);
          sheet.element.querySelector('button[data-action="toggleEdit"]').click();
          await rendered;
        }

        it("CS-09 choosing a rating for a fixed-set trait without an entry creates the entry, kept after reopening", async () => {
          const { system } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          const mental = traitRow(sheet, ATTRIBUTES, "Mental").querySelector("select");
          const updated = nextUpdate(actor);
          mental.value = "10";
          mental.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;

          const entries = storedSystem(actor).traits[ATTRIBUTES].entries;
          assert.lengthOf(entries, 4);
          const created = entries.at(-1);
          assert.deepInclude(created, { defId: "cpAttrMental0000", name: "Mental", dice: [10] });
          assert.match(created.id, /^[a-zA-Z0-9]{16}$/);

          await sheet.close({ animate: false });
          const reopened = await openSheet(actor);
          assert.equal(dieInput(reopened, ATTRIBUTES, created.id, 0).value, "10");
        });

        it("opens in play mode; the edit toggle shows name inputs, remove buttons and Add on open sets only", async () => {
          const actor = await createCharacter(pcSystem().system);
          const sheet = await openSheet(actor);
          const count = selector => sheet.element.querySelectorAll(selector).length;
          assert.equal(count("input.cp-trait-name") + count('[data-action="removeTrait"]') + count('[data-action="addTrait"]'), 0);

          await toggleEdit(sheet);
          assert.equal(count(`fieldset[data-set-id="${DISTINCTIONS}"] input.cp-trait-name`), 1);
          assert.equal(count(`fieldset[data-set-id="${DISTINCTIONS}"] [data-action="addTrait"]`), 1);
          assert.equal(count(`fieldset[data-set-id="${ATTRIBUTES}"] input.cp-trait-name`), 0, "a fixed set's traits aren't renamed");
          assert.equal(count(`fieldset[data-set-id="${ATTRIBUTES}"] [data-action="addTrait"]`), 0);

          await toggleEdit(sheet);
          assert.equal(count("input.cp-trait-name"), 0);
        });

        it("CS-10 adds a distinction at the set's starting rating, renames it and removes it", async () => {
          const { system, distinction } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);

          let updated = nextUpdate(actor);
          sheet.element.querySelector(`fieldset[data-set-id="${DISTINCTIONS}"] [data-action="addTrait"]`).click();
          await updated;
          let entries = storedSystem(actor).traits[DISTINCTIONS].entries;
          assert.lengthOf(entries, 2);
          const added = entries[1];
          assert.deepInclude(added, { defId: null, name: game.i18n.localize("CORTEX.Sheet.NewTrait"), dice: [8] });

          await nextRenderOrNow(sheet);
          const nameInput = sheet.element.querySelector(`input[name="names.${DISTINCTIONS}.${added.id}"]`);
          assert.isNotNull(nameInput, "edit mode stays on after the add");
          updated = nextUpdate(actor);
          nameInput.value = "Retired Smuggler";
          nameInput.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          entries = storedSystem(actor).traits[DISTINCTIONS].entries;
          assert.deepEqual(entries.map(e => e.name), ["Cult Survivor", "Retired Smuggler"]);
          assert.equal(entries[0].description, "Saw too much", "the other entry is untouched");

          assert.isTrue(await sheet.removeTrait(DISTINCTIONS, distinction));
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS].entries.map(e => e.id), [added.id]);
          assert.isTrue(await sheet.removeTrait(DISTINCTIONS, added.id));
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS], { shutDown: false, sfx: [], entries: [] },
            "an emptied set keeps its key (ADR-044)");
        });

        it("CS-D3 a character without a kind offers the choice in play mode; choosing one shows its sets", async () => {
          await storeConfigWithMobKind();
          const actor = await createCharacter({});
          const sheet = await openSheet(actor);
          const select = sheet.element.querySelector('select[name="system.kindId"]');
          assert.isNotNull(select);
          assert.equal(select.value, "");
          const updated = nextUpdate(actor);
          select.value = PC_KIND;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          assert.equal(storedSystem(actor).kindId, PC_KIND);
          await nextRenderOrNow(sheet);
          assert.deepEqual(setNames(sheet), ["Distinctions", "Attributes", "Skills"]);
          const again = sheet.element.querySelector('select[name="system.kindId"]');
          assert.isNotNull(again, "the kind stays open while the character stores no traits");
          assert.isNull(again.querySelector('option[value=""]'), "a chosen kind can't be cleared");

          const changed = nextUpdate(actor);
          again.value = MOB_KIND;
          again.dispatchEvent(new Event("change", { bubbles: true }));
          await changed;
          assert.equal(storedSystem(actor).kindId, MOB_KIND, "a wrong first choice is changed without the GM's edit mode");

          await nextRenderOrNow(sheet);
          assert.isTrue(await sheet.addTrait(MOB_TRAIT));
          await nextRenderOrNow(sheet);
          assert.isNull(sheet.element.querySelector('select[name="system.kindId"]'),
            "once the character stores a trait, a set kind isn't offered in play mode");
        });

        it("CS-D3 a GM changes a set kind in edit mode, and the stored traits are kept (CS-E02)", async () => {
          await storeConfigWithMobKind();
          const { system } = pcSystem();
          const actor = await createCharacter(system);
          const before = storedSystem(actor).traits;
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);
          const select = sheet.element.querySelector('select[name="system.kindId"]');
          assert.equal(select.value, PC_KIND);
          const updated = nextUpdate(actor);
          select.value = MOB_KIND;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          assert.equal(storedSystem(actor).kindId, MOB_KIND);
          assert.deepEqual(storedSystem(actor).traits, before);
        });

        it("keeps a kind the configuration doesn't have when another field is submitted in edit mode", async () => {
          const unknown = newId();
          const actor = await createCharacter({ kindId: unknown });
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);
          assert.equal(sheet.element.querySelector('select[name="system.kindId"]').value, unknown);
          const updated = nextUpdate(actor);
          const name = sheet.element.querySelector('input[name="name"]');
          name.value = "[Quench] renamed";
          name.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          assert.equal(storedSystem(actor).kindId, unknown);
        });
      });

      describe("free traits and other stored traits (behaviours 9 and 10, CS-D5)", () => {
        /** Turns the sheet's edit mode on or off through its header button. */
        async function toggleEdit(sheet) {
          const rendered = nextRender(sheet);
          sheet.element.querySelector('button[data-action="toggleEdit"]').click();
          await rendered;
        }

        /** Clicks a remove button and answers the confirmation that follows. */
        async function clickRemove(button, answer) {
          button.click();
          const started = Date.now();
          let dialog = null;
          while ( !dialog && ((Date.now() - started) < WAIT_MS) ) {
            await new Promise(resolve => setTimeout(resolve, 50));
            dialog = [...foundry.applications.instances.values()]
              .find(app => (app instanceof foundry.applications.api.DialogV2) && app.rendered) ?? null;
          }
          assert.isNotNull(dialog, "the remove button asks first");
          dialog.element.querySelector(`button[data-action="${answer}"]`).click();
        }

        const freeSection = sheet => sheet.element.querySelector("fieldset[data-free-traits]");

        it("CS-11 a minor GMC gets a free-traits section: add, name, rate, kept after reopening, remove", async () => {
          const actor = await createCharacter({ kindId: MINOR_GMC_KIND });
          const sheet = await openSheet(actor);
          assert.deepEqual(setNames(sheet), [game.i18n.localize("CORTEX.Sheet.FreeTraits")], "no set section (TS-22)");
          assert.isNull(sheet.element.querySelector(".notification"), "a kind with only free traits shows no notice");
          assert.isNull(freeSection(sheet).querySelector('[data-action="addTrait"]'), "adding is for edit mode");

          await toggleEdit(sheet);
          let updated = nextUpdate(actor);
          freeSection(sheet).querySelector('[data-action="addTrait"]').click();
          await updated;
          const free = storedSystem(actor).freeTraits;
          assert.lengthOf(free, 1);
          const id = free[0].id;
          assert.deepEqual(free[0], { id, name: game.i18n.localize("CORTEX.Sheet.NewTrait"), dice: [] });

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          const nameInput = sheet.element.querySelector(`input[name="freeNames.${id}"]`);
          nameInput.value = "Crooked Deputy";
          nameInput.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          await nextRenderOrNow(sheet);
          assert.isNull(freeSection(sheet).querySelector('button[data-action="addToPool"]'), "an unrated trait gives no die");

          updated = nextUpdate(actor);
          const die = sheet.element.querySelector(`select[name="freeRatings.${id}.0"]`);
          die.value = "8";
          die.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          assert.deepEqual(storedSystem(actor).freeTraits, [{ id, name: "Crooked Deputy", dice: [8] }]);

          await sheet.close({ animate: false });
          const reopened = await openSheet(actor);
          assert.equal(reopened.element.querySelector(`select[name="freeRatings.${id}.0"]`).value, "8");
          assert.include(freeSection(reopened).textContent, "Crooked Deputy");
          assert.isNotNull(freeSection(reopened).querySelector(`[data-pool-trait-id="${id}"] button[data-action="addToPool"]`));

          // The remove button asks first: "no" keeps the trait, "yes" removes it.
          await toggleEdit(reopened);
          await clickRemove(freeSection(reopened).querySelector('[data-action="removeTrait"]'), "no");
          await new Promise(resolve => setTimeout(resolve, 200));
          assert.lengthOf(storedSystem(actor).freeTraits, 1);
          updated = nextUpdate(actor);
          await clickRemove(freeSection(reopened).querySelector('[data-action="removeTrait"]'), "yes");
          await updated;
          assert.deepEqual(storedSystem(actor).freeTraits, []);
        });

        it("a kind without free traits has no free-traits section", async () => {
          const sheet = await openSheet(await createCharacter(pcSystem().system));
          assert.isNull(freeSection(sheet));
        });

        it("CS-D5 edit mode lists the stored traits no section shows; each is removed only by hand", async () => {
          const { system, orphan, physical, social } = pcSystem();
          const thugs = newId();
          const leftOver = newId();
          system.traits[MOB_TRAIT] = { entries: [{ id: thugs, defId: null, name: "Thugs", dice: [6, 6], sfx: [] }] };
          system.freeTraits = [{ id: leftOver, name: "Left over", dice: [6] }];
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          const others = () => sheet.element.querySelector("fieldset.cp-other-traits");
          assert.isNull(others(), "play mode doesn't list them");
          assert.isNull(freeSection(sheet));

          await toggleEdit(sheet);
          const groups = () => [...others().querySelectorAll(".cp-other-group")].map(group => ({
            setId: group.dataset.setId ?? null,
            free: "freeTraits" in group.dataset,
            title: group.querySelector("h4").textContent.trim(),
            traits: [...group.querySelectorAll(".cp-trait")].map(row => row.dataset.entryId)
          }));
          const mobName = traitSetById(getGameConfig(), MOB_TRAIT).name;
          assert.deepEqual(groups(), [
            { setId: ATTRIBUTES, free: false, title: game.i18n.format("CORTEX.Sheet.Others.noDefinition", { set: "Attributes" }), traits: [orphan] },
            { setId: MOB_TRAIT, free: false, title: game.i18n.format("CORTEX.Sheet.Others.notInKind", { set: mobName }), traits: [thugs] },
            { setId: null, free: true, title: game.i18n.localize("CORTEX.Sheet.Others.freeTraits"), traits: [leftOver] }
          ]);
          assert.include(others().textContent, "Gone");
          assert.include(others().textContent, "d6 d6");

          // An unrelated edit keeps all of them (ADR-051: nothing is removed automatically).
          let updated = nextUpdate(actor);
          dieInput(sheet, ATTRIBUTES, physical, 0).value = "10";
          dieInput(sheet, ATTRIBUTES, physical, 0).dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          let stored = storedSystem(actor);
          assert.deepEqual(stored.traits[ATTRIBUTES].entries.map(e => e.id), [physical, orphan, social]);
          assert.lengthOf(stored.traits[MOB_TRAIT].entries, 1);
          assert.lengthOf(stored.freeTraits, 1);
          await nextRenderOrNow(sheet);

          // Removing through the list's button, after its confirmation.
          updated = nextUpdate(actor);
          await clickRemove(others().querySelector(`[data-entry-id="${orphan}"] [data-action="removeTrait"]`), "yes");
          await updated;
          assert.deepEqual(storedSystem(actor).traits[ATTRIBUTES].entries.map(e => e.id), [physical, social]);

          assert.isTrue(await sheet.removeTrait(MOB_TRAIT, thugs));
          assert.deepEqual(storedSystem(actor).traits[MOB_TRAIT].entries, [], "the set keeps its key, emptied (ADR-044)");
          assert.isTrue(await sheet.removeFreeTrait(leftOver));
          stored = storedSystem(actor);
          assert.deepEqual(stored.freeTraits, []);
          await nextRenderOrNow(sheet);
          assert.isNull(others(), "nothing is left to list");
        });

        it("lists a character's stored traits when it has no kind", async () => {
          const { system, distinction } = pcSystem();
          const actor = await createCharacter({ ...system, kindId: null });
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);
          const rows = sheet.element.querySelectorAll("fieldset.cp-other-traits .cp-trait");
          assert.lengthOf(rows, 4);
          assert.isNotNull(sheet.element.querySelector(`fieldset.cp-other-traits [data-entry-id="${distinction}"]`));
        });
      });

      describe("statements and shut-down flags (behaviours 8, 15 and 17)", () => {
        /** Turns the sheet's edit mode on or off through its header button. */
        async function toggleEdit(sheet) {
          const rendered = nextRender(sheet);
          sheet.element.querySelector('button[data-action="toggleEdit"]').click();
          await rendered;
        }

        /** Stores the defaults with statements turned on for Attributes. */
        async function withStatements() {
          const config = defaultGameConfig();
          traitSetById(config, ATTRIBUTES).features.statements = true;
          await storeConfig(config);
        }

        const row = (sheet, entryId) => sheet.element.querySelector(`fieldset[data-set-id="${ATTRIBUTES}"] [data-entry-id="${entryId}"]`);
        const socialOf = actor => storedSystem(actor).traits[ATTRIBUTES].entries.find(e => e.defId === SOCIAL);

        it("CS-14 shows a challenged statement in play mode and resolves it as rewritten", async () => {
          await withStatements();
          const { system, social } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          const socialRow = row(sheet, social);
          assert.equal(socialRow.querySelector(".cp-statement")?.textContent.trim(), "I trust no one");
          assert.isNull(socialRow.querySelector("input.cp-statement-input"), "the text is edited in edit mode");
          assert.include(socialRow.querySelector(".cp-challenged").textContent, game.i18n.localize("CORTEX.Sheet.Statement.Challenged"));
          assert.include(socialRow.textContent, game.i18n.localize("CORTEX.Sheet.ShutDown.manual"), "the shut-down shows its reason");

          const updated = nextUpdate(actor);
          socialRow.querySelector('[data-action="resolveChallenge"][data-rewritten="true"]').click();
          await updated;
          const stored = socialOf(actor);
          assert.deepEqual(stored.dice, [8], "the rating from before the challenge comes back");
          assert.notProperty(stored, "challenged");
          assert.notProperty(stored, "preChallengeDice");
          assert.deepEqual(stored.shutDown, { reason: "manual" }, "a shut-down set by hand stays");
          await nextRenderOrNow(sheet);
          assert.isNull(row(sheet, social).querySelector(".cp-challenged"));
        });

        it("resolves a challenge as kept, and the lowered rating stays", async () => {
          await withStatements();
          const { system, social } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          assert.isTrue(await sheet.resolveChallenge(ATTRIBUTES, social, false));
          assert.deepEqual(socialOf(actor).dice, [6]);
          assert.notProperty(socialOf(actor), "challenged");
        });

        it("shows a challenge but no statement where the set has no statements", async () => {
          const { system, social } = pcSystem();
          const sheet = await openSheet(await createCharacter(system));
          assert.isNull(row(sheet, social).querySelector(".cp-statement"));
          assert.isNotNull(row(sheet, social).querySelector(".cp-challenged"), "an open challenge is never hidden");
        });

        it("edits a statement's text in edit mode and keeps the challenge (TS-15c)", async () => {
          await withStatements();
          const { system, social, physical } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);
          assert.isNotNull(row(sheet, physical).querySelector("input.cp-statement-input"), "a trait without one can get one");
          const input = row(sheet, social).querySelector("input.cp-statement-input");
          const updated = nextUpdate(actor);
          input.value = "  I trust my crew ";
          input.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          const stored = socialOf(actor);
          assert.equal(stored.statement, "I trust my crew");
          assert.isTrue(stored.challenged);
          assert.deepEqual(stored.preChallengeDice, [8]);
        });

        it("CS-D16 sets and clears a trait's and a set's shut-down in play mode, kept after reopening", async () => {
          const { system, social, physical } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          assert.isFalse(sheet.editMode, "the sheet opens in play mode");

          let updated = nextUpdate(actor);
          row(sheet, physical).querySelector('[data-action="toggleShutDown"]').click();
          await updated;
          const physicalOf = () => storedSystem(actor).traits[ATTRIBUTES].entries.find(e => e.id === physical);
          assert.deepEqual(physicalOf().shutDown, { reason: "manual" });

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          row(sheet, social).querySelector('[data-action="toggleShutDown"]').click();
          await updated;
          assert.notProperty(socialOf(actor), "shutDown");
          assert.isTrue(socialOf(actor).challenged, "clearing the flag leaves the challenge open");

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          sheet.element.querySelector(`fieldset[data-set-id="${SKILLS}"] [data-action="toggleSetShutDown"]`).click();
          await updated;
          assert.deepEqual(storedSystem(actor).traits[SKILLS], { shutDown: true, sfx: [], entries: [] },
            "a set the actor held nothing in gets its flag and an empty list");

          await sheet.close({ animate: false });
          const reopened = await openSheet(actor);
          assert.isTrue(reopened.element.querySelector(`fieldset[data-set-id="${SKILLS}"]`).classList.contains("cp-shut-down"));
          assert.isTrue(row(reopened, physical).classList.contains("cp-shut-down"));
          assert.isTrue(await reopened.setSetShutDown(SKILLS, false));
          assert.isFalse(storedSystem(actor).traits[SKILLS].shutDown);

          await nextRenderOrNow(reopened);
          await toggleEdit(reopened);
          assert.isNotNull(row(reopened, physical).querySelector('[data-action="toggleShutDown"]'), "edit mode offers them too");
          assert.isNotNull(reopened.element.querySelector(`fieldset[data-set-id="${SKILLS}"] [data-action="toggleSetShutDown"]`));
        });

        it("clears a shut-down a challenged d4 left (RQ-034)", async () => {
          const entryId = newId();
          const actor = await createCharacter({ kindId: PC_KIND, traits: { [ATTRIBUTES]: { entries: [
            { id: entryId, defId: SOCIAL, name: "Social", dice: [4], statement: "I trust no one", challenged: true,
              preChallengeDice: [4], sfx: [], shutDown: { reason: "statementChallenged" } }
          ] } } });
          const sheet = await openSheet(actor);
          assert.include(row(sheet, entryId).textContent, game.i18n.localize("CORTEX.Sheet.ShutDown.statementChallenged"));
          assert.isTrue(await sheet.setShutDown(ATTRIBUTES, entryId, false));
          assert.notProperty(socialOf(actor), "shutDown");
        });
      });

      describe("trait details: descriptions, SFX, tags and sub-traits (behaviours 8 and 16)", () => {
        /** Turns the sheet's edit mode on or off through its header button. */
        async function toggleEdit(sheet) {
          const rendered = nextRender(sheet);
          sheet.element.querySelector('button[data-action="toggleEdit"]').click();
          await rendered;
        }

        /** Clicks a remove button and answers the confirmation that follows. */
        async function clickRemove(button, answer) {
          button.click();
          const started = Date.now();
          let dialog = null;
          while ( !dialog && ((Date.now() - started) < WAIT_MS) ) {
            await new Promise(resolve => setTimeout(resolve, 50));
            dialog = [...foundry.applications.instances.values()]
              .find(app => (app instanceof foundry.applications.api.DialogV2) && app.rendered) ?? null;
          }
          assert.isNotNull(dialog, "the remove button asks first");
          dialog.element.querySelector(`button[data-action="${answer}"]`).click();
        }

        /** Stores the defaults with tags, sub-traits and set SFX turned on for Distinctions. */
        async function withDetails() {
          const config = defaultGameConfig();
          Object.assign(traitSetById(config, DISTINCTIONS).features, { tags: true, subTraits: true, setSfx: true });
          await storeConfig(config);
        }

        /** Sets a form control's value and fires its change event. */
        function change(control, value) {
          if ( control.type === "checkbox" ) control.checked = value;
          else control.value = value;
          control.dispatchEvent(new Event("change", { bubbles: true }));
        }

        const rowOf = (sheet, entryId) => sheet.element.querySelector(`fieldset[data-set-id="${DISTINCTIONS}"] [data-entry-id="${entryId}"]`);
        const cultOf = actor => storedSystem(actor).traits[DISTINCTIONS].entries[0];

        it("shows a distinction's description, SFX, tags and sub-traits in play mode", async () => {
          await withDetails();
          const { system, distinction } = pcSystem();
          Object.assign(system.traits[DISTINCTIONS].entries[0], {
            sfx: [{ text: "Hard to fool", unlocked: true }, { text: "Old habits", unlocked: false }],
            tags: ["past", "cult"],
            sub: [{ id: newId(), name: "Hiding", dice: [6] }]
          });
          system.traits[DISTINCTIONS].sfx = [{ text: "Set trick", unlocked: false }];
          const sheet = await openSheet(await createCharacter(system));
          const row = rowOf(sheet, distinction);
          assert.equal(row.querySelector(".cp-description").textContent.trim(), "Saw too much");
          assert.deepEqual([...row.querySelectorAll(".cp-sfx span")].map(s => s.textContent.trim()), ["Hard to fool", "Old habits"]);
          assert.isNotNull(row.querySelector(".cp-sfx.cp-unlocked .fa-lock-open"));
          assert.deepEqual([...row.querySelectorAll(".cp-tags li")].map(li => li.textContent.trim()), ["past", "cult"]);
          assert.include(row.querySelector(".cp-sub-traits").textContent, "Hiding");
          assert.include(row.querySelector(".cp-sub-traits").textContent, "d6");
          assert.isNull(sheet.element.querySelector("textarea, string-tags, .cp-description-input"), "nothing is edited in play mode");
          const setSfx = sheet.element.querySelector(`fieldset[data-set-id="${DISTINCTIONS}"] .cp-set-sfx`);
          assert.include(setSfx.textContent, "Set trick");
        });

        it("shows no tags, sub-traits or set SFX where the set lacks the feature", async () => {
          const { system, distinction } = pcSystem();
          system.traits[DISTINCTIONS].entries[0].tags = ["past"];
          const sheet = await openSheet(await createCharacter(system));
          await toggleEdit(sheet);
          const row = rowOf(sheet, distinction);
          assert.isNull(row.querySelector(".cp-tags, string-tags, .cp-sub-traits"));
          assert.isNull(sheet.element.querySelector(".cp-set-sfx"));
          assert.isNotNull(row.querySelector('[data-action="addSfx"]'), "distinctions have SFX by default");
          assert.isNull(sheet.element.querySelector(`fieldset[data-set-id="${ATTRIBUTES}"] [data-action="addSfx"]`));
        });

        it("edits a description, adds an SFX unlocked (CS-D6), edits and removes it, kept after reopening", async () => {
          await withDetails();
          const { system, distinction } = pcSystem();
          const actor = await createCharacter(system);
          let sheet = await openSheet(actor);
          await toggleEdit(sheet);

          let updated = nextUpdate(actor);
          change(rowOf(sheet, distinction).querySelector("input.cp-description-input"), "  Saw far too much ");
          await updated;
          assert.equal(cultOf(actor).description, "Saw far too much");

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          rowOf(sheet, distinction).querySelector('[data-action="addSfx"]').click();
          await updated;
          assert.deepEqual(cultOf(actor).sfx, [{ text: "", unlocked: true }]);

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          change(rowOf(sheet, distinction).querySelector(".cp-sfx textarea"), "Spend a PP to know the cult's sign");
          await updated;
          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          change(rowOf(sheet, distinction).querySelector('.cp-sfx input[type="checkbox"]'), false);
          await updated;
          assert.deepEqual(cultOf(actor).sfx, [{ text: "Spend a PP to know the cult's sign", unlocked: false }]);

          await sheet.close({ animate: false });
          sheet = await openSheet(actor);
          assert.include(rowOf(sheet, distinction).querySelector(".cp-sfx").textContent, "know the cult's sign");
          assert.isNotNull(rowOf(sheet, distinction).querySelector(".cp-sfx .fa-lock"));

          await toggleEdit(sheet);
          await clickRemove(rowOf(sheet, distinction).querySelector('[data-action="removeSfx"]'), "no");
          await new Promise(resolve => setTimeout(resolve, 200));
          assert.lengthOf(cultOf(actor).sfx, 1, "no keeps the SFX");
          updated = nextUpdate(actor);
          await clickRemove(rowOf(sheet, distinction).querySelector('[data-action="removeSfx"]'), "yes");
          await updated;
          assert.deepEqual(cultOf(actor).sfx, []);
          assert.equal(cultOf(actor).description, "Saw far too much", "the rest of the entry is kept");
        });

        it("edits tags and a sub-trait's name and rating, and removes the sub-trait", async () => {
          await withDetails();
          const { system, distinction } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);

          let updated = nextUpdate(actor);
          const tags = rowOf(sheet, distinction).querySelector("string-tags");
          // Setting the element's value fires its own change event, which submits the form.
          tags.value = ["cult", "past"];
          await updated;
          assert.deepEqual(cultOf(actor).tags, ["cult", "past"]);

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          rowOf(sheet, distinction).querySelector('[data-action="addSubTrait"]').click();
          await updated;
          const sub = cultOf(actor).sub[0];
          assert.deepEqual(sub, { id: sub.id, name: game.i18n.localize("CORTEX.Sheet.NewTrait"), dice: [] });

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          change(rowOf(sheet, distinction).querySelector(`[data-sub-id="${sub.id}"] input.cp-sub-name`), "Hiding");
          await updated;
          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          change(rowOf(sheet, distinction).querySelector(`[data-sub-id="${sub.id}"] select`), "6");
          await updated;
          assert.deepEqual(cultOf(actor).sub, [{ id: sub.id, name: "Hiding", dice: [6] }]);

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          await clickRemove(rowOf(sheet, distinction).querySelector(`[data-sub-id="${sub.id}"] [data-action="removeSubTrait"]`), "yes");
          await updated;
          assert.deepEqual(cultOf(actor).sub, []);
          assert.deepEqual(cultOf(actor).tags, ["cult", "past"]);
        });

        it("adds, edits and removes a set's own SFX", async () => {
          await withDetails();
          const { system } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          await toggleEdit(sheet);
          const setSfx = () => sheet.element.querySelector(`fieldset[data-set-id="${DISTINCTIONS}"] .cp-set-sfx`);

          let updated = nextUpdate(actor);
          setSfx().querySelector('[data-action="addSetSfx"]').click();
          await updated;
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS].sfx, [{ text: "", unlocked: true }]);

          await nextRenderOrNow(sheet);
          updated = nextUpdate(actor);
          change(setSfx().querySelector("textarea"), "Once per session");
          await updated;
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS].sfx, [{ text: "Once per session", unlocked: true }]);
          assert.lengthOf(storedSystem(actor).traits[DISTINCTIONS].entries, 1, "the set's traits are kept");

          assert.isTrue(await sheet.removeSetSfx(DISTINCTIONS, 0));
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS].sfx, []);
        });
      });

      describe("editing a rating", () => {
        it("saves an edited rating through Actor#update, and it is there when the sheet is opened again", async () => {
          const { system, physical, social, orphan } = pcSystem();
          const actor = await createCharacter(system);
          const before = storedSystem(actor);
          const sheet = await openSheet(actor);

          let sent = null;
          const hookId = Hooks.on("preUpdateActor", (doc, changes) => { if ( doc.id === actor.id ) sent = changes; });
          try {
            dieInput(sheet, ATTRIBUTES, physical, 0).value = "10";
            await sheet.submit();
          }
          finally {
            Hooks.off("preUpdateActor", hookId);
          }

          // The write went through Actor#update as a replacement of the set's entries (ADR-037 point 3).
          assert.isNotNull(sent, "Actor#update was not called");
          assert.deepEqual(Object.keys(sent.system.traits), [ATTRIBUTES]);

          // Only Physical's rating changed; the entry the sheet doesn't show and Social's other
          // fields are as they were, and so are the other sets.
          const after = storedSystem(actor);
          const expected = foundry.utils.deepClone(before);
          expected.traits[ATTRIBUTES].entries[0].dice = [10];
          assert.deepEqual(after, expected);
          assert.deepEqual(after.traits[ATTRIBUTES].entries.map(e => e.id), [physical, orphan, social]);

          await sheet.close({ animate: false });
          assert.isFalse(sheet.rendered);
          const reopened = await openSheet(actor);
          assert.equal(dieInput(reopened, ATTRIBUTES, physical, 0).value, "10");

          // A new sheet instance reads it from the actor too, not from the closed sheet.
          const fresh = new CharacterSheet({ document: actor });
          try {
            await fresh.render({ force: true });
            assert.equal(dieInput(fresh, ATTRIBUTES, physical, 0).value, "10");
          }
          finally {
            await fresh.close({ animate: false });
          }
        });

        it("saves as soon as a die input changes", async () => {
          const { system, physical } = pcSystem();
          const actor = await createCharacter(system);
          const sheet = await openSheet(actor);
          const updated = nextUpdate(actor);
          const input = dieInput(sheet, ATTRIBUTES, physical, 0);
          input.value = "6";
          input.dispatchEvent(new Event("change", { bubbles: true }));
          await updated;
          assert.deepEqual(storedSystem(actor).traits[ATTRIBUTES].entries[0].dice, [6]);
        });

        it("adds a die through a several-dice set's blank input, and removes one by blanking it", async () => {
          const entryId = newId();
          await storeConfigWithMobKind();
          const actor = await createCharacter({ kindId: MOB_KIND, traits: { [MOB_TRAIT]: { entries: [
            { id: entryId, defId: null, name: "Thugs", dice: [6, 6], sfx: [] }
          ] } } });
          const sheet = await openSheet(actor);

          let rendered = nextRender(sheet);
          dieInput(sheet, MOB_TRAIT, entryId, 2).value = "6";
          await sheet.submit();
          await rendered;
          assert.deepEqual(storedSystem(actor).traits[MOB_TRAIT].entries[0].dice, [6, 6, 6]);
          assert.isNotNull(dieInput(sheet, MOB_TRAIT, entryId, 3), "a new blank input follows the dice");

          rendered = nextRender(sheet);
          dieInput(sheet, MOB_TRAIT, entryId, 0).value = "";
          await sheet.submit();
          await rendered;
          assert.deepEqual(storedSystem(actor).traits[MOB_TRAIT].entries[0].dice, [6, 6]);
        });

        it("refuses a rating its set doesn't allow before writing, shows why, and shows the stored rating again", async () => {
          const entryId = newId();
          await storeConfigWithMobKind();
          const actor = await createCharacter({ kindId: MOB_KIND, traits: { [MOB_TRAIT]: { entries: [
            { id: entryId, defId: null, name: "Thugs", dice: [6, 6], sfx: [] }
          ] } } });
          const sheet = await openSheet(actor);

          // Actor#update not being called at all shows the sheet's own check refused it; the
          // model's backstop would only refuse inside the update.
          let updateCalled = false;
          const update = actor.update;
          actor.update = function(...args) {
            updateCalled = true;
            return update.apply(this, args);
          };
          const rendered = nextRender(sheet);
          let shown;
          try {
            dieInput(sheet, MOB_TRAIT, entryId, 1).value = "8";
            shown = await errorsShownBy(() => sheet.submit());
            await rendered;
          }
          finally {
            delete actor.update;
          }

          // The mob trait needs dice of one size (TS-E02).
          assert.deepEqual(shown, [game.i18n.localize("CORTEX.Character.Errors.RATING_MIXED_SIZES")]);
          assert.isFalse(updateCalled, "Actor#update was called");
          assert.deepEqual(storedSystem(actor).traits[MOB_TRAIT].entries[0].dice, [6, 6]);
          assert.equal(dieInput(sheet, MOB_TRAIT, entryId, 1).value, "6");
        });
      });

      describe("an unlinked token's sheet (behaviours 12 and 19, CS-17)", () => {
        /** Turns the sheet's edit mode on or off through its header button. */
        async function toggleEdit(sheet) {
          const rendered = nextRender(sheet);
          sheet.element.querySelector('button[data-action="toggleEdit"]').click();
          await rendered;
        }

        /**
         * An unlinked token of a fresh player character (pcSystem) on a scratch scene; both go
         * with the batch's clean-up.
         * @returns {Promise<ReturnType<typeof pcSystem> & {actor: Actor, token: TokenDocument}>}
         */
        async function unlinkedToken() {
          const built = pcSystem();
          const actor = await createCharacter(built.system, "token base", { prototypeToken: { actorLink: false } });
          const scene = await getDocumentClass("Scene").create({
            name: "[Quench] character sheet", flags: { [SYSTEM_ID]: { [FLAG_KEY]: true } }
          });
          const tokenData = (await actor.getTokenDocument({ x: 0, y: 0 })).toObject();
          const [token] = await scene.createEmbeddedDocuments("Token", [tokenData]);
          return { ...built, actor, token };
        }

        /** @returns {object} the system data of a token's actor, as plain data */
        const tokenSystem = token => JSON.parse(JSON.stringify(token.actor.system.toObject()));

        /** @returns {object} the token's actor rebuilt from the stored base actor and delta, as a reload builds it */
        const rebuiltSystem = token => getDocumentClass("ActorDelta")
          .applyDelta(token.delta, game.actors.get(token.actorId)).system.toObject();

        it("copies a synthetic actor with its token delta and keeps the original token link", async () => {
          const { actor, token } = await unlinkedToken();
          const free = { id: newId(), name: "Only this token", dice: [10] };
          await token.actor.update({ "system.freeTraits": [free] });
          const before = token.delta.toObject();
          const copy = await token.actor.sheet.copyAs("gmc");
          assert.deepEqual(copy.system.toObject().freeTraits, [free]);
          assert.deepEqual(storedSystem(actor).freeTraits, []);
          assert.equal(token.actorId, actor.id);
          assert.deepEqual(token.delta.toObject(), before);
        });

        it("CS-17 edits the token's own actor; a set it clears is stored as {entries: []} and keeps its key (ADR-044)", async () => {
          const { actor, token, physical, distinction } = await unlinkedToken();
          assert.isTrue(token.actor.isToken);
          const sheet = await openSheet(token.actor);
          assert.instanceOf(sheet, CharacterSheet);
          assert.strictEqual(sheet.actor, token.actor);
          assert.notStrictEqual(sheet, actor.sheet, "the token's actor has a sheet of its own");

          // A rating edited on the token's sheet is the token's, not the base actor's.
          dieInput(sheet, ATTRIBUTES, physical, 0).value = "10";
          await sheet.submit();
          assert.deepEqual(tokenSystem(token).traits[ATTRIBUTES].entries[0].dice, [10]);
          assert.deepEqual(storedSystem(actor).traits[ATTRIBUTES].entries[0].dice, [8]);

          // Edit mode adds a distinction to the token's actor, then removes both of its distinctions.
          await nextRenderOrNow(sheet);
          await toggleEdit(sheet);
          const updated = nextUpdate(actor);
          sheet.element.querySelector(`fieldset[data-set-id="${DISTINCTIONS}"] [data-action="addTrait"]`).click();
          await updated;
          const added = tokenSystem(token).traits[DISTINCTIONS].entries[1];
          assert.deepInclude(added, { defId: null, dice: [8] });
          await nextRenderOrNow(sheet);
          const shown = await errorsShownBy(async () => {
            assert.isTrue(await sheet.removeTrait(DISTINCTIONS, distinction));
            assert.isTrue(await sheet.removeTrait(DISTINCTIONS, added.id));
          });
          assert.deepEqual(shown, [], "no removal of a set key was attempted");

          // The token's actor, its stored delta and the actor a reload builds all hold the emptied
          // set under its key; the base actor still has its distinction.
          const emptied = { shutDown: false, sfx: [], entries: [] };
          assert.deepEqual(tokenSystem(token).traits[DISTINCTIONS], emptied);
          assert.deepEqual(token.delta.toObject().system.traits[DISTINCTIONS].entries, [], "the delta holds the cleared list");
          assert.deepEqual(rebuiltSystem(token).traits[DISTINCTIONS], emptied);
          assert.deepEqual(storedSystem(actor).traits[DISTINCTIONS].entries.map(e => e.id), [distinction]);

          // Opened again, the token's sheet still shows the set, now without traits.
          await sheet.close({ animate: false });
          const reopened = await openSheet(token.actor);
          assert.deepEqual(setNames(reopened), ["Distinctions", "Attributes", "Skills"]);
          assert.lengthOf(reopened.element.querySelectorAll(`fieldset[data-set-id="${DISTINCTIONS}"] .cp-trait`), 0);
          assert.equal(dieInput(reopened, ATTRIBUTES, physical, 0).value, "10");
        });
      });
    },
    { displayName: "Cortex Prime: character sheet" }
  );
}
