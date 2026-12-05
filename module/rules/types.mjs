/**
 * Shared JSDoc typedefs for the rules engine (Dice & Pools, Tests & Contests and Traits & Trait
 * Sets specs). Pure data shapes only: nothing here decides an outcome, so there is nothing to
 * unit test beyond the DIE_SIZES constant.
 * @module rules/types
 */

/**
 * What new engine functions return instead of throwing (Decisions ADR-025): the value, or the
 * upper-case code of the first check that failed.
 * @template T
 * @typedef {{ok: true, value: T} | {ok: false, code: string}} EngineResult
 */

/**
 * One of the five sizes on the step ladder (rule 1).
 * @typedef {4|6|8|10|12} DieSize
 */

/** The step ladder, smallest to largest (rule 2). */
export const DIE_SIZES = Object.freeze(/** @type {DieSize[]} */ ([4, 6, 8, 10, 12]));

/**
 * The shut-down reason a statement challenge sets on a d4 trait (Traits & Trait Sets data
 * shapes; RQ-021). Exported from module/rules/statements.mjs too.
 */
export const STATEMENT_SHUT_DOWN_REASON = "statementChallenged";

/** The shut-down reasons a trait entry can store (Traits & Trait Sets data shapes; rule 15). */
export const SHUT_DOWN_REASONS = Object.freeze(["manual", STATEMENT_SHUT_DOWN_REASON]);

/**
 * Where a pool die came from: a trait, an asset, an SFX, a complication, a doom die, a custom
 * die added by hand, and so on. Only ever referenced by a PoolDie, never mutated through one
 * (overflow and doubled dice carry their origin die's source, but stepping or doubling a pool
 * die never changes the source itself).
 * @typedef {Object} DieSource
 * @property {string} kind - e.g. "trait", "asset", "sfx", "complication", "doom", "difficulty",
 *   "custom"
 * @property {string} [actorId]
 * @property {string} [traitId]
 * @property {string} label - display label for the chat card
 */

/**
 * One die in an unrolled pool (rule 5).
 * @typedef {Object} PoolDie
 * @property {string} id - unique within the pool, stable across steps/doubling (DP-E03)
 * @property {DieSize} size
 * @property {DieSource} source
 * @property {'rating'|'doubled'|'bonus'|'overflow'} origin - "overflow" is a d6 added when a
 *   d12 pool die is stepped up (rule 4); it carries the stepped die's source
 */

/**
 * A PoolDie after rolling: its result, whether it is a hitch, and whether it is still
 * available for the roller to pick.
 * @typedef {Object} RolledDie
 * @property {string} id
 * @property {DieSize} size
 * @property {DieSource} source
 * @property {string} origin
 * @property {number} result - a whole number from 1 to `size` (rule 1, DP-12)
 * @property {boolean} hitch - true when `result` is 1 (rule 10)
 * @property {'available'|'unavailable'|'hitch-activated'} state - "unavailable" is a die
 *   otherwise spoken for (DP-E04); "hitch-activated" is a hitch already spent on another
 *   effect, so it can no longer be rerolled (rule 26, DP-28)
 */

/**
 * The roller's picks for one roll: which results form the total, which dice are effect dice,
 * and how many extra results/effect dice were paid for with Plot Points (Plot Points spec owns
 * the spend; this engine only takes the paid-for count as input).
 * @typedef {Object} Selection
 * @property {string[]} totalIds - RolledDie ids summed for the total (rule 12)
 * @property {string[]} effectDieIds - RolledDie ids chosen as effect dice (rule 18)
 * @property {number} extraResultsPaid - extra results added to the total beyond keepLimit
 *   (rule 14)
 * @property {number} extraEffectDicePaid - extra effect dice beyond the first (rule 21)
 * @property {number} [keepLimit=2] - how many results make up the total before PP; 1 under
 *   rule 15
 */

