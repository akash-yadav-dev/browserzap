# Troubleshooting — Browsio

**Status:** Phase 1 in progress · Phase 0 audit complete · **nothing is released.** The extension has
**not** yet been loaded in a browser and **no end-to-end test has been run.** This guide therefore
describes intended behaviour and known failure modes; it is **not** a record of problems observed on
a running system, because the system has not been run end-to-end.

Browsio is a local-first bridge that lets an MCP-connected AI agent act on the browser tab you
already have open — same Chrome profile, same cookies, same session. The client leg is **stdio**; the
only network listener is a WebSocket bound to `127.0.0.1:9334`, authenticated with a per-install
pairing token.

> **Shell note.** On the reference machine, **PowerShell is blocked by group policy.** Use **`cmd`**
> or the provided **npm scripts**; do not rely on `.ps1` scripts here.

---

## 1. Quick checks first

- **Run the health check:** `npm run health`. It reports the bridge secret (presence and path),
  whether the bridge port is listening, bridge process reachability, extension build freshness, and
  the node version — with actionable next steps per failure. It does **not** open a browser.
- **Read the bridge's stderr.** Start the bridge from a terminal and watch the log; most pairing,
  bind and protocol problems surface there first. See §14.

---

## 2. Side panel says "not paired"

- **Symptom:** the side panel shows the extension is not paired with the bridge.
- **Cause:** the extension does not yet hold the current pairing token, or the token was never
  copied across.
- **Fix:** run `npm run bridge -- --print-token`, then paste the printed token into **Settings →
  Pairing token** in the side panel. (The bridge-secret file lives at
  `%LOCALAPPDATA%\Browsio\bridge-secret` on Windows.)

---

## 3. "Token rejected"

- **Symptom:** pairing is refused; the token you entered is not accepted.
- **Cause:** the bridge secret changed (for example the secret file was deleted or regenerated), or
  you are pairing against a **different install** than the one that printed the token.
- **Fix:** re-pair. Print the token from the install you actually want to connect to
  (`npm run bridge -- --print-token`) and paste that one in. A rejected token closes the socket with
  close code **`4003`** (unauthorized / token rejected).

---

## 4. "Conflict — another browser is already connected"

- **Symptom:** the connection drops or refuses with a conflict.
- **Cause:** only **one browser install** may attach at a time. Another browser install is already
  attached to the bridge.
- **Fix:** close the other browser install (the one already holding the attachment), then reconnect.
  This is deliberate: the bridge **fails closed** with close code **`4002`** and does **not** silently
  evict the existing attachment.

---

## 5. "Bridge port already in use"

- **Symptom:** the bridge refuses to start because port `9334` is taken.
- **Cause:** a bridge is **already running.**
- **Fix:** this is usually **fine** — an existing bridge is the one to use. MCP **clients connect as
  clients**; they do not start a second bridge. Do not start a second instance on the same port.
  (Only if the port is held by something else entirely should you investigate further.)

---

## 6. Extension not connected / `BRIDGE_DISCONNECTED`

- **Symptom:** the extension reports it is disconnected from the bridge; a tool returns
  `BRIDGE_DISCONNECTED`.
- **Cause:** one of — the **bridge is not started**; the **extension is not loaded**; or the two are
  pointed at the **wrong port.**
- **Fix:**
  1. Confirm the bridge is running (see §1, §14).
  2. Confirm the extension is loaded: `chrome://extensions` → **Developer mode** → **Load unpacked**
     and point it at the built extension.
  3. Confirm the port matches the single expected listener, **`127.0.0.1:9334`.**

---

## 7. The page shows a debugging banner

- **Symptom:** the tab shows "…started debugging this browser".
- **Cause:** the extension has attached to the tab with `chrome.debugger` (CDP 1.3).
- **Fix:** **none needed — this is expected behaviour.** The infobar appears while the extension is
  attached and disappears when it detaches. It is visible by design and is the opposite of stealth;
  Browsio does not hide it.

---

## 8. "Click did nothing" and "target ambiguous"

- **Symptom:** a click appears to have no effect, or the tool reports the target was ambiguous.
- **Cause:** Browsio **fails closed** on ambiguity. If a target does not resolve to exactly one safe
  match, it does not guess. A dispatched click that does not change state is reported honestly as not
  completed, not as success.
