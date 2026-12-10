/**
 * Smoke test of contest actions over real player sessions (Decisions ADR-027 tests; M3 Step 4.4
 * S5). The Quench batches call the GM's query handler directly with other users as senders; this
 * script covers what they can't: the query transport itself, and that the sender the GM's client
 * sees is the user the server reports, whatever the request claims.
 *
 * Three sessions join world "cp-tests": the Gamemaster and its two Player users. The players send
 * contest requests the way the cards do (sendContestRequest), and the checks read the stored
 * message on the GM's and the players' clients. The contest uses a temporary PC so the give-in award is isolated from the world's bank.
 *
 * Assumes dev Foundry is already running at http://localhost:30000 with "cp-tests" launched, as
 * scripts/run-quench.mjs does, and that the core "query users" permission is on for players (the
 * Foundry default).
 *
 * Usage:   node scripts/run-quench-players.mjs
 * Browser: the installed Edge on Windows, otherwise the installed Chromium or Chrome. Set
 * CP_TESTS_BROWSER_CHANNEL (e.g. chrome) or CP_TESTS_BROWSER_PATH to choose another.
 * Passwords (only for users that have one): CP_TESTS_GM_PASSWORD, CP_TESTS_PLAYER1_PASSWORD and
 * CP_TESTS_PLAYER2_PASSWORD in the environment. Never pass them on the command line or store them
 * in a file.
 */

import { chromium } from "playwright-core";

import { browserLaunchOptions, TIMEOUT_MS, fail, joinWorld } from "./foundry-session.mjs";

const RELAY_MODULE = "/systems/cortex-prime/module/contest/relay.mjs";
const GM_NAME = "Gamemaster";
const PLAYER_NAMES = ["Test Player 1", "Test Player 2"];

/** @type {{name: string, ok: boolean, detail: string}[]} */
const checks = [];

/**
 * Records one check and prints it.
 * @param {string} name
 * @param {boolean} ok
 * @param {unknown} [detail] - shown when the check fails
 */