/**
 * One effect die in a Resolution. `dieId` is null when the slot had no eligible die left and
 * defaulted instead: to a d4 normally (rule 20, rule 21, RQ-002), or to a d6 for a second
 * effect die from an effect-die overflow (rule 22, RQ-003, RQ-007).
 * @typedef {Object} EffectDieEntry
 * @property {string} id - "e1", "e2", ... in the order the entries were created; never reused
 *   within a roll, and separate from the rolled die's own id (ADR-026)
 * @property {'rolled'|'default'|'overflow'} kind - a rolled die, the d4 default (rule 20,
 *   rule 21), or the new d6 from an overflow choice (rule 22)
 * @property {DieSize} size
 * @property {string|null} dieId
 * @property {boolean} isDefault - true for the "default" and "overflow" kinds
 */

/**
 * What the roller may do when an effect die is stepped past d12 (rule 22): take any eligible
 * leftover die as a second effect die at its own size, take a new d6 as a second effect die, or
 * take the opponent out at once. `cause` only affects display and RQ tagging (RQ-005): the
 * options themselves are identical whether a heroic success or an SFX caused the overflow.
 * @typedef {Object} OverflowOptions
 * @property {'heroic'|'other'} cause
 * @property {{dieId: string, size: DieSize}[]} leftovers - every eligible unused die (not a
 *   hitch, available, not in the total, not already an effect die, not in consumedDieIds), in
 *   roll order; empty when none (RQ-003, RQ-007, DP-24c)
 * @property {6} newDie
 * @property {true} takeOutAvailable
 */

/**
 * The roller's pick among the OverflowOptions.
 * @typedef {Object} OverflowChoice
 * @property {'leftover'|'new-d6'|'take-out'} kind
 * @property {string} [dieId] - required when kind is "leftover"; must be one of options.leftovers
 */

/**
 * A pending overflow choice for one effect die (rule 22): which effect die overflowed, why, and
 * the options offered. Cleared by applyOverflowChoice once the roller picks.
 * @typedef {Object} OverflowSignal
 * @property {string} effectId - the id of the overflowing EffectDieEntry (ADR-026)
 * @property {'heroic'|'other'} cause
 * @property {OverflowOptions} options
 */

/**
 * The outcome of a validated Selection against a RolledDie list.
 * @typedef {Object} Resolution
 * @property {number} total - 0 for a botch (rule 11)
 * @property {string[]} totalIds - which RolledDie ids summed to `total`, kept around for
 *   working out leftovers and for display (added 2026-10-13)
 * @property {EffectDieEntry[]} effectDice
 * @property {string[]} consumedDieIds - rolled dice whose effect die was stepped down and
 *   removed; they stay used up and are never offered again (rule 23, DP-24c; added 2026-10-18)
 * @property {number} nextEffectNumber - the number for the next effect id (`e<n>`); it only
 *   goes up, so a removed entry's id is never reused (ADR-026)
 * @property {string[]} hitchIds
 * @property {boolean} botch
 * @property {boolean} takeOut - true once the take-out/victory option is chosen (rule 22;
 *   added 2026-10-13)
 * @property {OverflowSignal|null} overflow
 */

/**
 * A test's difficulty level on the chart (Tests & Contests rule 5).
 * @typedef {'veryEasy'|'easy'|'challenging'|'hard'|'veryHard'} DifficultyLevel
 */

/**
 * The outcome of a test (Tests & Contests rules 8, 10-11).
 * @typedef {Object} TestOutcome
 * @property {boolean} success - the total beat the difficulty
 * @property {number} margin - total minus difficulty; negative on a failure
 * @property {boolean} heroic - margin of 5 or more
 * @property {number} heroicSteps - one per full 5 points of margin
 */

/**
 * The heroic steps a success earned, and the effect die that took them, if any (ADR-023).
 * A TestOutcome and a ContestState both carry these fields.
 * @typedef {Object} HeroicRecord
 * @property {number} heroicSteps
 * @property {string|null} [heroicAppliedTo] - an effect id; missing or null until applied
 */

/**
 * The two sides of a contest (Tests & Contests rule 14).
 * @typedef {'initiator'|'opposition'} ContestSide
 */

