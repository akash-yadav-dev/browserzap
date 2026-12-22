# Troubleshooting — BrowserZap

**Status:** released — 0.7.0 is the public launch. The extension is installed from the Chrome Web Store
(`bbnmhaonicbmljhbahimpgfafbjoijpe`) and the companion program from npm. This guide collects problems seen on a
running system, in the test suites and in the owner's own Chrome, plus the failure modes the code is built to report.

BrowserZap is a local-first bridge that lets an MCP-connected AI agent act on the browser tab you
already have open — same Chrome profile, same cookies, same session. The client leg is **stdio**; the
only network listener is a WebSocket bound to `127.0.0.1:9334`, authenticated with a per-install
pairing token.

> **Shell note.** On the reference machine, **PowerShell is blocked by group policy.** Use **`cmd`**
> or the provided **npm scripts**; do not rely on `.ps1` scripts here.

---

## 1. Quick checks first

- **Check the install order first.** The extension is installed from the Chrome Web Store
  (<https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe>); the companion program from npm
  (`npm install -g browserzap`), then `browserzap setup`. The npm package ships no extension: *Load unpacked* is a
  **developer path** from a source checkout, and the helper accepts that build only after
  `browserzap setup --dev` (ADR-013).
- **Run the setup check:** `npx browserzap doctor` (or `node bridge-server\index.js doctor`). It
  checks the native messaging host manifest, `allowed_origins`, the launcher, the HKCU registry
  value, the extension id derived from `src/manifest.json`, and whether an authenticated bridge
  answers. Each failure prints the next action. It is read-only.
- **Run the health check:** `npm run health`. It reports the bridge secret (presence and path),
  whether the bridge port is listening, bridge process reachability, extension build freshness, and
  the node version — with actionable next steps per failure. It does **not** open a browser.
- **Read the bridge's log file.** Most pairing, bind and protocol problems surface there first.
  See §14.

### 1a. Native messaging host: the extension never connects by itself

The normal install pairs through Chrome's native messaging channel (ADR-010); there is no token to
copy. If the side panel shows **Not paired yet** and **Run: npx browserzap setup**, work through this
list:

| Symptom in Chrome's log or the panel | Cause | Fix |
|---|---|---|
| `Specified native messaging host not found` | The host manifest or HKCU value is missing, or Chrome has not re-read it | Run `npx browserzap setup`, then reload the extension in `chrome://extensions`. Check the key: `reg query "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.browserzap.bridge" /ve` |
| `Access to the specified native messaging host is forbidden` | The manifest's `allowed_origins` does not match the loaded extension id | `npx browserzap doctor`; if the manifest key changed, run `npx browserzap setup` again. Only Google Chrome is registered — Chrome Beta, Canary, Chromium, Edge and Brave are not |
| `Native host has exited` | The helper could not start Node, or the bridge port is held by something else | Run `npx browserzap doctor`; check `<config dir>\logs\bridge-YYYY-MM-DD.log`; try `node bridge-server\native-host.js` by hand (it waits for one framed message, so it will time out without one) |
| The host is registered but the panel still waits | The bridge is starting slowly, or the helper's answer failed the authenticated probe | Wait for the first bounded attempt (the extension retries at most every 30 s), then `npx browserzap doctor`; `npm run bridge:restart` replaces an outdated bridge |
| You use a Chromium that does not read this HKCU key | BrowserZap only registers Google Chrome | Use the token fallback in §2 |

The helper is a key-holder and starter only: the bridge stays loopback-only and authenticated, and
the extension still speaks protocol 4. Setup writes under your own profile and HKCU, never HKLM.

---

## 2. Side panel says "not paired"

- **Symptom:** the side panel shows the extension is not paired with the bridge.
- **Cause:** the extension does not yet hold the current pairing token. Normally that is because
  `npx browserzap setup` has not run (or Chrome has not reloaded the extension since), so the
  native messaging host cannot hand the token over.
- **Fix:** run `npx browserzap setup`, then reload the extension in `chrome://extensions`. The side
  panel should connect on its own within a second or two. `npx browserzap doctor` says which check
  failed.