function check(name, ok, detail) {
  const text = ok ? "" : JSON.stringify(detail);
  checks.push({ name, ok, detail: text });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok ? "" : `\n      got ${text}`}`);
}

/**
 * Sends a contest request from a session, through the same function the cards use.
 * @param {import("playwright-core").Page} page
 * @param {object} request
 * @returns {Promise<{ok: boolean, code?: string, value?: object}>}
 */
function send(page, request) {
  return page.evaluate(async ([path, data]) => {
    const { sendContestRequest } = await import(path);
    return sendContestRequest(data);
  }, [RELAY_MODULE, request]);
}

/**
 * The stored contest message as a session sees it, or null when it has none with that id.
 * @param {import("playwright-core").Page} page
 * @param {string} messageId
 * @returns {Promise<{authorId: string, system: object}|null>}
 */
function stored(page, messageId) {
  return page.evaluate(id => {
    const message = game.messages.get(id);
    return message ? { authorId: message.author?.id ?? null, system: message.system.toObject() } : null;
  }, messageId);
}

/**
 * Waits until a session sees the message at a revision, so a check never races the socket.
 * @param {import("playwright-core").Page} page
 * @param {string} messageId
 * @param {number} revision
 */
async function seesRevision(page, messageId, revision) {
  return page.waitForFunction(
    ([id, wanted]) => game.messages.get(id)?.system?.revision === wanted, [messageId, revision], { timeout: TIMEOUT_MS }
  ).then(() => true, () => false);
}

/** A test requested by one player and viewed by the other keeps the GM's accepted target. */
async function checkStaticTest(gm, roller, observer, rollerId) {
  const saved = await gm.evaluate(() => game.settings.get("cortex-prime", "gameConfig").toObject());
  const configure = config => gm.evaluate(async value => {
    const { setGameConfig } = await import("/systems/cortex-prime/module/config/settings.mjs");
    const result = await setGameConfig(value);
    if ( !result.ok ) throw new Error(result.code);
  }, config);
  const world = structuredClone(saved);
  world.mods ??= {};
  world.mods.staticDifficulty = { enabled: true };
  const request = {
    action: "start", type: "test", staticDifficulty: { level: "hard", complication: 4 },
    sides: [
      { key: "roller", userId: rollerId, actorUuid: null, label: "Player 1" },
      { key: "setter", userId: null, actorUuid: null, label: "GM" }
    ]
  };
  let id;
  try {
    await configure(world);
    const started = await send(roller, request);
    check("player 1 starts a static test over the query", started.ok, started);
    if ( !started.ok ) return;
    id = started.value.messageId;
    await seesRevision(observer, id, 0);
    const flow = (await stored(observer, id))?.system.flow;
    check("player 2 sees Hard plus 4 as a target of 19", flow?.difficulty === 19 && flow?.staticComplication === 4, flow);
    world.mods.staticDifficulty.enabled = false;
    await configure(world);
    const refused = await send(roller, request);
    check("the GM refuses a stale static start after switching the mod off", refused.code === "STATIC_DIFFICULTY_DISABLED", refused);
    const rolled = await send(roller, { action: "add-roll", messageId: id, revision: 0,
      payload: { side: "roller", total: 19, effectSizes: [] } });
    const updated = rolled.ok && await seesRevision(observer, id, 1) && (await stored(observer, id))?.system.flow;
    check("the existing static test still resolves a tie as a failure on player 2's client",
      updated?.success === false && updated?.staticComplication === 4, updated);
  }
  finally {
    try { if ( id ) await gm.evaluate(id => game.messages.get(id)?.delete(), id); }
    finally { await configure(saved); }
  }
}

/**
 * RQ-076: player 1, rolling against a GMC they can't observe, is offered that GMC's stress and
 * complications in the pool builder, and not those of a GMC that isn't opposing them.
 */
async function checkOpposingGmcStress(gm, roller, rollerId) {
  const SETTINGS = "/systems/cortex-prime/module/config/settings.mjs";
  const fixtures = await gm.evaluate(async ([settingsPath, ownerId]) => {
    const { getGameConfig, setGameConfig } = await import(settingsPath);
    const { addHarmTrack } = await import("/systems/cortex-prime/module/config/game-config-draft.mjs");
    const { handleContestQuery } = await import("/systems/cortex-prime/module/contest/relay.mjs");
    const { sendTraitStoreRequest } = await import("/systems/cortex-prime/module/assets/trait-store.mjs");
    const saved = getGameConfig();
    const config = addHarmTrack(foundry.utils.deepClone(saved), "stress", "Strain", () => foundry.utils.randomID(16));
    const set = config.traitSets.at(-1);
    const typeId = set.traits[0].id;
    const configured = await setGameConfig(config);
    if ( !configured.ok ) throw new Error(configured.code);
    const strained = name => Actor.implementation.create({
      name, type: "gmc", system: { blocks: [set.id], traits: { [set.id]: { entries: [{ id: foundry.utils.randomID(16), defId: typeId, dice: [10] }] } } }
    });
    const pc = await Actor.implementation.create({
      name: "[Players smoke] Hero", type: "pc", ownership: { [ownerId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER }
    });
    const foe = await strained("[Players smoke] Chained foe");
    const bystander = await strained("[Players smoke] Bystander");
    const complicationId = foundry.utils.randomID(16);
    const added = await sendTraitStoreRequest("addComplication", {
      id: complicationId, name: "Chained Down", size: 8, holder: { kind: "actor", actorId: foe.uuid }
    });
    const started = await handleContestQuery({ action: "start", type: "contest", sides: [
      { key: "initiator", userId: ownerId, actorUuid: pc.uuid, label: "Hero" },
      { key: "opposition", userId: null, actorUuid: foe.uuid, label: "Chained foe" }
    ] }, { user: game.user });
    return {
      saved, typeId, complicationId, added: added.ok, started: started.ok ? started.value.messageId : null,
      pcId: pc.id, foe: { id: foe.id, uuid: foe.uuid }, bystander: { id: bystander.id, uuid: bystander.uuid }
    };
  }, [SETTINGS, rollerId]);
  try {
    check("the GM sets up a contest against a GMC with stress and a complication", Boolean(fixtures.started && fixtures.added), fixtures);
    if ( !fixtures.started ) return;
    await seesRevision(roller, fixtures.started, 0);
    const offered = await roller.evaluate(async ([messageId, foe]) => {
      const { openPoolBuilderFor } = await import("/systems/cortex-prime/module/apps/pool-builder.mjs");
      await game.user.unsetFlag("cortex-prime", "pool");
      const builder = await openPoolBuilderFor({ messageId, side: "initiator", rollIndex: 0 });
      try {
        const context = await builder._prepareContext({});
        const traits = context.temporaryTraits.flatMap(group => group.traits);
        const added = await builder.addTemporaryTrait(`${foe.uuid}#${foe.typeId}`);
        return {
          observer: game.actors.get(foe.id)?.testUserPermission(game.user, "OBSERVER") ?? null,
          names: traits.map(t => `${t.name} d${t.size}`), added, pool: builder.pool.map(d => d.source?.kind)
        };
      } finally {
        await builder.close();
        await game.user.unsetFlag("cortex-prime", "pool");
      }
    }, [fixtures.started, { ...fixtures.foe, typeId: fixtures.typeId }]);
    check("player 1 can't observe the opposing GMC", offered.observer === false, offered);
    check("player 1 is offered the opposing GMC's stress", offered.names.some(n => n.startsWith("[Players smoke] Chained foe: ") && n.endsWith(" d10")), offered.names);
    check("player 1 is offered the opposing GMC's complication", offered.names.includes("Chained Down d8"), offered.names);
    check("player 1 isn't offered a GMC that isn't opposing them", !offered.names.some(n => n.includes("Bystander")), offered.names);
    check("player 1 adds the GMC's stress to their pool", offered.added === true && offered.pool.includes("stress"), offered);
  } finally {
    await gm.evaluate(async ([settingsPath, f]) => {
      const { setGameConfig } = await import(settingsPath);
      const { sendTraitStoreRequest } = await import("/systems/cortex-prime/module/assets/trait-store.mjs");
      if ( f.added ) await sendTraitStoreRequest("remove", { traitId: f.complicationId });
      if ( f.started ) await game.messages.get(f.started)?.delete();
      const ids = [f.pcId, f.foe.id, f.bystander.id].filter(id => game.actors.has(id));
      if ( ids.length ) await Actor.implementation.deleteDocuments(ids);
      await setGameConfig(f.saved);
    }, [SETTINGS, fixtures]);
  }
}

