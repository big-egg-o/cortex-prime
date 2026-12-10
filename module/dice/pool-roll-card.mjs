/**
 * The poolRoll chat card: renders message.system into HTML, and (for the message's owner and
 * the GM, ADR-013) makes it interactive. Registered on the "renderChatMessageHTML" hook in
 * module/cortex-prime.mjs init, which also preloads the template so the hook can render
 * synchronously (no flash of the default Roll content Foundry would otherwise insert first
 * for a message with `rolls`).
 * @module dice/pool-roll-card
 */

import { evaluate, rerollableIds, resolve, traitSetById, validateSelection } from "../rules/index.mjs";
import { getGameConfig } from "../config/settings.mjs";
import { holdOf, sendRollCard } from "../contest/roll-card.mjs";
import { prepareRollPp, settleRollPp } from "../plot-points/roll-pp.mjs";
import { REROLLS_FLAG, applyCardChange, canEditPoolRollCard } from "./card-actions.mjs";
import { finishHitches, openHitchDialog, openOpportunityDialog, rollTraitContext } from "../assets/roll-traits.mjs";

const TEMPLATE = "systems/cortex-prime/templates/chat/pool-roll.hbs";

// Same options renderTemplate uses (client/applications/handlebars.mjs): resolving prototype
// methods/properties is safe here since it only happens client-side.
const HANDLEBARS_OPTIONS = { allowProtoMethodsByDefault: true, allowProtoPropertiesByDefault: true };

/**
 * Whether a card is in reroll-marking mode, and which dice are marked (Decisions ADR-017):
 * purely local to this browser tab, never written to the message, so it's kept here rather
 * than in message.system. Keyed by message id; cleared entirely once a reroll is attempted.
 * @type {Map<string, {active: boolean, marked: Set<string>}>}
 */
const rerollUiState = new Map();

/** @param {string} messageId @returns {{active: boolean, marked: Set<string>}} */
function getRerollState(messageId) {
  return rerollUiState.get(messageId) ?? { active: false, marked: new Set() };
}

/** Localization keys for each die role, shown as a title/aria-label on the die. */
const ROLE_LABEL_KEYS = {
  total: "CORTEX.Chat.Role.Total",
  effect: "CORTEX.Chat.Role.Effect",
  hitch: "CORTEX.Chat.Role.Hitch",
  "used-up": "CORTEX.Chat.Role.UsedUp",
  unused: "CORTEX.Chat.Role.Unused"
};

/**
 * Each role drawn with core's result classes where one fits (ADR-019): a hitch is a 1, so it
 * gets core's `min` look; an unused die gets the `discarded` look, and so does a used-up die
 * (its effect die was stepped down and removed, DP-24c), with its own class on top. Total and
 * effect have no core equivalent.
 */
const ROLE_CSS = {
  hitch: "min", unused: "discarded", "used-up": "discarded cp-used-up", total: "cp-total", effect: "cp-effect"
};

/**
 * @typedef {Object} CardDie
 * @property {string} id
 * @property {string} label - the die's source label (escaped by the template)
 * @property {number} size
 * @property {number} result
 * @property {'total'|'effect'|'used-up'|'unused'|'hitch'} role
 * @property {string} roleLabel - localized, for the die's tooltip/aria-label
 * @property {string|null} roleHint - localized explanation added to the tooltip, or null
 * @property {string} cssClass - role, clickable and marked classes for the core `li.roll`
 * @property {boolean} clickable
 * @property {'cycle-die'|'toggle-reroll-mark'} action
 * @property {boolean} marked - marked for reroll (only meaningful in reroll mode)
 */

/**
 * Preloads the card template so module/cortex-prime.mjs's renderChatMessageHTML hook can
 * render it synchronously.
 * @returns {Promise<Handlebars.TemplateDelegate[]>}
 */
export function preloadPoolRollCardTemplate() {
  return foundry.applications.handlebars.loadTemplates([TEMPLATE]);
}