/**
 * One effect die of a contest roll, as it stands after heroic steps and overflow choices
 * (ADR-027), named by its stable effect id (ADR-026).
 * @typedef {Object} ContestEffect
 * @property {string} id
 * @property {DieSize} size
 */

/**
 * A contest roll's effect die past d12 (Dice & Pools rule 22), and how it was answered. It stays
 * open until the contest is decided, and only the winner's last roll answers it; an open record
 * on any other roll stays as stored (Tests & Contests rule 21, RQ-018, ADR-028).
 * @typedef {Object} ContestOverflow
 * @property {string} effectId - the effect die that went past d12
 * @property {'heroic'|'other'} cause - kept as it was when heroic steps join the record (RQ-023)
 * @property {'leftover'|'new-d6'|'take-out'|null} kind - the OverflowChoice kind; null while open
 * @property {string|null} dieId - the leftover die taken, when kind is "leftover"
 */

/**
 * The roller's pick for an open overflow of the winner's last roll (ADR-028, Step 4.3.4).
 * `effectId` names the overflowing die; it may be left out while only one record is open.
 * @typedef {OverflowChoice & {effectId?: string}} ContestOverflowChoice
 */

/**
 * One roll of a contest, the contest's own copy of a confirmed poolRoll (ADR-027). A test keeps its
 * roll in the same shape, with side "roller" (ADR-020).
 * @typedef {Object} ContestRoll
 * @property {ContestSide|TestSide} side
 * @property {number} total
 * @property {ContestEffect[]} effects - empty for a typed total (ADR-021)
 * @property {ContestOverflow[]} overflows - its effect dice past d12, in the order they opened:
 *   the pool roll's first, then one opened by the heroic steps; empty when none (ADR-028)
 * @property {{dieId: string, size: DieSize}[]} leftovers - the pool roll's eligible unused dice,
 *   taken when the roll is added, for rule 22's leftover option; a leftover taken for an
 *   overflow leaves the list (ADR-028, Step 4.3.4)
 * @property {number} nextEffectNumber - the pool roll's number for its next effect id (`e<n>`),
 *   so a new effect die never reuses an id (ADR-026); for a roll added without it, one more than
 *   its highest effect number, or 1
 * @property {string|null} messageRef - the poolRoll message it came from; opaque to the engine
 */

/**
 * The state of a contest (Tests & Contests rules 14-16). Who acts for each side and the
 * revision number live in the contest message's data model (ADR-027).
 * @typedef {Object} ContestState
 * @property {boolean} highStakes - set by the GM (ADR-022)
 * @property {ContestRoll[]} rolls - in the order they were rolled
 * @property {number|null} difficulty - the total to beat; null before the first roll
 * @property {ContestSide|null} turn - null once the contest has a winner
 * @property {'open'|'won'|'gaveIn'|'declined'} status
 * @property {ContestSide|null} winner
 * @property {{initiator: boolean, opposition: boolean}} hasRolled - for the PP on giving in
 *   (rule 16)
 * @property {number|null} margin - the winner's standing total minus the loser's failed total;
 *   null unless a roll failed
 * @property {number} heroicSteps - from the margin (rules 10-11); 0 after giving in or declining
 * @property {string|null} heroicAppliedTo - the effect id that took the heroic steps (ADR-023)
 * @property {boolean} closed - every action is refused once closed (ADR-027)
 */

/**
 * One of the winner's effect dice compared with the loser's (Tests & Contests rules 18-19).
 * @typedef {Object} DieComparison
 * @property {DieSize} winnerDie - as it stands after heroic steps (RQ-011 b)
 * @property {DieSize|null} loserDie - the loser's largest effect die; null when it has none
 *   (RQ-015)
 * @property {boolean} steppedDown - the winner's die was stepped down first (normal scene)
 * @property {DieSize|null} complication - the complication's size; null when a d4 was stepped
 *   away (RQ-009). When `takesOut` is true, the complication a PP gives instead (rule 19).
 * @property {boolean} takesOut - this die takes the loser out (high stakes)
 */