- **Fallback (native messaging unavailable):** run `npm run bridge -- --print-token`, then paste the
  printed token into **Settings → Pairing token** in the side panel. The bridge-secret file lives at
  `%LOCALAPPDATA%\BrowserZap\bridge-secret` on Windows. The token is never logged and never rendered
  back into the panel.

---

## 3. "Token rejected"

- **Symptom:** the side panel says the saved pairing token was rejected.
- **Cause:** the bridge secret changed (for example the secret file was deleted or regenerated), or
  you are pairing against a **different install** than the one that issued the token.
- **Fix:** the extension already asks the native host once for the current secret when it has one
  stored, so this usually clears itself on the next connection. If it does not, run
  `npx browserzap setup` and reload the extension (the host reads the current `bridge-secret`).
  Falling back to the token path, print it from the install you actually want to connect to
  (`npm run bridge -- --print-token`) and paste that one in. A rejected token closes the socket with
  close code **`4003`** (unauthorized / token rejected).

---

## 4. Several Chrome profiles (work and personal accounts)

- **Since protocol 4**, every Chrome profile with BrowserZap installed and paired can connect at the same time
  (docs/MULTI_PROFILE.md). Name each one in its side panel (**Settings → Profile name**).
- **`PROFILE_REQUIRED`** in a result means more than one profile is connected and the session has not chosen. Nothing
  was done. The agent calls `browser_list_profiles` and `browser_select_profile`, or set `BROWSERZAP_PROFILE` in the
  MCP client's config.
- Older bridges (protocol 3 and earlier) accepted one profile and refused the next with close code `4002`. If you
  still see that, an old bridge is running: `npm run bridge:restart`.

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
  2. Confirm the extension is installed: `chrome://extensions` lists BrowserZap — install it from the
     Chrome Web Store. A developer's unpacked build is loaded with **Load unpacked** from the
     checkout's `extension/` folder, after `browserzap setup --dev`.
  3. Confirm the port matches the single expected listener, **`127.0.0.1:9334`.**

---

## 7. The page shows a debugging banner

- **Symptom:** the tab shows "…started debugging this browser".
- **Cause:** the extension has attached to the tab with `chrome.debugger` (CDP 1.3).
- **Fix:** **none needed — this is expected behaviour.** The infobar appears while the extension is
  attached and disappears when it detaches. It is visible by design and is the opposite of stealth;
  BrowserZap does not hide it.

---

## 8. "Click did nothing" and "target ambiguous"

- **Symptom:** a click appears to have no effect, or the tool reports the target was ambiguous.
- **Cause:** BrowserZap **fails closed** on ambiguity. If a target does not resolve to exactly one safe
  match, it does not guess. A dispatched click that does not change state is reported honestly as not
  completed, not as success.
- **Fix:** **this is expected fail-closed behaviour, not a bug.** Make the target unambiguous (more
  specific name/label), or re-observe the page and retry. If the target genuinely does not exist, the
  tool returns `TARGET_NOT_FOUND`; if several match, `TARGET_AMBIGUOUS`. A `wait_for_state` whose
  `target` matches two elements (e.g. `role: "textbox"` on a login form) now answers with
  `TARGET_AMBIGUOUS` and the candidates at once, instead of waiting for the timeout.
- **Clickable rows and cards:** `<tr>`/`<div>` elements that only have a click handler and
  `cursor: pointer` are listed by `page_inspect` with `role: "clickable"`. Target one by a `ref`, by its
  whole visible text, or by a cell's text (`{ "text": "AP-10172" }` clicks the row holding it). Two rows
  holding the same text are ambiguous; use `within` or a `ref`.

---

## 9. "No active tab"

- **Symptom:** a tool returns `NO_ACTIVE_TAB`.
- **Causes:**
  - the tab the agent was using was closed (by you, or by the site), or
  - another tab in the agent's tab group became active (you clicked it, or Chrome activated it after a close).
  BrowserZap reports this **once** and does nothing, so the agent never acts on a page it did not choose (0.3.0).
