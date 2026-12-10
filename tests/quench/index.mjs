/**
 * Quench test batches for the Cortex Prime system.
 *
 * Loaded dynamically by module/cortex-prime.mjs only when the Quench module is
 * active (dev world `cp-tests`). Not part of release builds.
 * Run from the Quench window, or from the console: `quench.runBatches("cortex-prime.**")`.
 * @module tests/quench
 */

import { registerActionOrderBatch } from "./action-order.mjs";
import { registerBuilderBatch } from "./builder.mjs";
import { registerCardBatch } from "./card.mjs";
import { registerCharacterMigrationBatch } from "./character-migration.mjs";
import { registerCharacterBatch } from "./character.mjs";
import { registerCharacterSheetBatch } from "./character-sheet.mjs";
import { registerChatBatch } from "./chat.mjs";
import { registerContestCardBatch } from "./contest-card.mjs";
import { registerContestEndingBatch } from "./contest-ending.mjs";
import { registerContestModelBatch } from "./contest-model.mjs";
import { registerContestRelayBatch } from "./contest-relay.mjs";
import { registerContestStartBatch } from "./contest-start.mjs";
import { registerDiceBatch } from "./dice.mjs";
import { registerEffectBatch } from "./effect.mjs";
import { registerGameConfigBatch } from "./game-config.mjs";
import { registerMigrationBatch } from "./migration.mjs";
import { registerPoolRollWarningsBatch } from "./poolroll-warnings.mjs";
import { registerPlotPointsBatch } from "./plot-points.mjs";
import { registerProposedTraitDataBatch } from "./proposed-trait-data.mjs";
import { registerRatingFieldBatch } from "./rating-field.mjs";
import { registerRerollBatch } from "./reroll.mjs";
import { registerRetireCharacterBatch } from "./retire-character.mjs";
import { registerSelectionBatch } from "./selection.mjs";
import { registerSheetPoolBatch } from "./sheet-pool.mjs";
import { registerTakenOutBatch } from "./taken-out.mjs";
import { registerTraitStoreBatch } from "./trait-store.mjs";

/**
 * Register all Cortex Prime batches with Quench.
 * @param {object} quench  The Quench API object passed to the `quenchReady` hook.
 */
export function registerQuenchBatches(quench) {
  registerChatBatch(quench);
  registerDiceBatch(quench);
  registerCardBatch(quench);
  registerSelectionBatch(quench);
  registerEffectBatch(quench);
  registerMigrationBatch(quench);
  registerPoolRollWarningsBatch(quench);
  registerRerollBatch(quench);
  registerBuilderBatch(quench);
  registerRatingFieldBatch(quench);
  registerCharacterMigrationBatch(quench);
  registerCharacterBatch(quench);
  registerCharacterSheetBatch(quench);
  registerSheetPoolBatch(quench);
  registerProposedTraitDataBatch(quench);
  registerContestModelBatch(quench);
  registerContestRelayBatch(quench);
  registerContestStartBatch(quench);
  registerContestCardBatch(quench);
  registerContestEndingBatch(quench);
  registerGameConfigBatch(quench);
  registerPlotPointsBatch(quench);
  registerTraitStoreBatch(quench);
  registerActionOrderBatch(quench);
  registerRetireCharacterBatch(quench);
  registerTakenOutBatch(quench);

  quench.registerBatch(
    "cortex-prime.smoke",
    ({ describe, it, assert }) => {
      describe("System bootstrap", () => {
        it("is the active game system", () => {
          assert.equal(game.system.id, "cortex-prime");
        });

        it("runs on the Foundry build the system is verified for", () => {
          assert.equal(game.release.version, game.system.compatibility.verified);
        });
      });
    },
    { displayName: "Cortex Prime: smoke" }
  );
}