/**
 * The "effect {dice}" part of a headline: the d4 default (rule 20, rule 21, DP-22) shows as
 * "default d4" rather than its size; every other entry, including an overflow d6 (rule 22),
 * shows its size.
 * @param {import("../rules/types.mjs").EffectDieEntry[]} effectDice
 * @returns {string}
 */
function formatEffectPhrase(effectDice) {
  return effectDice
    .map(e => (e.kind === "default" ? game.i18n.localize("CORTEX.Chat.DefaultD4") : `d${e.size}`))
    .join(", ");
}

/**
 * The headline for a Resolution's total and effect dice; a separate wording when no effect
 * die is left because the last one was stepped down and removed (DP-24b).
 * @param {import("../rules/types.mjs").Resolution} resolution
 * @returns {string}
 */
function formatResolvedHeadline(resolution) {
  if ( resolution.effectDice.length === 0 ) {
    return game.i18n.format("CORTEX.Chat.ResolvedHeadlineNoEffect", { total: resolution.total });
  }
  return game.i18n.format("CORTEX.Chat.ResolvedHeadline", {
    total: resolution.total, effect: formatEffectPhrase(resolution.effectDice)
  });
}

/**
 * What a warning is about, by name. A warning about one trait names it by its label as the pool
 * stored it when it was rolled: the die whose source has the warning's trait id and the same
 * actor id, an absent actor id matching only a die without one, since two actors' traits that
 * share an id are two traits (RQ-031). A warning about a set names it by the label stored with
 * the warning, the set's name when the pool was rolled (ADR-047); a warning stored without one
 * falls back to the set's name in the current game configuration. Null when the name isn't known:
 * a trait whose die isn't in the pool, a warning without ids, or an unlabelled set the
 * configuration no longer has.
 * @param {{traitId?: string, actorId?: string, setId?: string, setLabel?: string}} warning
 * @param {import("../rules/types.mjs").PoolDie[]} pool
 * @param {import("../rules/types.mjs").GameConfig|null} config
 * @returns {string|null}
 */
function warningSubject(warning, pool, config) {
  if ( warning.traitId ) {
    const die = pool.find(d => (d.source.traitId === warning.traitId)
      && ((d.source.actorId ?? undefined) === warning.actorId));
    return die?.source.label ?? null;
  }
  if ( !warning.setId ) return null;
  if ( warning.setLabel ) return warning.setLabel;
  return (config ? traitSetById(config, warning.setId)?.name : null) ?? null;
}

/** @returns {import("../rules/types.mjs").GameConfig|null} the game configuration, or null if it can't be read */
function readGameConfig() {
  try {
    return getGameConfig();
  }
  catch {
    return null;
  }
}

/**
 * The card's "nonstandard selection" section (ADR-029 consequences, RQ-030): one reason per
 * warning the message stored when it was rolled, naming the trait or set where it can, and a line
 * for traits with no defined price. Shown, never judged: there is no cost line, and no control to
 * approve the selection or charge for it (ADR-029 points 2 and 3); the table decides. The pool
 * builder shows the same section for the pool it is about to roll.
 * @param {{pool: import("../rules/types.mjs").PoolDie[], warnings?: object[],
 *   unpricedTraits?: {setId: string, count: number}[]}} system - the message's system data, or a
 *   pool with its warnings and unpriced traits
 * @returns {{title: string, reasons: string[], unpriced: string|null}|null} null for a standard
 *   selection
 */
export function prepareNonstandard(system) {
  const warnings = system.warnings ?? [];
  const unpricedCount = (system.unpricedTraits ?? []).reduce((sum, u) => sum + u.count, 0);
  if ( !warnings.length && !unpricedCount ) return null;
  const config = warnings.some(w => w.setId && !w.traitId && !w.setLabel) ? readGameConfig() : null;
  const reasons = warnings.map(warning => {
    const key = `CORTEX.Chat.Nonstandard.Reasons.${warning.code}`;
    const reason = game.i18n.has(key) ? game.i18n.localize(key) : warning.code;
    const name = warningSubject(warning, system.pool, config);
    return name ? game.i18n.format("CORTEX.Chat.Nonstandard.WithName", { reason, name }) : reason;
  });
  let unpriced = null;
  if ( unpricedCount === 1 ) unpriced = game.i18n.localize("CORTEX.Chat.Nonstandard.UnpricedOne");
  else if ( unpricedCount > 1 ) unpriced = game.i18n.format("CORTEX.Chat.Nonstandard.UnpricedMany", { count: unpricedCount });
  return { title: game.i18n.localize("CORTEX.Chat.Nonstandard.Title"), reasons, unpriced };
}

