/**
 * Actor sub-type "character" (Decisions ADR-031): every actor is a character, and `kindId` names
 * its actor kind in the game configuration. Traits are plain data grouped by trait-set id
 * (ADR-032), and each rating is a list of dice (ADR-033). Loading checks the schema only
 * (ADR-037): shapes, die sizes and id formats. Loading never looks up the game configuration, so
 * a kind, set or definition id that matches nothing is kept as stored (TS-E03, TS-E04).
 *
 * Editing checks what changes against the current game configuration (ADR-037 points 2 and 3):
 * `_preUpdate` runs on every `Actor#update`, as the backstop behind our apps, which check before
 * writing themselves. The decision is the pure checkCharacterUpdate; this model only feeds it. It
 * also refuses a die size that doesn't exist in a preChallengeDice or a sub-trait's rating that
 * the edit sets (TS-E01), and a plain field the schema couldn't store, such as an SFX without its
 * unlocked flag (ADR-046 point 4). Foundry would otherwise drop the list holding either without
 * an error, and with it the rest of that set's changes.
 *
 * The fields follow the Traits & Trait Sets spec's data shapes. A set holds its shut-down flag, its
 * own SFX and its entries; an entry holds its id, definition id, name and rating, and may hold a description,
 * a statement and its challenge, SFX, tags, sub-traits and a shut-down reason. Free traits hold an
 * id, a name and a rating, which may be several dice (a boss's trait, ADR-040). Fields the spec
 * marks optional stay absent until set, never null or "": the pure statement functions read an
 * absent `challenged` or `shutDown` as "no", and remove them when a challenge is resolved.
 * Booleans are never converted (StrictBooleanField). Foundry's cleaning drops anything else, and a
 * set key that isn't a 16-character id.
 *
 * The fields added after schema version 1 are all optional or have a default that cleaning fills
 * in when an actor loads, so actors stored before them load unchanged and no migration step is
 * needed (a step must never fill defaults: module/data/migration-runner.mjs). The version stays 1
 * until a stored field changes its shape or meaning; every such change gets a step in
 * CHARACTER_MIGRATIONS, which migrateData runs (ADR-045).
 * @module data/actor/character
 */

import { ratingField } from "../fields/rating-field.mjs";
import { checkMigrations, defineMigrations, migrateSourceInPlace } from "../migration-runner.mjs";
import StrictBooleanField from "../fields/strict-boolean-field.mjs";
import { getGameConfig } from "../../config/settings.mjs";
import { startingFixedTraits } from "../../rules/actor-layout.mjs";
import { SHUT_DOWN_REASONS } from "../../rules/statements.mjs";
import { checkCharacterUpdate, diffCharacterTraits, validateEntryFields, validateRating } from "../../rules/traits.mjs";

const { ArrayField, NumberField, SchemaField, StringField, TypedObjectField } = foundry.data.fields;
const { isValidId } = foundry.data.validators;

/** Options for a field that stays absent until it is set (the spec's optional fields). */
const OPTIONAL = Object.freeze({ required: false, nullable: false, initial: undefined });

/** The current character schema version. */
export const CHARACTER_SCHEMA_VERSION = 1;

/** Migrations of stored character data; version 1 is the first schema, so there are none yet. */
export const CHARACTER_MIGRATIONS = defineMigrations([]);

// The schema version has two sources, the constant and the list; a step added without bumping
// the constant would make every stored character too new, so this fails at load instead.
if ( checkMigrations(CHARACTER_MIGRATIONS).value !== CHARACTER_SCHEMA_VERSION ) {
  throw new Error("CHARACTER_SCHEMA_VERSION must match the last character migration");
}

/**
 * An id in Foundry's 16-character alphanumeric format, as foundry.utils.randomID() makes them. Used
 * for kinds, trait sets, definitions and entries alike.
 * @param {object} [options] - StringField options that replace the defaults
 * @returns {foundry.data.fields.StringField}
 */
function idField(options = {}) {
  return new StringField({
    required: true, blank: false, validate: isValidId, validationError: "must be a 16-character alphanumeric id",
    ...options
  });
}

/** @returns {Record<string, DataField>} one SFX: text only in M1, locked or unlocked (ADR-035) */
function sfxSchema() {
  return {
    text: new StringField({ required: true, blank: true, initial: "" }),
    // No default: the books leave it to the game whether an SFX starts locked (ADR-046 point 3).
    unlocked: new StrictBooleanField({ required: true, initial: undefined })
  };
}

/** @returns {Record<string, DataField>} a trait attached to a trait, such as a specialty (rule 19) */
function subTraitSchema() {
  return {
    id: idField(),
    name: new StringField({ required: true, blank: true, initial: "" }),
    dice: ratingField()
  };
}