- **Fix:** the agent calls `browser_list_tabs` + `browser_switch_tab`, or `browser_new_tab` / `browser_navigate`,
  then `page_inspect`. `browser_navigate` is always allowed right after the notice.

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
- The normal path does not involve you at all: `browserzap setup` registers
  `com.browserzap.bridge`, Chrome starts it when the extension asks, and it answers with
  `{ port, token, protocolVersion }`. The helper writes only that framed reply to stdout and logs
  nothing that contains the token (ADR-010). Printing the token is the fallback.

---

## 12. Fully reset BrowserZap

**The automated way** (non-interactive, prints every path it removes, safe to repeat):

```cmd
npx browserzap uninstall          :: host registration + installed extension copy; your data stays
npx browserzap uninstall --purge  :: and the config folder (secret, workflows, reports, screenshots, licence)
```

This also removes the native messaging host manifest, its launcher and the
`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.browserzap.bridge` value — but only if
BrowserZap wrote them. The `--uninstall` flags on `bridge-server\index.js` are the same command;
`--no-registry` skips the registry step.

The manual steps below are the same thing by hand.

1. **Remove the extension:** `chrome://extensions` → BrowserZap → **Remove** (a developer's unpacked
   copy is removed the same way).
2. **Delete the bridge-secret file:**
   - Windows: `%LOCALAPPDATA%\BrowserZap\bridge-secret`
   - otherwise: `$XDG_CONFIG_HOME/BrowserZap/bridge-secret`
3. **Clear `chrome.storage.local`** (removing the extension clears it; it can also be cleared from
   the extension while installed).
4. **Remove the native messaging host** (Windows):
   ```cmd
   reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.browserzap.bridge" /f
   ```
   and delete `%LOCALAPPDATA%\BrowserZap\native-host\` (the manifest and launcher). On macOS/Linux
   delete the manifest from Chrome's `NativeMessagingHosts/` directory.
5. **Optional:** delete `workflows\`, `runs\` and `license` in the same folder as the bridge secret. This removes
   saved workflows, Pro run reports and the licence. Keep them if you only want to re-pair.

Then set up and pair from scratch: `npx browserzap setup`, reload the extension (§2).

---

## 13. Error codes you may see

**WebSocket close codes (bridge):**

| Code | Meaning | First thing to check |
|---|---|---|
| `4001` | replaced | Another connection took over the role. |
| `4002` | conflict, from bridges before protocol 4 (one profile at a time) | `npm run bridge:restart` (§4) |
| `4003` | unauthorized / token rejected | Re-pair (§2, §3). |
| `4004` | protocol / rate | Rate limit exceeded (50 msg/s per connection). |
| `4005` | version mismatch | The extension, bridge and MCP server must be the same build (§16). |

**Tool result codes** (`error.code` in every failed result) — the full table with causes and what
to do is in [`TOOL_CONTRACT.md` §3](TOOL_CONTRACT.md#3-error-taxonomy). The ones people ask about:

| Code | Usually means |
|---|---|
| `TARGET_AMBIGUOUS` | Working as intended: two elements match; use a `ref` or add `within` |
| `USER_CONFIRMATION_REQUIRED` | Press **Approve once** in the side panel; the agent repeats the call |
| `USER_ACTION_REQUIRED` | A sensitive field, a CAPTCHA/MFA page, or you have control — do the step yourself |
| `PERMISSION_REQUIRED` | You pressed *Cancel* on Chrome's debugging bar; hand control back in the side panel to allow it again |
| `POSTCONDITION_NOT_MET` | The action ran but the expected result did not appear — check the page before repeating anything |
| `UNSUPPORTED_PAGE` | Blank tab, `chrome://`, Web Store or an error page |
| `NO_ACTIVE_TAB` | The agent's tab closed or changed; see §9 |
| `WORKFLOW_NOT_FOUND` | No saved workflow by that name; `workflow_list` shows what exists (§18) |
| `FEATURE_REQUIRES_PRO` | A BrowserZap Pro feature on the free plan, or the licence has expired (§19) |