/**
 * Builds the Handlebars context for a poolRoll card: a one-line headline, every rolled die
 * once with its current role, whether the current user may act on the card, and (while
 * interactive) the live validateSelection check for the controls panel. No game logic here
 * beyond calling module/rules/'s own evaluate(), validateSelection() and resolve() — the last
 * only to preview a valid-but-unconfirmed selection's total and effect dice, never to store
 * anything.
 * @param {ChatMessage} message
 * @returns {{botch: boolean, dice: CardDie[], formula: string, headline: string,
 *   preview: boolean, interactive: boolean,
 *   selection: {valid: boolean, errors: {code: string, message: string}[],
 *     extraResultsPaid: number, extraEffectDicePaid: number}|null,
 *   effectControls: {effectId: string, size: number}[]|null,
 *   overflowChoice: {leftovers: {dieId: string, label: string}[], newDieLabel: string,
 *     takeOutAvailable: boolean, takeOutLabel: string}|null,
 *   reroll: {active: boolean, canReroll: boolean}|null,
 *   nonstandard: {title: string, reasons: string[], unpriced: string|null}|null,
 *   contestHold: {state: "held"|"sent", note: string}|null, send: boolean, confirmLabel: string, pp: object|null,
 *   traits: ReturnType<typeof rollTraitContext>}} `nonstandard`
 *   is shown to everyone who can see the card, in every state (prepareNonstandard); `contestHold`
 *   is set for a card held for or sent to a test or contest (holdOf), and `send` offers Send on a
 *   held, resolved card to those who may change it; `pp` is the plot point section (prepareRollPp);
 *   `traits` the hitch and opportunity controls (rollTraitContext, step 4.8b)
 */
