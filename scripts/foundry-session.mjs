/**
 * Joins the already-running dev Foundry world "cp-tests" as one of its users, for the command-line
 * test scripts (Decisions ADR-005 fallback: Playwright driving dev Foundry).
 *
 * Nothing here opens or submits anything on /setup, and nothing launches or changes a world: a
 * session joins the world a person launched, the same way that person would.
 * @module scripts/foundry-session
 */

import { existsSync } from "node:fs";

export const BASE_URL = "http://localhost:30000";
export const TIMEOUT_MS = 60_000;
export const WORLD_ID = "cp-tests";
const WORLD_TITLE = "CP Tests"; // the join page's <title>, before login exposes anything else

/** Browsers tried, in order, when no channel or path is set (Linux and macOS). */
const SYSTEM_BROWSERS = [
  "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
];

/**
 * Playwright launch options for the browser the test scripts drive.
 * CP_TESTS_BROWSER_CHANNEL (for example "chrome" or "msedge") or CP_TESTS_BROWSER_PATH (an
 * executable) choose one explicitly. Otherwise Windows uses the installed Edge, and other
 * systems the first installed Chromium or Chrome found.
 * @returns {import("playwright-core").LaunchOptions}
 */
export function browserLaunchOptions() {
  const channel = process.env.CP_TESTS_BROWSER_CHANNEL;
  const args = process.platform === "linux" ? LINUX_GPU_ARGS : [];
  if ( channel ) return { channel, args };
  const executablePath = process.env.CP_TESTS_BROWSER_PATH;
  if ( executablePath ) return { executablePath, args };
  if ( process.platform === "win32" ) return { channel: "msedge" };
  const found = SYSTEM_BROWSERS.find(path => existsSync(path));
  return { ...(found ? { executablePath: found } : { channel: "chrome" }), args };
}

/**
 * Headless Chromium on Linux falls back to software rendering, which makes Foundry's canvas so
 * slow that sheet tests exceed Mocha's 2 s timeout. These flags let it use the real GPU.
 */
const LINUX_GPU_ARGS = ["--enable-gpu", "--use-angle=gl"];

/** @param {string} message @returns {never} */
export function fail(message) {
  throw new Error(message);
}

/**
 * Opens a page in its own browser context (its own cookies, so its own Foundry session), joins
 * "cp-tests" as the named user and waits for `game.ready`.
 * @param {import("playwright-core").Browser} browser
 * @param {{userName: string, password?: string, onConsole?: (text: string) => void}} options
 *   `password` only if the user has one; it comes from the environment, never from a file.
 * @returns {Promise<import("playwright-core").Page>}
 */
export async function joinWorld(browser, { userName, password = "", onConsole }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  if ( onConsole ) page.on("console", msg => onConsole(msg.text()));

  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });

  // The join form is injected by Foundry's own client script after domcontentloaded, not
  // present in the initial HTML, so this has to wait for it rather than check right away.
  const usernameSelect = page.locator("#join-username");
  await usernameSelect.waitFor({ timeout: TIMEOUT_MS }).catch(() => fail(
    `No join page appeared at ${BASE_URL} within ${TIMEOUT_MS}ms. This script never uses /setup, ` +
    `so start dev Foundry (npm run foundry) and launch world "${WORLD_ID}" yourself first, then run this again.`
  ));

  // Before logging in at all: the join page's title is the only thing it exposes about
  // which world is active, so check it names world "cp-tests" and refuse otherwise —
  // never join, let alone run anything, against some other world.
  const title = await page.title();
  if ( title !== WORLD_TITLE ) {
    fail(`The active world is "${title}", not "${WORLD_TITLE}" (world id "${WORLD_ID}"). This ` +
      `script never launches or switches worlds — launch "${WORLD_ID}" yourself, then run this again.`);
  }

  const option = usernameSelect.locator("option", { hasText: userName });
  if ( (await option.count()) === 0 ) {
    fail(`No "${userName}" user on the join page for world "${title}".`);
  }
  await usernameSelect.selectOption({ label: userName });
  if ( password ) await page.locator("#join-password").fill(password);
  console.log(`Joining world "${title}" as ${userName} ...`);
  await page.locator('form[name="join"] button[name="join"]').click();

  await page.waitForFunction(() => window.game?.ready === true, null, { timeout: TIMEOUT_MS })
    .catch(() => fail(`Joined as ${userName}, but game.ready never became true in world "${title}".`));

  // Belt and suspenders: confirm the real world id post-login too, in case a world's
  // display title and id ever drift apart. Still before anything else runs.
  const worldId = await page.evaluate(() => window.game?.world?.id);
  if ( worldId !== WORLD_ID ) {
    fail(`Joined, but game.world.id is "${worldId}", not "${WORLD_ID}". Refusing to go on.`);
  }
  return page;
}
