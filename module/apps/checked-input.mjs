/**
 * A form dialog that stays open until its data passes a check. DialogV2.input closes on every
 * submit, so a missing name meant a warning and filling in the whole dialog again.
 * @module apps/checked-input
 */

const { DialogV2 } = foundry.applications.api;

/**
 * Like DialogV2.input, but the dialog only closes when `check` accepts the form data. `check` shows
 * its own warning when it refuses, and the user can fix the form or dismiss the dialog.
 * @param {object} config - DialogV2 options, as for DialogV2.input
 * @param {object} [config.ok] - options for the confirmation button
 * @param {(data: object) => boolean} config.check - true to accept the data
 * @returns {Promise<object|null>} the form data, or null if the dialog was dismissed
 */
export function checkedInput({ ok = {}, check, ...config }) {
  return new Promise(resolve => {
    let accepted = false;
    const dialog = new DialogV2(foundry.utils.mergeObject({ position: { width: 400 } }, {
      ...config,
      form: { closeOnSubmit: false },
      buttons: [{
        action: "ok", label: "COMMON.Confirm", icon: "fa-solid fa-check", default: true, ...ok,
        callback: (_event, button) => new foundry.applications.ux.FormDataExtended(button.form).object
      }],
      submit: async (data, app) => {
        if ( !data || (typeof data !== "object") || !check(data) ) return;
        accepted = true;
        resolve(data);
        await app.close({ submitted: true });
      }
    }));
    dialog.addEventListener("close", () => {
      if ( !accepted ) resolve(null);
    }, { once: true });
    dialog.render({ force: true });
  });
}