/** @returns {Record<string, DataField>} one trait in a set (the spec's data shapes) */
function traitEntrySchema() {
  return {
    id: idField(),
    // The definition in a fixed set; null in an open set (ADR-034).
    defId: idField({ nullable: true, initial: null }),
    // The trait's name in an open set; in a fixed set a snapshot kept as fallback data.
    name: new StringField({ required: true, blank: true, initial: "" }),
    dice: ratingField(),
    // A distinction's descriptive line, a talent's description (rules 13 and 20).
    description: new StringField({ ...OPTIONAL, blank: true }),
    highlights: new SchemaField({
      setId: idField(), traitIds: new ArrayField(idField(), { required: true })
    }, { ...OPTIONAL }),
    highlightsApplied: new StrictBooleanField({ ...OPTIONAL }),
    // (MOD) Stress and Trauma: stressed out of the scene, or out of the game (ADR-061).
    takenOut: new StrictBooleanField({ ...OPTIONAL }),
    // (MOD) Trait Statements (rule 16): the statement, whether it is challenged and not yet
    // resolved, and the rating from before the first unresolved challenge (RQ-022).
    statement: new StringField({ ...OPTIONAL, blank: true }),
    challenged: new StrictBooleanField({ ...OPTIONAL }),
    preChallengeDice: ratingField({ ...OPTIONAL }),
    sfx: new ArrayField(new SchemaField(sfxSchema())),
    // Plain-text tags, such as a resource's or an ability's (rules 18 and 20).
    tags: new ArrayField(new StringField({ required: true, blank: true }), { ...OPTIONAL }),
    sub: new ArrayField(new SchemaField(subTraitSchema()), { ...OPTIONAL }),
    // A signature asset lost in play, and its dice from before the first loss (A&C rule 12,
    // RQ-051); null once recovered. A relationship bought for the session (rule 15). ADR-058.
    lost: new SchemaField({
      outOfAction: new StrictBooleanField({ required: true, initial: undefined }),
      preLossDice: ratingField()
    }, { ...OPTIONAL, nullable: true }),
    sessionOnly: new StrictBooleanField({ ...OPTIONAL }),
    // Shut down by hand, or by a challenge of a d4 trait (rule 15, RQ-021).
    shutDown: new SchemaField(
      { reason: new StringField({ required: true, choices: SHUT_DOWN_REASONS }) },
      { ...OPTIONAL }
    )
  };
}

/** @returns {Record<string, DataField>} one free trait, which belongs to no set (TS-22) */
function freeTraitSchema() {
  return {
    id: idField(),
    name: new StringField({ required: true, blank: true, initial: "" }),
    dice: ratingField()
  };
}

/**
 * System data for a "character" actor: its kind, its traits by set, and its free traits.
 */
export default class CharacterData extends foundry.abstract.TypeDataModel {

  /**
   * The migrations migrateData runs. A static property, so that the Quench batch that proves the
   * framework can put a test-only step in place while it runs and put this list back afterwards
   * (ADR-045 point 3). Nothing else may change it.
   * @type {readonly import("../migration-runner.mjs").Migration[]}
   */
  static migrations = CHARACTER_MIGRATIONS;

  /**
   * Brings stored character data up to the current schema (module/data/migration-runner.mjs).
   * Foundry calls this with its cleaning options on world load and creation (full data) and on
   * every update (`partial` true); partial data without a version is left as it is.
   * @override
   * @param {object} source
   * @param {object} [options] - Foundry's cleaning options
   * @returns {object} the same source
   */
  static migrateData(source, options) {
    super.migrateData(source, options);
    return migrateSourceInPlace(source, this.migrations, { partial: options?.partial === true });
  }

  /**
   * Tells the pure update builder which values are Foundry's update operators
   * (common/data/operators.mjs).
   * @param {unknown} value
   * @returns {{deletion: true}|{replacement: unknown}|null}
   */
  static operatorOf(value) {
    const { DataFieldOperator, ForcedDeletion, ForcedReplacement } = foundry.data.operators;
    if ( value instanceof ForcedDeletion ) return { deletion: true };
    if ( value instanceof ForcedReplacement ) return { replacement: DataFieldOperator.get(value) };
    return null;
  }