/**
 * A DieComparison for one effect die of the winner's last roll.
 * @typedef {DieComparison & {effectId: string}} EffectComparison
 */

/**
 * What a finished contest means for both sides (Tests & Contests rules 16-21). Complications are
 * sizes only; Assets & Complications (M4) decides whether each is new or steps one up.
 * @typedef {Object} Consequence
 * @property {ContestSide} winner
 * @property {ContestSide} loser
 * @property {'won'|'gaveIn'|'declined'} ending
 * @property {number|null} margin - null after giving in or declining
 * @property {number} heroicSteps
 * @property {ContestEffect[]} winnerEffects - the winner's last roll's effect dice, reported even
 *   when nothing is compared (RQ-014); empty after a decline before any roll
 * @property {EffectComparison[]} comparisons - one per effect die used against the loser, except
 *   an overflow take-out die (RQ-016)
 * @property {boolean} takenOut - once, however many dice would take the loser out (RQ-017)
 * @property {'comparison'|'overflow'|null} takeOutCause - "overflow" when an overflow take-out is
 *   among them
 * @property {{effectId: string, size: DieSize}[]|null} avoidWithPP - null unless taken out;
 *   otherwise the complication each take-out turns into for the one PP that keeps the loser in:
 *   the die's own size, or d12 for an overflow take-out (RQ-013, RQ-017)
 * @property {boolean} ppEligible - the side that gave in had rolled (rule 16)
 * @property {boolean} rematchBlocked - the initiator gave in (rule 16)
 */

/**
 * The two sides of a test (Tests & Contests rules 1, 7): the roller, and the side that set the
 * difficulty. Only the roller's roll is in the engine; who set the difficulty, and with which card,
 * lives in the contest message's model (ADR-020).
 * @typedef {'roller'|'setter'} TestSide
 */

/**
 * The state of a test, the test variant of the contest message (ADR-020; Tests & Contests rules 8,
 * 10-12, 21). The roll is the test's own copy, with its effect dice as they stand after heroic steps
 * and the overflow choice (ADR-027, RQ-026). Who acts for each side, the difficulty card and level,
 * and the revision number live in the contest message's model.
 * @typedef {Object} TestState
 * @property {boolean} highStakes - set by the GM (ADR-022); the engine only reports it, since what a
 *   failed high-stakes test means is the GM's call (rule 24)
 * @property {number} difficulty - the total to beat (rule 8)
 * @property {ContestRoll|null} roll - the roller's roll, side "roller"; null until it is added
 * @property {boolean|null} success - the roll beat the difficulty; null until the roll is added
 * @property {number|null} margin - total minus difficulty, negative on a failure; null until the
 *   roll is added
 * @property {number} heroicSteps - from the margin (rules 10-11); 0 until the roll is added, and on a
 *   failure
 * @property {string|null} heroicAppliedTo - the effect id that took the heroic steps (ADR-023)
 * @property {boolean} closed - every action is refused once closed (ADR-027)
 */

/**
 * What a finished test means once its end choices are made, the test's counterpart of a
 * Consequence (ADR-028).
 * @typedef {Object} TestResult
 * @property {boolean} success
 * @property {number} margin - total minus difficulty; negative on a failure
 * @property {boolean} heroic - a margin of 5 or more (rule 10)
 * @property {number} heroicSteps - reported even when they lapsed because the roll has no effect die
 *   (RQ-027)
 * @property {ContestEffect[]} effects - the roll's effect dice as they stand; a die whose overflow
 *   lapsed after a failure counts as a d12 (RQ-028)
 * @property {boolean} takeOut - the take-out or victory was chosen for an effect die past d12
 *   (rule 12)
 */

/**
 * One trait the GM defines in a fixed set (ADR-034). Names are the GM's or our own words, never
 * handbook descriptions (ADR-036).
 * @typedef {Object} TraitDef
 * @property {string} id - 16 letters or digits; a rename keeps it (TS-E04)
 * @property {string} name
 * @property {string} [description]
 */