---

## 14. Reading the bridge's stderr and log file

Start the bridge from a **`cmd`** terminal (PowerShell is blocked by group policy — see the note at
the top) and read its stderr as it runs. Pairing failures, bind failures and protocol problems are
reported there. The health check (§1) is the quickest first pass; the bridge's stderr is where the
detail is.

A bridge started in the background by the MCP server or by the native host writes to
`<config dir>\logs\bridge-YYYY-MM-DD.log` (Windows:
`%LOCALAPPDATA%\BrowserZap\logs\bridge-YYYY-MM-DD.log`). The native host appends value-free JSON
lines there too: `hello_served`, `bridge_found`, `bridge_starting`, `bridge_unavailable`,
`bad_frame`, `wrong_origin`. The install token never appears in that file; `npx browserzap doctor`
and the log together usually identify a native messaging failure without opening Chrome's own log.

---

## 15. Environment reminder

The supported configuration is **Windows 10/11 x64** with **Chrome 155.0.8059.80** (extension installed from the
Chrome Web Store), **Node.js v24.14.1 / npm 11.11.0** (declared engine: node >= 22). Microsoft Edge and WSL work but
are not claimed; **macOS and Linux are CI only**, and **Firefox, Brave, any Chrome below 155 and remote/hosted
operation are not supported.** If you are outside this matrix, problems are outside scope — see
`docs/SUPPORT_MATRIX.md`.

---

## 16. "Failed to load extension … Manifest file is missing or unreadable"

**Developer path only** (a store install cannot show this).

- **Cause:** Chrome reloaded the unpacked extension while its folder was missing. Builds before
  v0.2.0 deleted `extension/` at the start of `npm run build`; a Chrome restart or a reload click in
  that window produced this dialog. A wrong folder chosen in *Load unpacked* (e.g. `dist` or the repo
  root) gives the same message.
- **Fix:** press OK, run `npm run build` once more (it now updates `extension/` in place and writes
  `manifest.json` last, so the folder is never without a manifest), then press reload ↻ on the
  BrowserZap card. If the card is gone: *Load unpacked* → the repo's `extension` folder.
- **Version mismatch (4005):** after pulling new code, rebuild, reload the extension **and** restart
  your agent (it runs the MCP server) and any `npm run bridge` you started yourself.

## 17. Screenshots switch tabs; the agent's tab stays in the background

Chrome does not render background tabs, so `screenshot_capture` brings the agent's tab to the front
of its window before capturing.

Clicks no longer need the tab in front: since 0.8.5 focus emulation gives a background tab trusted
clicks, keys and typing. Only when the debugger is refused (another debugger attached, a policy) do
`element_click` and checkbox/radio fills dispatch the click **inside the page** on the exact resolved element. The result says so:
`evidence.clickVia: "dom"` for a click, `evidence.input: "dom"` for a fill. A visible tab keeps
trusted input. This was D-14: before the fix a real, visible Chrome produced zero click events in the
background tab while headless Chromium (which still renders background pages) passed every test.
Everything else — inspect, navigate, fill text, select, scroll, wait — works on a background tab
without taking focus. If a site ignores a key press, bring the tab to the front first; key events
still go through trusted input.


---

## 16a. "Version mismatch: this bridge speaks protocol N, the client sent M"

A bridge started before an update (by `npm run bridge` or an MCP client) is still running the old code; rebuilding
changes the files, not the running process. Run:

```cmd
npm run bridge:restart
```

It asks the process on 127.0.0.1:9334 for its protocol, stops it only if it is an outdated BrowserZap bridge (a
`node` process), and starts the current bridge in that terminal. A current bridge is left alone; anything that is not a
BrowserZap bridge is never touched (`--force` overrides, for a bridge that no longer answers). `npm run health` and
the side panel point here when they see an older bridge.