/**
 * #101: player 1, with no permission on a location's sheet, is offered the scene distinctions of a
 * location whose token (hidden) is in the scene they view, can add one with Hinder, and isn't
 * offered the location's other traits or a location with no token (p. 116).
 */
async function checkSceneDistinctions(gm, roller) {
  const fixtures = await gm.evaluate(async () => {
    const { DEFAULT_SCENE_DISTINCTIONS_SET: setId } = await import("/systems/cortex-prime/module/rules/game-config.mjs");
    const crowd = foundry.utils.randomID(16);
    const make = name => Actor.implementation.create({
      name, type: "gmc", system: {
        blocks: [setId, "free"], traits: { [setId]: { entries: [{ id: crowd, defId: null, name: "Panicked Crowd", dice: [8] }] } },
        freeTraits: [{ id: foundry.utils.randomID(16), name: "Collapsing Floor", dice: [10] }]
      }
    });
    const market = await make("[Players smoke] Market");
    const offstage = await make("[Players smoke] Offstage");
    let scene = game.scenes.active;
    let createdScene = null;
    if ( !scene ) {
      scene = createdScene = await CONFIG.Scene.documentClass.create({ name: "[Players smoke] Scene", active: true });
    }
    const [token] = await scene.createEmbeddedDocuments("Token", [{
      name: market.name, actorId: market.id, actorLink: true, hidden: true, x: 0, y: 0
    }]);
    return { setId, crowd, market: { id: market.id, uuid: market.uuid }, offstage: offstage.id,
      sceneId: scene.id, createdScene: createdScene?.id ?? null, tokenId: token?.id ?? null };
  });
  try {
    check("the GM puts a location's hidden token in the active scene", Boolean(fixtures.tokenId), fixtures);
    if ( !fixtures.tokenId ) return;
    await roller.waitForFunction(id => game.scenes.viewed?.tokens.has(id), fixtures.tokenId, { timeout: TIMEOUT_MS })
      .catch(() => null);
    const offered = await roller.evaluate(async f => {
      const { openPoolBuilder } = await import("/systems/cortex-prime/module/apps/pool-builder.mjs");
      await game.user.unsetFlag("cortex-prime", "pool");
      const builder = await openPoolBuilder();
      try {
        const context = await builder._prepareContext({});
        const added = await builder.addSceneDistinction(f.market.uuid, f.setId, f.crowd, "hinder");
        return {
          observer: game.actors.get(f.market.id)?.testUserPermission(game.user, "OBSERVER") ?? null,
          names: context.sceneDistinctions.map(c => `${c.label} ${c.rating}`), added,
          pool: builder.pool.map(d => [d.source?.kind, d.source?.traitId, d.size, d.source?.option ?? d.option ?? null])
        };
      } finally {
        await builder.close();
        await game.user.unsetFlag("cortex-prime", "pool");
      }
    }, fixtures);
    check("player 1 can't observe the location", offered.observer === false, offered);
    check("player 1 is offered the location's scene distinction", offered.names.includes("[Players smoke] Market: Panicked Crowd d8"), offered.names);
    check("player 1 isn't offered the location's other traits", !offered.names.some(n => n.includes("Collapsing Floor")), offered.names);
    check("player 1 isn't offered a location with no token in the scene", !offered.names.some(n => n.includes("Offstage")), offered.names);
    check("player 1 adds the scene distinction with Hinder", offered.added === true
      && offered.pool.length === 1 && offered.pool[0][1] === fixtures.crowd && offered.pool[0][2] === 4, offered);
  } finally {
    await gm.evaluate(async f => {
      const scene = game.scenes.get(f.sceneId);
      if ( f.tokenId && scene?.tokens.has(f.tokenId) ) await scene.deleteEmbeddedDocuments("Token", [f.tokenId]);
      if ( f.createdScene ) await game.scenes.get(f.createdScene)?.delete();
      const ids = [f.market.id, f.offstage].filter(id => game.actors.has(id));
      if ( ids.length ) await Actor.implementation.deleteDocuments(ids);
    }, fixtures);
  }
}