- **Fix:** **this is expected fail-closed behaviour, not a bug.** Make the target unambiguous (more
  specific name/label), or re-observe the page and retry. If the target genuinely does not exist, the
  tool returns `TARGET_NOT_FOUND`; if several match, `TARGET_AMBIGUOUS`.

---

## 9. "No active tab"

- **Symptom:** a tool returns `NO_ACTIVE_TAB`.
- **Cause:** the extension has **no tab in this session yet** — no tab has been selected/created for
  this session.
- **Fix:** open or select a tab (for example with `browser_new_tab` / `browser_list_tabs` /
  `browser_switch_tab`), then retry.

---

## 10. `chrome://` pages are not supported

- **Symptom:** attachment or action fails on a `chrome://` (or similar privileged) page.
- **Cause:** `chrome.debugger` cannot attach to privileged pages such as `chrome://`.
- **Fix:** **none — these pages are out of scope.** A failure here returns `UNSUPPORTED_PAGE`. Use a
  normal web page.

---

## 11. Pairing token handling

- The token is 32 random bytes, hex-encoded, written with mode `0600`.
- **On Windows the POSIX `0600` mode is advisory** — the file inherits the user-profile ACL under
  `%LOCALAPPDATA%`. Do not treat the file as confidential purely because of the POSIX mode.
- The token is **never logged** and **never rendered back into the side panel** — retrieve it from
  the secret file or `npm run bridge -- --print-token`.

---

## 12. Fully reset Browsio

1. **Remove the extension:** `chrome://extensions` → Developer mode → remove the unpacked Browsio
   extension.
2. **Delete the bridge-secret file:**
   - Windows: `%LOCALAPPDATA%\Browsio\bridge-secret`
   - otherwise: `$XDG_CONFIG_HOME/Browsio/bridge-secret`
3. **Clear `chrome.storage.local`** (removing the extension clears it; it can also be cleared from
   the extension while installed).

Then re-pair from scratch (§2).

---

## 13. Error codes you may see (and which are NOT implemented yet)

**WebSocket close codes — implemented in the Phase 1 bridge** (the only backwards-compatible codes
that exist today):

| Code | Meaning | First thing to check |
|---|---|---|
| `4001` | replaced | Another connection took over the role. |
| `4002` | conflict — another browser install already attached | Close the other install (§4). |
| `4003` | unauthorized / token rejected | Re-pair (§2, §3). |
| `4004` | protocol / rate | Bad/mismatched protocol version, or rate limit exceeded (50 msg/s per connection). |

**Standard result-envelope error codes — NOT yet implemented.** The versioned, task-level tool
contract with a standard result envelope is planned for **Phase 2** and **does not exist yet.** The
following codes are the intended taxonomy and are **not emitted by code today**; where they are used
above, they describe intended behaviour, not observed output:

`NO_ACTIVE_TAB`, `PERMISSION_REQUIRED`, `UNSUPPORTED_PAGE`, `TARGET_NOT_FOUND`, `TARGET_AMBIGUOUS`,
`STALE_SNAPSHOT`, `UNSUPPORTED_CONTROL`, `POLICY_BLOCKED`, `USER_ACTION_REQUIRED`, `TIMEOUT`,
`CANCELLED`, `BRIDGE_DISCONNECTED`.

Do not expect any code outside these two sets — no other error codes are defined.

---

## 14. Reading the bridge's stderr

Start the bridge from a **`cmd`** terminal (PowerShell is blocked by group policy — see the note at
the top) and read its stderr as it runs. Pairing failures, bind failures and protocol problems are
reported there. The health check (§1) is the quickest first pass; the bridge's stderr is where the
detail is.

---

## 15. Environment reminder

The only supported configuration today is **Windows 11 (build 26200) x64**, **Chrome 155.0.8059.80**
(extension loaded unpacked), **Node.js v24.14.1 / npm 11.11.0** (declared engine: node >= 20).
**macOS, Linux, Firefox, Edge, Brave, any Chrome below 155, and remote/hosted operation are not
supported.** If you are outside this matrix, problems are outside scope — see
`docs/SUPPORT_MATRIX.md`.