Since audit phase 4, an MCP client that starts an updated BrowserZap does this itself: its MCP server replaces an older
bridge on the port (stderr `bridge_outdated`, then `bridge_replaced`). Reload the extension afterwards. A bridge
started by a client writes its log to `<config dir>\logs\bridge-YYYY-MM-DD.log`; look there when it misbehaves.

---

## 17a. Slow sites

Click, fill and select wait up to **5 s** for their element to appear and become usable, polling, so a slow form
needs no extra step. If a site is slower than that:

- The result is `TARGET_NOT_FOUND` / `TARGET_NOT_INTERACTABLE` with `(waited 5000 ms)`. The agent can repeat the
  call with `timeoutMs: 15000`, or use `wait_for_state` for something specific (`text`, `target`).
- A click whose effect arrives late reports `noObservableChange`. Repeat the check with `wait_for_state`, or pass
  `timeoutMs` / `expect` on the click. Do not click again if it submitted something.
- Pages that rely on their own timers can be held back by Chrome when the tab has been in the background for more
  than five minutes. Bring the tab to the front (§17).

**Slow servers** (anything up to two minutes, ADR-007 *Revision*). Every `timeoutMs` accepts up to 120000.

| You see | It means | Do |
|---|---|---|
| `browser_navigate` → `TIMEOUT`, `waitingFor: "server response"` | The server sent nothing back within `timeoutMs` | Retry later, or with a larger `timeoutMs`. The tab may still finish loading: `page_inspect` first |
| `browser_navigate` → `TIMEOUT`, `waitingFor: "page content"` | The server answered, but the page never became usable | `page_inspect`; retry with a larger `timeoutMs` |
| `loaded: "dom"` | The page is usable; an image, ad or tracker never finished | Nothing: carry on |
| `NAVIGATION_FAILED` with `httpStatus` and `retryable: true` (429, 502, 503, 504…) | The server is busy or briefly down | Wait, then navigate again |
| `NAVIGATION_FAILED` with `retryable: false` (404, 403, 500…) | Wrong URL, no access, or a server bug | Check the URL; do not act on the error page |
| `pageBusyMs` in a result, or `TIMEOUT` saying the page did not respond | The page blocked its own main thread (a heavy app starting) | Larger `timeoutMs`; if it keeps happening, the tab may be frozen |
| Your MCP client gives up after about 60 s on a long call | The client has its own request timeout | BrowserZap sends MCP progress every 5 s when the client asks for it (a `progressToken`); clients that reset their timeout on progress keep waiting. If yours does not, keep single calls under a minute and split long waits into several `wait_for_state` calls |
| `likelyCause` in a failed result | What the page was doing when the step gave up | `server_slow` / `downloading` / `still_rendering`: give it more time. `page_busy`: the tab is overloaded. `not_on_page`: the element is not there; inspect the page. `npm run logs` shows the same for past runs |

**An antivirus long-poll made a loaded page look slow.** Kaspersky (and similar security suites) inject
`https://gc.kes.v2.scr.kaspersky-labs.com/<guid>/<guid>/longpooling` into pages. It never finishes by design, so before
this fix it was the `slowestRequest` and the whole step was reported as `server_slow`. Requests that are not the page's own
are now ignored for diagnosis: known security-suite hosts (and their subdomains), `chrome-extension://` URLs,
`EventSource`/`WebSocket` connections, and any path containing `longpoll`, `longpooling`, `eventsource` or `socket`. They
are not counted in `pendingRequests` either, so a page with only an injected long-poll open reports `not_on_page` (the
element really is absent) instead of `server_slow`. The list lives in one place:
`src/actions/request-filter.ts`. If a site is still blamed for a request that is visibly not its own, add the host or
path token there and cover it in `tests/request-filter.test.mjs`.

---

## 18. Workflows

