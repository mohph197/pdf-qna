// The button shown after an error message in the sidebar: "Log in to Claude
// Code" when its login has expired, "Open in Chrome's viewer" when the PDF's
// site still serves a web page after its human check was passed in the tab,
// otherwise "Open settings" for errors the options page can fix.

import { SETTINGS_ERRORS } from "../../shared/models.js";
import { h } from "./dom.js";

export function errorAction(err) {
  if (err.code === "claude_code_auth") return loginButton();
  if (err.code === "verify_failed" && err.src) {
    return h(
      "button",
      {
        class: "qa-link",
        type: "button",
        onclick: async () => chrome.tabs.update((await chrome.tabs.getCurrent()).id, { url: err.src }),
      },
      "Open in Chrome's viewer",
    );
  }
  if (SETTINGS_ERRORS.has(err.code)) {
    return h("button", { class: "qa-link", type: "button", onclick: () => chrome.runtime.openOptionsPage() }, "Open settings");
  }
  return null;
}

function loginButton() {
  const note = h("span", { class: "qa-login-note", role: "status" });
  const button = h(
    "button",
    {
      class: "qa-link qa-login",
      type: "button",
      onclick: async () => {
        button.disabled = true;
        note.textContent = " Opening a terminal…";
        let res;
        try {
          res = await chrome.runtime.sendMessage({ type: "claudeCodeLogin" });
        } catch (e) {
          res = { ok: false, error: { message: e.message } };
        }
        button.disabled = false;
        note.textContent = res?.ok
          ? " Finish logging in in the terminal window, then try again."
          : ` ${res?.error?.message ?? "Couldn't open a terminal. Run claude auth login in a terminal."}`;
      },
    },
    "Log in to Claude Code",
  );
  return h("span", {}, button, note);
}