export function preparePoolRollCardContext(message) {
  const system = message.system;
  const { botch } = evaluate(system.rolled);
  const resolvedState = system.state === "resolved";
  const canEdit = canEditPoolRollCard(message);
  const interactive = !resolvedState && canEdit;

  // Roles come from the confirmed Resolution once resolved, otherwise the live selection.
  const totalIds = resolvedState ? system.resolution.totalIds : system.selection.totalIds;
  const effectDieIds = resolvedState
    ? system.resolution.effectDice.map(e => e.dieId).filter(id => id !== null)
    : system.selection.effectDieIds;
  const consumedIds = resolvedState ? system.resolution.consumedDieIds : [];

  // Reroll-marking mode (ADR-017) changes what a die click means and which dice can be
  // clicked at all, so it overrides the normal cycle-die clickability below.
  const rerollState = interactive ? getRerollState(message.id) : null;
  const rerollableSet = rerollState?.active ? new Set(rerollableIds(system.rolled)) : null;

  const dice = system.rolled.map(die => {
    const role = die.hitch ? "hitch"
      : totalIds.includes(die.id) ? "total"
        : effectDieIds.includes(die.id) ? "effect"
          : consumedIds.includes(die.id) ? "used-up" : "unused";
    const clickable = rerollableSet
      ? rerollableSet.has(die.id)
      : interactive && !die.hitch && (die.state === "available");
    const marked = Boolean(rerollState?.active && rerollState.marked.has(die.id));
    return {
      id: die.id, label: die.source.label, size: die.size, result: die.result, role,
      roleLabel: game.i18n.localize(ROLE_LABEL_KEYS[role]),
      roleHint: role === "used-up" ? game.i18n.localize("CORTEX.Chat.Role.UsedUpTooltip") : null,
      cssClass: [ROLE_CSS[role], clickable ? "cp-clickable" : null, marked ? "cp-marked" : null].filterJoin(" "),
      clickable, action: rerollableSet ? "toggle-reroll-mark" : "cycle-die", marked
    };
  });
  const formula = system.rolled.map(d => `d${d.size}`).join(" ");

  const validation = interactive ? validateSelection(system.rolled, system.selection) : null;

  let headline;
  let preview = false;
  let listedErrors = validation?.errors ?? [];
  if ( botch ) {
    headline = game.i18n.localize("CORTEX.Chat.Botch");
  } else if ( resolvedState ) {
    if ( system.resolution.takeOut ) headline = game.i18n.localize("CORTEX.Chat.TakeOutVictory");
    else if ( system.resolution.overflow ) headline = game.i18n.localize("CORTEX.Chat.OverflowPending");
    else headline = formatResolvedHeadline(system.resolution);
  } else if ( !interactive ) {
    headline = game.i18n.localize("CORTEX.Chat.Choosing");
  } else {
    const empty = (system.selection.totalIds.length === 0) && (system.selection.effectDieIds.length === 0);
    if ( empty ) headline = game.i18n.localize("CORTEX.Chat.ChooseDice");
    else if ( !validation.valid ) {
      headline = game.i18n.localize(`CORTEX.Chat.Errors.${validation.errors[0].code}`);
      listedErrors = validation.errors.slice(1); // the headline already shows the first
    } else {
      headline = formatResolvedHeadline(resolve(system.rolled, system.selection));
      preview = true;
    }
  }

  const selection = interactive ? {
    valid: validation.valid,
    errors: listedErrors.map(e => ({ code: e.code, message: game.i18n.localize(`CORTEX.Chat.Errors.${e.code}`) })),
    extraResultsPaid: system.selection.extraResultsPaid,
    extraEffectDicePaid: system.selection.extraEffectDicePaid
  } : null;

  // A card rolled for a test or contest (ADR-020, Step 4.4 S3): while held or once sent, its
  // overflow choice is made on the test or contest (RQ-018, RQ-026), and a held, resolved card can
  // be sent; an open overflow goes with it. A held card keeps its effect-die steps, for SFX; a sent
  // card is locked, since its effect dice are on the test or contest now (Step 4.4 S4a).
  const hold = holdOf(message);
  const contestHold = hold === "free" ? null : {
    state: hold, note: game.i18n.localize(hold === "held" ? "CORTEX.Chat.Contest.Held" : "CORTEX.Chat.Contest.Sent")
  };
  const send = (hold === "held") && resolvedState && canEdit;
  // On a held card Confirm also sends it (Dice & Pools DP-PT2); Send stays for a card whose send was refused.
  const confirmLabel = game.i18n.localize((hold === "held") ? "CORTEX.Chat.ConfirmAndSend" : "CORTEX.Chat.Confirm");

  // Controls for stepping an effect die or resolving a pending overflow (rule 22, rule 23):
  // resolved cards only, and only one of the two panels at a time, since the data model has
  // a single overflow slot for the whole Resolution, not one per die.
  let effectControls = null;
  let overflowChoice = null;
  if ( resolvedState && canEdit && !botch && !system.resolution.takeOut ) {
    const overflow = system.resolution.overflow;
    if ( hold === "sent" ) effectControls = null;
    else if ( !overflow ) {
      effectControls = system.resolution.effectDice.map(entry => ({ effectId: entry.id, size: entry.size }));
    } else if ( !contestHold ) {
      overflowChoice = {
        leftovers: overflow.options.leftovers.map(l => ({
          dieId: l.dieId, label: game.i18n.format("CORTEX.Chat.OverflowLeftover", { size: l.size })
        })),
        newDieLabel: game.i18n.format("CORTEX.Chat.OverflowNewDie", { size: overflow.options.newDie }),
        takeOutAvailable: overflow.options.takeOutAvailable,
        takeOutLabel: game.i18n.localize("CORTEX.Chat.TakeOutVictory")
      };
    }
  }

  // Reroll controls (rule 25-26, ADR-017): available any time the card is interactive,
  // unlike effectControls/overflowChoice — a botch can be rerolled too (DP-29).
  const reroll = interactive
    ? { active: Boolean(rerollState.active), canReroll: rerollState.marked.size > 0 }
    : null;

  // The rerolls made on this card, one line each (playtest PT-5.8).
  const rerolls = (message.getFlag("cortex-prime", REROLLS_FLAG) ?? []).map(entry => game.i18n.format("CORTEX.Chat.Rerolled", {
    dice: entry.map(d => `d${d.size} ${d.from} → ${d.to}`).join(", ")
  }));

  return {
    botch, dice, formula, headline, preview, interactive, selection, effectControls, overflowChoice, reroll, rerolls,
    nonstandard: prepareNonstandard(system), contestHold, send, confirmLabel, pp: prepareRollPp(message, canEdit),
    traits: rollTraitContext(message)
  };
}

