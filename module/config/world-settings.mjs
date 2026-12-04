/** Reading the game configuration and including a system world setting in a Foundry batch. */
const SYSTEM_ID = "cortex-prime";

export const GAME_CONFIG_SETTING = "gameConfig";

/** @returns {import("../rules/types.mjs").GameConfig} the current world configuration as plain data */
export function getGameConfig() {
  return game.settings.get(SYSTEM_ID, GAME_CONFIG_SETTING).toObject();
}

/**
 * Build the Setting document operation for both a new and an existing world setting.
 * @param {string} key - the system setting key
 * @param {unknown} value - the setting value before JSON encoding
 * @returns {object} a Foundry batch operation
 */
export function settingOperation(key, value) {
  const current = game.settings.get(SYSTEM_ID, key, { document: true });
  const json = JSON.stringify(value);
  if ( current?._id ) return { action: "update", documentName: "Setting", updates: [{ _id: current._id, value: json }] };
  return { action: "create", documentName: "Setting", data: [{ key: `${SYSTEM_ID}.${key}`, value: json }] };
}

/**
 * V14.369 replaces an operation's input array during client preparation. A hook veto or
 * validation failure can shorten that array before the backend sends the remaining batch.
 * Reject the shortened operation at that point, while no balances have been written.
 * @param {object} operation - an Actor, Setting or ChatMessage write in the batch
 * @returns {number} the number of documents expected in its response
 */
function requireAllDocuments(operation) {
  const key = operation.action === "update" ? "updates" : "data";
  let documents = operation[key];
  const count = documents.length;
  Object.defineProperty(operation, key, {
    enumerable: true, configurable: true,
    get: () => documents,
    set(prepared) {
      if ( prepared.length !== count ) throw new Error(`Batch refused by ${operation.documentName} preparation`);
      documents = prepared;
    }
  });
  return count;
}

/** Submit related writes together and refuse a partial batch during client preparation. */
export async function writeCompleteBatch(operations) {
  const counts = operations.map(requireAllDocuments);
  const written = await foundry.documents.modifyBatch(operations);
  return written?.length === counts.length && counts.every((n, i) => written[i]?.length === n);
}

// Trait actions may also grow the Doom Pool. Both writers take turns on the active GM's client.
let pending = Promise.resolve();

/** Run a world resource change after earlier changes finish, including when a write failed. */
export function queueWorldChange(change) {
  const run = pending.then(change);
  pending = run.catch(() => {});
  return run;
}
