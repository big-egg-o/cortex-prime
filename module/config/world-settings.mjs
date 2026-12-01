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