/** Remove only the contest, ledger and PC created by this smoke run. */
async function removeContestFixtures(gm, messageId, actorId) {
  await gm.evaluate(async ([id, pcId]) => {
    const ids = game.messages.filter(message => message.id === id
      || (id && message.type === "plotPoints" && message.system.messageRef === id)).map(message => message.id);
    if ( ids.length ) await ChatMessage.implementation.deleteDocuments(ids);
    await game.actors.get(pcId)?.delete();
  }, [messageId, actorId]);
}

async function main() {
  const browser = await chromium.launch(browserLaunchOptions());
  let gm = null;
  let messageId = null;
  let pc = null;
  try {
    gm = await joinWorld(browser, { userName: GM_NAME, password: process.env.CP_TESTS_GM_PASSWORD ?? "" });
    const p1 = await joinWorld(browser, { userName: PLAYER_NAMES[0], password: process.env.CP_TESTS_PLAYER1_PASSWORD ?? "" });
    const p2 = await joinWorld(browser, { userName: PLAYER_NAMES[1], password: process.env.CP_TESTS_PLAYER2_PASSWORD ?? "" });

    const [gmId, p1Id, p2Id] = await Promise.all([gm, p1, p2].map(page => page.evaluate(() => game.user.id)));
    for ( const page of [p1, p2] ) {
      await page.waitForFunction(id => game.users.activeGM?.id === id, gmId, { timeout: TIMEOUT_MS })
        .catch(() => fail("A player session never saw the Gamemaster as the active GM."));
      const facts = await page.evaluate(() => ({ isGM: game.user.isGM, mayQuery: game.user.hasPermission("QUERY_USER") }));
      if ( facts.isGM ) fail("A player session joined as a GM user.");
      if ( !facts.mayQuery ) {
        fail('Players lack the core "query users" permission in this world, so no contest action can be sent.');
      }
    }
    console.log("Three sessions ready.\n");
    await checkStaticTest(gm, p1, p2, p1Id);
    await checkOpposingGmcStress(gm, p1, p1Id);
    await checkSceneDistinctions(gm, p1);

    // Starting: the message is the GM's, and its starter is the player the server reports.
    pc = await gm.evaluate(async owner => {
      const actor = await Actor.implementation.create({
        name: "[Players smoke] Initiator", type: "pc", system: { plotPoints: 0 },
        ownership: { [owner]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER }
      });
      return { id: actor.id, uuid: actor.uuid };
    }, p1Id);
    const sides = [
      { key: "initiator", userId: p1Id, actorUuid: pc.uuid, label: "Player 1 (players smoke)" },
      { key: "opposition", userId: p2Id, actorUuid: null, label: "Player 2 (players smoke)" }
    ];
    const started = await send(p1, { action: "start", type: "contest", sides });
    check("player 1 starts a contest over the query", started.ok === true, started);
    if ( !started.ok ) return;
    messageId = started.value.messageId;

    let seen = await stored(gm, messageId);
    check("the GM wrote the message, and its starter is player 1",
      (seen?.authorId === gmId) && (seen?.system.startedBy === p1Id), seen && { authorId: seen.authorId, startedBy: seen.system.startedBy });
    check("both players see the new message", (await seesRevision(p1, messageId, 0)) && (await seesRevision(p2, messageId, 0)));

    // A roll keeps its real sender.
    const first = await send(p1, { action: "add-roll", messageId, revision: 0, payload: { side: "initiator", total: 11, effectSizes: [8] } });
    check("player 1 enters a total for their side", first.ok === true, first);
    seen = await stored(gm, messageId);
    check("the stored roll names player 1 as its user", seen?.system.flow.rolls?.[0]?.userId === p1Id, seen?.system.flow.rolls);
    check("player 2 sees the write", await seesRevision(p2, messageId, 1));

    // The sender is the session's user, not what a request says.
    const forOther = await send(p1, { action: "add-roll", messageId, revision: 1, payload: { side: "opposition", total: 30, effectSizes: [12] } });
    check("player 1 can't roll for player 2's side", forOther.code === "NOT_YOUR_SIDE", forOther);
    const stale = await send(p2, { action: "add-roll", messageId, revision: 0, payload: { side: "opposition", total: 14, effectSizes: [6] } });
    check("a request against an old revision is refused", stale.code === "STALE_REVISION", stale);
    const gmOnly = await send(p1, { action: "set-high-stakes", messageId, revision: 1, payload: { highStakes: true } });
    check("a player can't set high stakes", gmOnly.code === "GM_ONLY", gmOnly);
    seen = await stored(gm, messageId);
    check("the refusals wrote nothing", (seen?.system.revision === 1) && (seen?.system.flow.rolls?.length === 1), seen?.system);

    const second = await send(p2, { action: "add-roll", messageId, revision: 1, payload: { side: "opposition", total: 14, effectSizes: [6] } });
    check("player 2 enters a total for their side", second.ok === true, second);
    seen = await stored(gm, messageId);
    check("the stored roll names player 2 as its user", seen?.system.flow.rolls?.[1]?.userId === p2Id, seen?.system.flow.rolls);
    check("player 1 sees the write", await seesRevision(p1, messageId, 2));

    const givenIn = await send(p1, { action: "give-in", messageId, revision: 2, payload: { side: "initiator" } });
    check("player 1 gives in", givenIn.ok === true, givenIn);

    // Clean up while there is a GM, then check what a player gets without one.
    const award = await gm.evaluate(([id, actorId]) => {
      const entries = game.messages.filter(message => message.type === "plotPoints" && message.system.messageRef === id);
      return { balance: game.actors.get(actorId).system.plotPoints, accounts: entries.map(entry => entry.system.account.actorId) };
    }, [messageId, pc.id]);
    check("giving in awards exactly one PP to the test PC", award.balance === 1 && award.accounts.length === 1 && award.accounts[0] === pc.id, award);
    await removeContestFixtures(gm, messageId, pc.id);
    pc = null;
    messageId = null;
    await gm.context().close();
    gm = null;
    await p1.waitForFunction(() => !game.users.activeGM, null, { timeout: TIMEOUT_MS })
      .catch(() => fail("Player 1's session still saw an active GM after the Gamemaster left."));
    const noGm = await send(p1, { action: "start", type: "contest", sides });
    check("without an active GM a request is refused before sending", noGm.code === "GM_REQUIRED", noGm);
  } finally {
    try {
      if ( gm && pc ) await removeContestFixtures(gm, messageId, pc.id);
    } finally {
      await browser.close();
    }
  }
}

main().then(() => {
  const failed = checks.filter(c => !c.ok).length;
  console.log(`\n${checks.length - failed} passed, ${failed} failed (${checks.length} total)`);
  if ( failed || !checks.length ) process.exitCode = 1;
}).catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
