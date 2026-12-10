/**
 * Quench batch "cortex-prime.game-config": the game configuration world setting (Decisions
 * ADR-030, ADR-036, ADR-041, ADR-042), and the GM configuration app that edits it. Run as a
 * Gamemaster; the batch puts the stored configuration back as it found it.
 * @module tests/quench/game-config
 */

import GameConfigApp from "../../module/apps/game-config-app.mjs";
import GameConfigData from "../../module/data/settings/game-config.mjs";
import {
  GAME_CONFIG_SETTING, getGameConfig, isGameConfigInvalid, setGameConfig
} from "../../module/config/settings.mjs";
import { buildConfigExport, defaultGameConfig, validateGameConfig } from "../../module/rules/index.mjs";
import { getBank } from "../../module/plot-points/accounts.mjs";

/**
 * Waits until a check passes, for what the app does after an event it doesn't await.
 * @param {() => boolean} check
 * @param {number} [timeout] - milliseconds
 */
async function waitFor(check, timeout = 2000) {
  const start = Date.now();
  while ( !check() ) {
    if ( (Date.now() - start) > timeout ) throw new Error("timed out waiting for the configuration app");
    await new Promise(resolve => { setTimeout(resolve, 20); });
  }
}

/** @returns {string[]} the warnings the app shows, apart from its errors */
function warningsShown(app) {
  return [...app.element.querySelectorAll(".cp-config-warnings .notification.warning")].map(p => p.textContent.trim());
}

/** @returns {string[]} the errors the app shows, anywhere in the form */
function errorsShown(app) {
  return [...app.element.querySelectorAll(".error")].map(p => p.textContent.trim());
}

/** @returns {string[]} the errors the app shows inside one trait set's fieldset */
function setErrorsShown(app, setId) {
  return [...app.element.querySelectorAll(`fieldset[data-set-id="${setId}"] .error`)].map(p => p.textContent.trim());
}