/**
 * Renders the card body HTML for a poolRoll message. Used by the hook's async fallback and
 * directly by the Quench batch; the hook itself prefers the synchronous path.
 * @param {ChatMessage} message
 * @returns {Promise<string>}
 */
export async function renderPoolRollCard(message) {
  return foundry.applications.handlebars.renderTemplate(TEMPLATE, preparePoolRollCardContext(message));
}

/**
 * Re-renders a card's content in place from message.system and the local reroll-ui state,
 * without touching the message itself. Used for the two reroll-mode interactions that are
 * purely local (ADR-017: toggling the mode, marking/unmarking a die) — the listener stays
 * attached to `content` itself, so replacing only its children doesn't lose it.
 * @param {ChatMessage} message
 * @param {HTMLElement} content
 */
function rerenderCardContent(message, content) {
  const compiled = Handlebars.partials[TEMPLATE];
  if ( typeof compiled === "function" ) {
    content.innerHTML = compiled(preparePoolRollCardContext(message), HANDLEBARS_OPTIONS);
  } else {
    renderPoolRollCard(message).then(rendered => { content.innerHTML = rendered; });
  }
}

/**
 * Attaches one delegated click listener to a rendered card's content element. Two actions are
 * purely local reroll-ui state (ADR-017) and never reach module/dice/card-actions.mjs:
 * toggling reroll mode and marking/unmarking a die, each followed by an in-place re-render.
 * Everything else — including "reroll" itself, once the marked ids are gathered — is
 * forwarded verbatim (the clicked element's whole dataset) to applyCardChange(). Every refusal
 * there is silent by design (card-actions.mjs); the catch hands anything thrown to
 * notifyCardError, so it reaches the roller as a notification rather than an unhandled
 * rejection.
 * @param {ChatMessage} message
 * @param {HTMLElement} content
 */
function activatePoolRollCardListeners(message, content) {
  content.addEventListener("click", event => {
    const target = event.target.closest("[data-action]");
    if ( !target ) return;
    const { action, ...rest } = target.dataset;

    if ( action === "toggle-reroll-mode" ) {
      const state = getRerollState(message.id);
      state.active = !state.active;
      state.marked.clear();
      rerollUiState.set(message.id, state);
      return rerenderCardContent(message, content);
    }

    if ( action === "toggle-reroll-mark" ) {
      const state = getRerollState(message.id);
      if ( state.marked.has(rest.dieId) ) state.marked.delete(rest.dieId); else state.marked.add(rest.dieId);
      rerollUiState.set(message.id, state);
      return rerenderCardContent(message, content);
    }

    if ( action === "reroll" ) {
      const dieIds = [...getRerollState(message.id).marked];
      rerollUiState.delete(message.id); // leaving reroll mode clears the marks (ADR-017)
      rerenderCardContent(message, content);
      return applyCardChange(message, { action, dieIds }).catch(notifyCardError);
    }

    // Hitches and opportunities are requests to the GM's store handler (ADR-057).
    if ( action === "hitches-activate" ) return openHitchDialog(message).catch(notifyCardError);
    if ( action === "hitches-finish" ) return finishHitches(message).catch(notifyCardError);
    if ( action === "opportunities-use" ) return openOpportunityDialog(message).catch(notifyCardError);

    // Send goes through the GM relay, which checks it like any other request (ADR-027).
    if ( action === "send-roll" ) return sendRollCard(message).catch(notifyCardError);
    if ( action === "confirm" ) return confirmRollCard(message).catch(notifyCardError);

    // Settle tells the user why it was refused; nothing was written then (P4).
    if ( action === "settle-pp" ) {
      target.disabled = true;
      return settleRollPp(message).then(result => {
        target.disabled = false;
        if ( result && !result.ok ) notifyPpRefusal(result.code);
      }).catch(notifyCardError);
    }
    if ( action === "sfx-add" ) {
      const label = content.querySelector('input[name="sfxLabel"]')?.value ?? "";
      return applyCardChange(message, { action, kind: rest.kind, label }).catch(notifyCardError);
    }

    return applyCardChange(message, { action, ...rest }).catch(notifyCardError);
  });
}