/**
 * One trait set of the game configuration (Traits & Trait Sets implementation notes).
 * @typedef {Object} TraitSetDef
 * @property {string} id - 16 letters or digits
 * @property {string} name
 * @property {"distinctions"|"prime"|"other"} role - distinctions, or the game's equivalent
 *   descriptive set that takes their place (Handbook p. 26); a prime set supplies baseline dice
 *   (rule 7)
 * @property {"fixed"|"open"} list - fixed: the GM defines the traits; open: each actor adds its
 *   own (ADR-034)
 * @property {TraitDef[]} [traits] - a fixed set's definitions; an open set has none
 * @property {boolean} hasDice - false: the set's traits have no die, like talents (rule 3)
 * @property {boolean} multiDice - true: a rating may hold several dice (rule 2)
 * @property {boolean} sameSizeDice - true: a rating's dice must share one size (TS-E02)
 * @property {DieSize|null} usualMin - guidance only (rule 9)
 * @property {DieSize|null} usualMax - guidance only (rule 9)
 * @property {DieSize|null} startingRating - the rating a new trait starts with
 * @property {4|null} fallbackDie - the die a trait with no rating counts as, or none (rule 8)
 * @property {"pp"|"none"} extraTraits - a further trait from the set costs a PP, or the game's
 *   rules don't allow one, which is a warning, has no defined price and leaves the die in the
 *   pool (rule 6, TS-10, RQ-030)
 * @property {{description: boolean, sfx: boolean, statements: boolean, tags: boolean,
 *   subTraits: boolean, hinder: boolean, setSfx: boolean, shutDown: boolean, stress?: boolean, trauma?: boolean}} features
 */

/**
 * A GM-defined kind of actor: a bundle of trait sets (ADR-031). Whether it uses prime sets is
 * derived from its sets.
 * @typedef {Object} ActorKindDef
 * @property {string} id - 16 letters or digits
 * @property {string} name
 * @property {string[]} traitSetIds
 * @property {boolean} freeTraits - its actors may hold traits that belong to no set (TS-22)
 */

/**
 * The game configuration a world setting holds (ADR-030).
 * @typedef {Object} GameConfig
 * @property {Record<string, {enabled: boolean}>} [mods] - world mod settings; missing entries are off
 * @property {string|null} [pcKindId] - world layout used by native PCs; older worlds use the default PC kind
 * @property {number} schemaVersion
 * @property {TraitSetDef[]} traitSets
 * @property {ActorKindDef[]} actorKinds
 */

/**
 * One trait as a character stores it (Decisions ADR-032 to ADR-034).
 * @typedef {Object} TraitEntryData
 * @property {string} id - 16 letters or digits, unique across the character's sets and free traits
 * @property {string|null} [defId] - set entries only: the definition in a fixed set, otherwise
 *   null; missing counts as null
 * @property {string} [name]
 * @property {unknown[]} dice - the rating before its die sizes are checked: any array is accepted
 *   here, and a later check refuses values that aren't die sizes
 * @property {string} [description] - set entries only: a distinction's descriptive line, a
 *   talent's description (rules 13 and 20)
 * @property {{setId: string, traitIds: string[]}} [highlights] - the two targets of a distinction
 * @property {boolean} [highlightsApplied] - creation step already taken
 * @property {boolean} [takenOut] - a stress type that stressed the PC out, or trauma past d12 (ADR-061)
 * @property {string} [statement] - set entries only: (MOD) Trait Statements (rule 16)
 * @property {boolean} [challenged] - set entries only: the statement is challenged and not yet
 *   resolved
 * @property {DieSize[]} [preChallengeDice] - set entries only: the rating from before the first
 *   unresolved challenge (RQ-022)
 * @property {{text: string, unlocked: boolean}[]} [sfx] - set entries only: SFX as text, locked or
 *   unlocked (ADR-035); the model stores [] when there are none
 * @property {string[]} [tags] - set entries only: plain-text tags (rules 18 and 20)
 * @property {{id: string, name: string, dice: unknown[]}[]} [sub] - set entries only: traits
 *   attached to this one, such as specialties (rule 19)
 * @property {{reason: "manual"|"statementChallenged"}} [shutDown] - set entries only: shut down
 *   by hand, or by a challenge of a d4 trait (rule 15, RQ-021)
 */