  /**
   * The edit-time backstop (ADR-037 point 3): an update whose trait changes fail the checks
   * against the game configuration is cancelled as a whole, with the code shown as a
   * notification, instead of Foundry's silent drop of an invalid list entry. Foundry calls this
   * for a linked actor's update and for `token.actor.update` on an unlinked token alike
   * (client/documents/abstract/client-document.mjs `_preUpdate`); writes straight to a token's
   * delta don't come here (point 7). Only an operation whose action is "update" is checked;
   * what counts as loading gets no check (point 4): a replacing update (`recursive: false`, or a
   * forced replacement of the whole system data, which is what Foundry turns `recursive: false`
   * into and which counts as replacing under ADR-043, so checkCharacterUpdate passes it; a forced
   * replacement of only part of the system data is an edit and is checked) and the restore of an
   * unlinked token's delta, which Foundry runs as a pre-update with the base actor's data from a
   * delete (client/documents/actor-delta.mjs `_preDelete`). Stored data that is already malformed
   * is left to Foundry's own checks, so a GM can still repair it (`game.actors.getInvalid`); only
   * new problems in a change are refused. Changes made later by other modules' `preUpdateActor`
   * hooks are not seen here (point 7). On an unlinked token's actor (`Actor#isToken`), an update
   * that removes a trait set is refused too, because the token's delta can't store the removal
   * (ADR-044).
   * @override
   * @param {object} changes - the cleaned changes to the actor
   * @param {object} options - the update operation's options
   * @param {foundry.documents.BaseUser} user
   * @returns {Promise<boolean|void>} false to cancel the update
   */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate(changes, options, user);
    if ( allowed === false ) return false;
    if ( (options.recursive === false) || (options.action !== "update") ) return;
    if ( !("system" in changes) ) return;
    const current = this.toObject();
    if ( !diffCharacterTraits(current, current).ok || !validateEntryFields(current, current).ok ) return;
    const result = checkCharacterUpdate(current, changes.system, getGameConfig(), {
      operatorOf: CharacterData.operatorOf, unlinkedToken: this.parent?.isToken === true
    });
    if ( result.ok ) return;
    const key = `CORTEX.Character.Errors.${result.code}`;
    ui.notifications.error(game.i18n.has(key) ? game.i18n.localize(key) : result.code);
    return false;
  }

  /** @override */
  static defineSchema() {
    return {
      schemaVersion: new NumberField({
        required: true, nullable: false, integer: true, min: 1, initial: CHARACTER_SCHEMA_VERSION
      }),
      // Null until a kind is assigned.
      kindId: idField({ nullable: true, initial: null }),
      traits: new TypedObjectField(
        new SchemaField({
          // The whole set shut down, a flag set and cleared by hand (rule 15).
          shutDown: new StrictBooleanField({ required: true, initial: false }),
          // The set's own SFX, such as a power set's (rule 14, ADR-046 point 5).
          sfx: new ArrayField(new SchemaField(sfxSchema())),
          entries: new ArrayField(new SchemaField(traitEntrySchema()))
        }),
        { validateKey: isValidId }
      ),
      freeTraits: new ArrayField(new SchemaField(freeTraitSchema()))
    };
  }
}

/** The recorded balance is independent of a pending pool preview. */
export class PlayerCharacterData extends CharacterData {
  static defineSchema() {
    return {
      ...super.defineSchema(),
      plotPoints: new NumberField({ required: true, nullable: false, integer: true, min: 0, initial: 0 })
    };
  }

  /**
   * A new PC stores its fixed sets' traits at each set's starting rating (startingFixedTraits),
   * so they count as ordinary ratings from the start instead of as the fallback die. A game
   * configuration that can't be read adds nothing.
   * @override
   */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if ( allowed === false ) return false;
    let config;
    try {
      config = getGameConfig();
    } catch( err ) {
      console.error(err);
      return;
    }
    const added = startingFixedTraits(this.toObject(), config, () => foundry.utils.randomID());
    if ( !Object.keys(added).length ) return;
    this.parent.updateSource({ system: { traits: added } });
  }
}

/** Special ratings use normal free-trait entries so their stable source ids work in every pool. */
export class GmcData extends CharacterData {
  static defineSchema() {
    return {
      ...super.defineSchema(),
      blocks: new ArrayField(new StringField({ required: true, blank: false })),
      mobTraitId: idField({ nullable: true, initial: null }),
      bossTraitId: idField({ nullable: true, initial: null }),
      // An extra's single die (p. 116). Added after schema version 1 with a null default.
      extraTraitId: idField({ nullable: true, initial: null }),
      sfx: new ArrayField(new SchemaField(sfxSchema()))
    };
  }

  static validateJoint(data) {
    super.validateJoint(data);
    const mob = data.freeTraits.find(entry => entry.id === data.mobTraitId);
    if ( mob ) {
      const rating = validateRating(mob.dice, { sameSizeDice: true });
      if ( !rating.ok ) throw new Error(game.i18n.localize(`CORTEX.Character.Errors.${rating.code}`));
    }
    const extra = data.freeTraits.find(entry => entry.id === data.extraTraitId);
    if ( extra ) {
      const rating = validateRating(extra.dice, { multiDice: false });
      if ( !rating.ok ) throw new Error(game.i18n.localize(`CORTEX.Character.Errors.${rating.code}`));
    }
  }

  async _preUpdate(changes, options, user) {
    if ( !user.isGM && changes.system && ["blocks", "mobTraitId", "bossTraitId", "extraTraitId"].some(key => key in changes.system) ) {
      return false;
    }
    return super._preUpdate(changes, options, user);
  }
}