| Symptom | Cause | Fix |
|---|---|---|
| `workflow_record stop` says a step "used ref … which could not be turned into a role and name" | A ref from an old snapshot, for an element the agent never inspected | Record again; target by `role` + `name` or `label` |
| A run stops with `TARGET_NOT_FOUND` / `TARGET_AMBIGUOUS` at step N | The site changed since recording | `page_inspect`, then record again (Pro keeps the old version) |
| A run stops with `USER_CONFIRMATION_REQUIRED` | A consequential click; approvals are never stored | Approve in the side panel; the agent continues with `startAt` + `approvalId` |
| A run stops with `POLICY_BLOCKED` | A step (or a URL parameter) leaves the workflow's origins, or `BROWSERZAP_ALLOWED_ORIGINS` excludes them | Re-record on the right site, or add the origin with `workflow_save` `origins` |
| `workflow_list` shows `broken` | The JSON file was edited by hand and fails a check | The `broken` text names the problem; fix the file or delete it |
| "The free plan keeps up to 10 workflows" | The free limit on saved workflows | Delete one, or upgrade (§19). Existing workflows keep working |

Workflow files live in `%LOCALAPPDATA%\BrowserZap\workflows\`. See [WORKFLOWS.md](WORKFLOWS.md).

---

## 19. Licence and BrowserZap Pro

```cmd
node bridge-server\index.js --license-status
```

| Status | Meaning | Fix |
|---|---|---|
| `none` | Free plan | — |
| `valid` | Pro active until the date shown | — |
| `grace` | Paid period ended; Pro stays on for 14 more days | Renew; activate the new token with `--license <token>` |
| `expired` | Back on the free plan; nothing was deleted | Renew |
| `invalid` | The licence file is damaged or the token is not genuine | Activate a fresh token, or `--license-remove` |

`FEATURE_REQUIRES_PRO` with "the @browserzap/pro package is not installed" means the licence is fine but the Pro
package is missing; install it next to BrowserZap (see [PRO.md](PRO.md) §5).

---

## 20. Upgrading, uninstalling and rolling back

| What you see / want | Do |
|---|---|
| Install BrowserZap again | The extension from the Chrome Web Store (<https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe>), then `npm install -g browserzap` and `browserzap setup` |
| After an update the extension is refused with "this bridge speaks protocol N" | A bridge from before the update is still running: `npm run bridge:restart` (§16a) |
| The extension is older than the companion program | Chrome updates store extensions on its own; open `chrome://extensions` and press **Update**. `browser_status` shows the connected version and says when it lags |
| An old file (`content.js`, a renamed bundle) is still in the extension folder after an update | **Developer path:** `--extension` syncs the folder: it copies the new files and removes files the new version does not have. Run it again, then reload the card |
| Stop using BrowserZap but keep the data | Remove the extension in `chrome://extensions`, then `npx browserzap uninstall` — it removes the native messaging host registration and any developer copy under `<home>\BrowserZap\extension`, prints what it removed, and keeps the config folder |
| Remove everything | `npx browserzap uninstall --purge` — also removes the config folder (secret, workflows, runs, screenshots, logs, licence). **Not reversible** |
| `--uninstall` refused | It only deletes BrowserZap's own folders and says why: *"not recognised as BrowserZap's folder"* means `BROWSERZAP_HOME` points at a folder with no `bridge-secret` or `paired.json`, so BrowserZap did not create it; *"contains the home directory"* means the path is an ancestor of your profile. **Nothing was deleted** — fix the path or delete by hand |
| Chrome still lists the extension after `--uninstall` | A program cannot unload a loaded extension: `chrome://extensions` → BrowserZap → **Remove** |
| A release broke something; go back one version | `npm i -g browserzap@<previous>` and `browserzap setup`; the extension follows the store, so the store half is the dashboard's rollback to the previous package plus Google's review ([RELEASE.md](RELEASE.md) §7). Your data is not touched |

**What survives an upgrade:** the whole config folder — pairing token (so nothing needs re-pairing), `workflows\`,
`runs\`, `screenshots\`, `logs\` and the licence. An install from before the rename keeps working: the old `Browsio`
folder is renamed to `BrowserZap` once, and an existing `BrowserZap` folder always wins (the old one is left alone).

**Rolling back does not re-pair you**, does not unload the extension, and does not delete data the newer version
wrote. The one step people forget is `npm run bridge:restart`: rebuilding changes the files, not the running process.