/**
 * A character's trait data as plain data, as diffCharacterTraits compares it. Other properties,
 * such as schemaVersion and names, are ignored.
 * @typedef {Object} CharacterTraitData
 * @property {string|null} kindId
 * @property {Object<string, {shutDown?: boolean, sfx?: {text: string, unlocked: boolean}[],
 *   entries: TraitEntryData[]}>} traits - keyed by trait-set id; `shutDown` is the whole set shut
 *   down by hand (rule 15), false in the model unless set; `sfx` are the set's own SFX as text
 *   (ADR-035, ADR-046 point 5), empty in the model unless set
 * @property {TraitEntryData[]} freeTraits - id, name and dice only
 */

/**
 * One entry whose rating or definition id the checks against the game configuration must look at
 * (ADR-037 point 2).
 * @typedef {Object} TraitEntryChange
 * @property {string|null} setId - null for a free trait
 * @property {string} id
 * @property {boolean} entered - the id wasn't at this place before: a new entry, or one moved here
 * @property {boolean} diceChanged - the rating needs checking: the entry entered, or its dice
 *   differ, as a multiset, from its earlier version here
 * @property {boolean} defIdChanged - a validation flag, not a record of every difference: true when
 *   a set entry has a non-null definition id that needs checking, because the entry entered or
 *   because the id differs from its earlier version here. A definition id cleared to null or
 *   left unchanged needs no check, so it is false
 * @property {unknown[]} dice - an independent copy of the proposed rating; its elements are not
 *   validated yet
 * @property {string|null} defId - the proposed definition id; always null for a free trait
 */

/**
 * What an edit changes in a character's traits (ADR-037 point 2).
 * @typedef {Object} TraitChanges
 * @property {boolean} kindChanged
 * @property {string|null} kindId - the proposed kind
 * @property {string[]} addedSetIds - set keys new to the character, empty sets included, in
 *   proposed key order
 * @property {string[]} removedSetIds - set keys the edit deletes, in current key order
 * @property {TraitEntryChange[]} entries - in proposed order: sets in key order, entries in array
 *   order, then the free traits
 * @property {string[]} removedEntryIds - ids the edit removes from the character altogether, in
 *   the order they first appear in the current data; for information, nothing to check
 */

/**
 * Who pays or receives a roll's plot points (Plot Points P1): a character, or the GM's bank.
 * actorId is a world PC id or the actor UUID of an unlinked token.
 * @typedef {{kind: "actor", actorId: string} | {kind: "bank"}} AccountRef
 */

/**
 * One plot point cost or gain of a roll (Plot Points, implementation notes). A gain says whether
 * it may pay for the same roll (rule 4, RQ-039, P10); a spend carries no such mark.
 * @typedef {Object} PpLine
 * @property {string} reason - a key of PP_REASONS
 * @property {"gain"|"spend"} direction - the reason's direction
 * @property {number} amount - a whole number from 1
 * @property {string} [label]
 * @property {string} [sourceId] - the trait or set the line comes from
 * @property {boolean} [usableThisRoll] - gains only
 */

/**
 * A plot point warning: shown, never a refusal (P11).
 * @typedef {Object} PpWarning
 * @property {string} code
 * @property {string} [setId]
 * @property {number} [count] - BANK_SPEND_NOT_LISTED only
 * @property {string} [label]
 * @property {string} [actorId]
 */

/**
 * Where a contest or test PP change goes: a side's character (the caller maps it to an actor),
 * or the bank.
 * @typedef {{kind: "side", side: string} | {kind: "bank"}} PpTarget
 */

/**
 * @typedef {{target: PpTarget, delta: number, reason: string}} PpChange
 * @typedef {{route: "pay"|"bank", changes: PpChange[]}} StayInRoute
 */

export {};