/**
 * Confirm, and for a card held for a test or contest also Send, as one action (Dice & Pools
 * DP-PT2): the selection is confirmed through applyCardChange, then a card that is resolved and
 * still held goes to its test or contest through sendRollCard. A free card is only confirmed. A
 * refused send leaves the card resolved and held, with its Send button for another try.
 * @param {ChatMessage} message - a poolRoll message
 * @returns {Promise<{ok: boolean, code?: string, value?: object}|void>} the relay's answer, if sent
 */
export async function confirmRollCard(message) {
  await applyCardChange(message, { action: "confirm" });
  if ( message.system.state !== "resolved" ) return;
  if ( !canEditPoolRollCard(message) || (holdOf(message) !== "held") ) return;
  return sendRollCard(message);
}

/**
 * Shows why a roll's plot points weren't settled.
 * @param {string} code
 */
function notifyPpRefusal(code) {
  const key = `CORTEX.PlotPoints.Errors.${code}`;
  ui.notifications.warn(game.i18n.has(key) ? game.i18n.localize(key) : code);
}

/**
 * Shows an error from a card action without ever putting a raw key on screen: an error whose
 * `code` has a CORTEX.Chat.Errors string shows that string; anything else is logged to the
 * console and shown as the generic "unexpected" notification.
 * @param {Error & {code?: string}} err
 */
export function notifyCardError(err) {
  const key = `CORTEX.Chat.Errors.${err?.code}`;
  if ( err?.code && game.i18n.has(key) ) {
    ui.notifications.error(game.i18n.localize(key));
    return;
  }
  console.error(err);
  ui.notifications.error(game.i18n.localize("CORTEX.Chat.Errors.Unexpected"));
}

/**
 * Replaces the message body of poolRoll messages with the rendered card, and (for an
 * interactive, unresolved card) wires up its click handling. No game logic here: every value
 * shown already lives in message.system or comes from module/rules/'s evaluate(),
 * validateSelection() and resolve(). Does nothing for a message whose content isn't visible to
 * the current user (a blind or whispered-away roll): Foundry's own hidden-content placeholder
 * is left as it is.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function onRenderPoolRollMessage(message, html) {
  if ( message.type !== "poolRoll" ) return;
  if ( !message.isContentVisible ) return;
  const content = html.querySelector(".message-content");
  if ( !content ) return;

  const context = preparePoolRollCardContext(message);

  // interactive covers the pre-confirm controls; a resolved card's step/overflow controls are
  // gated the same way (canEditPoolRollCard) but live in effectControls/overflowChoice instead,
  // since interactive itself is specifically "not yet resolved" (used for die clickability too).
  const hasControls = context.interactive || context.effectControls || context.overflowChoice || context.send
    || context.pp?.editable || context.traits?.hitches || context.traits?.opportunities;

  const compiled = Handlebars.partials[TEMPLATE];
  if ( typeof compiled === "function" ) {
    content.innerHTML = compiled(context, HANDLEBARS_OPTIONS);
    if ( hasControls ) activatePoolRollCardListeners(message, content);
    return;
  }

  // Fallback for the rare case the template hasn't finished preloading yet: async, so this
  // path alone can still show a brief flash of the default Roll content.
  renderPoolRollCard(message).then(rendered => {
    content.innerHTML = rendered;
    if ( hasControls ) activatePoolRollCardListeners(message, content);
  });
}