/** Changes one field as the GM does; the app reads every change into its draft. */
function changeField(app, name, value) {
  const field = app.element.querySelector(`[name="${name}"]`);
  field.value = value;
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

/** @returns {Promise<void>} the app's Save action, run as its button runs it */
function save(app) {
  return app.options.actions.save.call(app, new PointerEvent("click"), app.element.querySelector('[data-action="save"]'));
}

/** @returns {unknown} one of the app's actions, run on the given button as a click runs it */
function runAction(app, button) {
  return app.options.actions[button.dataset.action].call(app, new PointerEvent("click"), button);
}

/**
 * @param {object} quench  The Quench API object passed to the `quenchReady` hook.
 */
export function registerGameConfigBatch(quench) {
  quench.registerBatch(
    "cortex-prime.game-config",
    ({ describe, it, assert, before, after }) => {
      let stored;
      before(() => { stored = getGameConfig(); });
      after(async () => { await game.settings.set("cortex-prime", GAME_CONFIG_SETTING, stored); });

      describe("registration", () => {
        it("is a world setting typed by GameConfigData and hidden from the core list", () => {
          const setting = game.settings.settings.get(`cortex-prime.${GAME_CONFIG_SETTING}`);
          assert.equal(setting.scope, "world");
          assert.equal(setting.type, GameConfigData);
          assert.isFalse(setting.config);
        });

        it("reads as plain data that the pure check accepts", () => {
          const config = getGameConfig();
          assert.isTrue(validateGameConfig(config).ok, JSON.stringify(validateGameConfig(config).errors));
        });
      });

      describe("the defaults (ADR-036)", () => {
        it("load through the model unchanged apart from empty definition lists on open sets", () => {
          const model = GameConfigData.fromSource(defaultGameConfig(), { strict: true });
          const expected = defaultGameConfig();
          for ( const set of expected.traitSets ) set.traits ??= [];
          // As stored: an omitted optional field is an undefined key in memory, absent in JSON.
          assert.deepEqual(JSON.parse(JSON.stringify(model.toObject())), expected);
        });

        it("migrate a version 1 configuration: the default scene distinctions set gets its feature (#101)", () => {
          const old = defaultGameConfig();
          old.schemaVersion = 1;
          for ( const set of old.traitSets ) delete set.features.sceneDistinctions;
          const model = GameConfigData.fromSource(old, { strict: true });
          const sets = model.toObject().traitSets;
          assert.equal(model.toObject().schemaVersion, 2);
          assert.deepEqual(sets.filter(set => set.features.sceneDistinctions).map(set => set.id), ["cpSetSceneDistin"]);
        });

        it("keep a stored configuration that fails as stored, marked invalid, instead of emptying lists", () => {
          const broken = defaultGameConfig();
          broken.traitSets[2].traits[0].id = "bad id";
          const model = GameConfigData.fromSource(broken);
          assert.isTrue(model.invalid);
          assert.equal(model.toObject().traitSets[2].traits.length, broken.traitSets[2].traits.length);
        });

        it("are stored once the game is ready, so later changes to the defaults leave this world alone", () => {
          assert.isDefined(game.settings.storage.get("world").getSetting(`cortex-prime.${GAME_CONFIG_SETTING}`));
        });
      });

      describe("writing", () => {
        it("adds a configurable Stress set to the PC layout only when the GM saves", async () => {
          await setGameConfig(defaultGameConfig());
          const app = new GameConfigApp();
          try {
            await app.render({ force: true });
            app.element.querySelector('[data-action="addHarmTrack"][data-feature="stress"]').click();
            await waitFor(() => app.element.querySelector('[name="mods.stress.enabled"]').checked);
            assert.isFalse(getGameConfig().mods.stress.enabled);
            await save(app);
            const config = getGameConfig();
            const set = config.traitSets.find(s => s.features.stress);
            assert.equal(set.traits[0].name, "Stress");
            assert.include(config.actorKinds[0].traitSetIds, set.id);
            assert.isTrue(config.mods.stress.enabled);

            // ADR-061: the Trauma set added next gets the Stress set's type names, so they pair.
            app.element.querySelector('[data-action="addHarmTrack"][data-feature="trauma"]').click();
            await waitFor(() => app.element.querySelector('[name="mods.trauma.enabled"]')?.checked);
            await save(app);
            const trauma = getGameConfig().traitSets.find(s => s.features.trauma);
            assert.equal(trauma.name, "Trauma");
            assert.deepEqual(trauma.traits.map(def => def.name), ["Stress"]);
          } finally {
            await app.close({ animate: false });
          }
        });

        it("stores a valid configuration and reads it back", async () => {
          const config = defaultGameConfig();
          config.traitSets[0].name = "Quench distinctions";
          const result = await setGameConfig(config);
          assert.isTrue(result.ok);
          assert.deepEqual(result.errors, []);
          assert.deepEqual(result.warnings, []);
          assert.equal(getGameConfig().traitSets[0].name, "Quench distinctions");
        });

        it("saves and loads a configuration with no prime sets, reporting its warning (ADR-041 point 5)", async () => {
          const config = defaultGameConfig();
          for ( const set of config.traitSets ) if ( set.role === "prime" ) set.role = "other";
          const warning = { code: "PRIME_SETS_TOO_FEW", path: "traitSets" };
          assert.isFalse(GameConfigData.fromSource(foundry.utils.deepClone(config)).invalid);
          const result = await setGameConfig(config);
          assert.isTrue(result.ok, JSON.stringify(result.errors));
          assert.deepEqual(result.errors, []);
          assert.deepEqual(result.warnings, [warning]);
          assert.isFalse(isGameConfigInvalid());
          const reloaded = getGameConfig();
          assert.deepEqual(reloaded.traitSets.map(s => s.role), config.traitSets.map(s => s.role));
          assert.deepEqual(validateGameConfig(reloaded).warnings, [warning]);
        });

        it("refuses an invalid configuration before writing, with every problem", async () => {
          const previous = getGameConfig();
          const config = defaultGameConfig();
          config.traitSets[1].usualMin = 7;
          config.actorKinds[0].traitSetIds.push("missingSet000000");
          const result = await setGameConfig(config);
          assert.isFalse(result.ok);
          assert.deepEqual(result.errors.map(e => e.code), ["INVALID_DIE_SIZE", "UNKNOWN_TRAIT_SET"]);
          assert.deepEqual(result.warnings, []);
          assert.deepEqual(getGameConfig(), previous);
        });

        it("returns the warnings with a refusal too (ADR-042)", async () => {
          const config = defaultGameConfig();
          config.traitSets[0].role = "other";
          config.actorKinds[0].traitSetIds.push("missingSet000000");
          const result = await setGameConfig(config);
          assert.isFalse(result.ok);
          assert.deepEqual(result.errors.map(e => e.code), ["UNKNOWN_TRAIT_SET"]);
          assert.deepEqual(result.warnings, [{ code: "DISTINCTIONS_SET_MISSING", path: "traitSets" }]);
        });

        it("documents Foundry's behaviour: a direct settings write of an invalid configuration throws", async () => {
          const config = defaultGameConfig();
          config.actorKinds[0].traitSetIds.push("missingSet000000");
          const previous = getGameConfig();
          let error = null;
          try { await game.settings.set("cortex-prime", GAME_CONFIG_SETTING, config); }
          catch( err ) { error = err; }
          assert.isNotNull(error);
          assert.include(String(error?.message), "UNKNOWN_TRAIT_SET");
          assert.deepEqual(getGameConfig(), previous);
        });
      });

      describe("the GM configuration app", () => {
        it("is the system's settings menu, restricted to GMs", () => {
          const menu = game.settings.menus.get("cortex-prime.gameConfigMenu");
          assert.equal(menu.type, GameConfigApp);
          assert.isTrue(menu.restricted);
        });

        it("renders one fieldset per trait set and per actor kind, with named inputs", async () => {
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            const config = getGameConfig();
            assert.equal(app.element.querySelectorAll("fieldset.cp-config-set").length, config.traitSets.length);
            assert.equal(app.element.querySelectorAll("fieldset.cp-config-kind").length, config.actorKinds.length);
            assert.isNotNull(app.element.querySelector('input[name="traitSets.0.name"]'));
            assert.isNotNull(app.element.querySelector(`input[name="actorKinds.0.sets.${config.traitSets[0].id}"]`));
          }
          finally {
            await app.close();
          }
        });

        it("shows the draft's warnings apart from its errors as soon as a change brings one (ADR-041 point 4)", async () => {
          await setGameConfig(defaultGameConfig());
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            assert.deepEqual(warningsShown(app), []);
            changeField(app, "traitSets.0.role", "other");
            await waitFor(() => warningsShown(app).length > 0);
            assert.deepEqual(warningsShown(app), [game.i18n.localize("CORTEX.Config.Warnings.DISTINCTIONS_SET_MISSING")]);
            assert.deepEqual(errorsShown(app), []);
          }
          finally {
            await app.close();
          }
        });

        it("saves a draft that only has warnings, and keeps showing them (ADR-041 point 4)", async () => {
          await setGameConfig(defaultGameConfig());
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            changeField(app, "traitSets.0.role", "other");
            await waitFor(() => warningsShown(app).length > 0);
            await save(app);
            assert.equal(getGameConfig().traitSets[0].role, "other");
            assert.isFalse(isGameConfigInvalid());
            await app.render(); // queued behind the render Save started, so the checks read its result
            assert.deepEqual(warningsShown(app), [game.i18n.localize("CORTEX.Config.Warnings.DISTINCTIONS_SET_MISSING")]);
            assert.deepEqual(errorsShown(app), []);
          }
          finally {
            await app.close();
          }
        });

        it("refuses a draft with an error, marking it in its set apart from the warnings", async () => {
          await setGameConfig(defaultGameConfig());
          const previous = getGameConfig();
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            changeField(app, "traitSets.0.role", "other");
            await waitFor(() => warningsShown(app).length > 0);
            changeField(app, "traitSets.1.name", "");
            await save(app);
            await app.render();
            assert.deepEqual(setErrorsShown(app, previous.traitSets[1].id), [game.i18n.localize("CORTEX.Config.Errors.INVALID_TRAIT_SET")]);
            assert.lengthOf(errorsShown(app), 1);
            assert.deepEqual(warningsShown(app), [game.i18n.localize("CORTEX.Config.Warnings.DISTINCTIONS_SET_MISSING")]);
            assert.deepEqual(getGameConfig(), previous);
          }
          finally {
            await app.close();
          }
        });

        it("keeps an error on the entry that has it after a move, and clears it once fixed", async () => {
          await setGameConfig(defaultGameConfig());
          const [first, second] = getGameConfig().traitSets;
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            changeField(app, "traitSets.1.name", "");
            await save(app);
            await app.render();
            assert.lengthOf(setErrorsShown(app, second.id), 1);
            runAction(app, app.element.querySelector(`fieldset[data-set-id="${second.id}"] [data-action="moveSet"][data-delta="-1"]`));
            await app.render();
            assert.equal(app.element.querySelector("fieldset.cp-config-set").dataset.setId, second.id);
            assert.lengthOf(setErrorsShown(app, second.id), 1);
            assert.deepEqual(setErrorsShown(app, first.id), []);
            changeField(app, "traitSets.0.name", "Renamed");
            await waitFor(() => errorsShown(app).length === 0);
          }
          finally {
            await app.close();
          }
        });

        it("shows a set's trait list as soon as the set is switched to a fixed list", async () => {
          await setGameConfig(defaultGameConfig());
          const open = getGameConfig().traitSets[0];
          assert.equal(open.list, "open");
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            const addTrait = () => app.element.querySelector(`fieldset[data-set-id="${open.id}"] [data-action="addTrait"]`);
            assert.isNull(addTrait());
            changeField(app, "traitSets.0.list", "fixed");
            await waitFor(() => addTrait() !== null);
          }
          finally {
            await app.close();
          }
        });
      });

      describe("export and import (M5 · MS-D5, MS-D6)", () => {
        it("saves the Rating Distinctions checkbox in either direction", async () => {
          await setGameConfig(defaultGameConfig());
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            for ( const enabled of [true, false] ) {
              const field = app.element.querySelector('[name="mods.ratingDistinctions.enabled"]');
              assert.equal(field.checked, !enabled);
              field.click();
              await waitFor(() => app.draft.mods.ratingDistinctions.enabled === enabled);
              assert.equal(getGameConfig().mods.ratingDistinctions.enabled, !enabled);
              await save(app);
              await app.render();
              assert.equal(getGameConfig().mods.ratingDistinctions.enabled, enabled);
            }
          }
          finally {
            await app.close();
          }
        });

        it("offers Export and Import buttons", async () => {
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            assert.isNotNull(app.element.querySelector('[data-action="exportConfig"]'));
            assert.isNotNull(app.element.querySelector('[data-action="importConfig"]'));
          }
          finally {
            await app.close();
          }
        });

        it("loads an exported configuration into the draft, and stores it only on Save", async () => {
          await setGameConfig(defaultGameConfig());
          const exported = defaultGameConfig();
          exported.traitSets[0].name = "Imported name";
          exported.mods.ratingDistinctions.enabled = true;
          exported.mods.startingPlotPoints.enabled = true;
          exported.mods.staticDifficulty.enabled = true;
          exported.mods.statementsAsDistinctionAlternates.enabled = true;
          exported.mods.roles.enabled = true;
          exported.traitSets[1].features.roles = true;
          exported.traitSets = exported.traitSets.filter(set => set.id !== exported.traitSets.at(-1).id);
          exported.actorKinds = exported.actorKinds.map(kind => ({
            ...kind, traitSetIds: kind.traitSetIds.filter(id => exported.traitSets.some(set => set.id === id))
          }));
          const actor = await Actor.implementation.create({
            name: "[Quench] import check", type: "character", system: { kindId: getGameConfig().actorKinds[0].id }
          });
          const before = foundry.utils.deepClone(actor.system.toObject().traits);
          const bank = getBank();
          const ledger = () => game.messages.filter(m => m.type === "plotPoints").map(m => m.id);
          const previousEntries = ledger();
          const app = new GameConfigApp();
          let pc, player;
          try {
            pc = await Actor.implementation.create({ name: "[Quench] import wallet", type: "pc", system: { plotPoints: 3 } });
            player = await getDocumentClass("User").create({
              name: "[Quench] import player", role: CONST.USER_ROLES.PLAYER, character: pc.id
            });
            await app.render({ force: true });
            const result = await app.importText(buildConfigExport(exported, "test"));
            assert.isTrue(result.ok);
            assert.equal(app.draft.traitSets[0].name, "Imported name");
            assert.isTrue(app.draft.mods.startingPlotPoints.enabled);
            assert.isFalse(getGameConfig().mods.startingPlotPoints.enabled);
            assert.equal(pc.system.plotPoints, 3);
            assert.equal(getBank(), bank);
            assert.deepEqual(ledger(), previousEntries);
            assert.notEqual(getGameConfig().traitSets[0].name, "Imported name", "nothing is stored before Save");
            await save(app);
            assert.equal(getGameConfig().traitSets[0].name, "Imported name");
            assert.isTrue(getGameConfig().mods.ratingDistinctions.enabled, "RD-06");
            assert.isTrue(getGameConfig().mods.startingPlotPoints.enabled, "SP-04");
            assert.isTrue(getGameConfig().mods.staticDifficulty.enabled, "SD-05");
            assert.isTrue(getGameConfig().mods.statementsAsDistinctionAlternates.enabled, "SA-04");
            assert.isTrue(getGameConfig().mods.roles.enabled, "RO-06");
            assert.isTrue(getGameConfig().traitSets[1].features.roles, "RO-06");
            assert.equal(pc.system.plotPoints, 3);
            assert.equal(getBank(), bank);
            assert.deepEqual(ledger(), previousEntries);
            assert.lengthOf(getGameConfig().traitSets, exported.traitSets.length);
            assert.deepEqual(actor.system.toObject().traits, before, "actors are never rewritten (ADR-037)");
          }
          finally {
            await app.close();
            await player?.delete();
            await pc?.delete();
            await actor.delete();
          }
        });

        it("leaves the draft unchanged for a file that isn't an export or comes from a newer schema", async () => {
          await setGameConfig(defaultGameConfig());
          const app = new GameConfigApp();
          await app.render({ force: true });
          try {
            const draft = app.draft;
            assert.deepEqual(await app.importText("not json"), { ok: false, code: "EXPORT_NOT_JSON" });
            assert.deepEqual(await app.importText(JSON.stringify(defaultGameConfig())), { ok: false, code: "EXPORT_WRONG_FORMAT" });
            const newer = JSON.parse(buildConfigExport(defaultGameConfig(), "test"));
            newer.config.schemaVersion += 1;
            assert.deepEqual(await app.importText(JSON.stringify(newer)), { ok: false, code: "SCHEMA_VERSION_TOO_NEW" });
            assert.deepEqual(app.draft, draft);
          }
          finally {
            await app.close();
          }
        });
      });
    },
    { displayName: "Cortex Prime: game configuration setting" }
  );
}
