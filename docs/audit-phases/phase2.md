# Phase 2: remaining security hardening and reliability
Coordinator verdicts after reading the source. "Adjusted" means the report's fix is wrong or too broad; follow this text.

- SEC-H1 adjusted. verifyClient: accept only loopback Host values (127.0.0.1, localhost, [::1], any port) and reject any Origin that is not absent or an extension origin (chrome-extension://<32 a-p>). Do NOT pin extension ids (dev and E2E builds differ). KEEP re-pairing of an already paired instance (documented rule 1 in pairing.js; ids are unguessable). The real hole is a website pairing first on a fresh install. Check WSL (docs/WSL.md), native-host and probe clients still connect.
- SEC-H2 confirmed. Generalise system-bin.js and use it for tasklist, taskkill, netstat (chrome-launcher.js, probe.js, setup.js). Keep the reg test stub. Look for other bare Windows executables.
- SEC-H3 confirmed. secretLooking(): macOS/Linux browser profile paths, config dir compared after realpath and without trailing slash, common credential stores (Keychains, Windows Credentials/Protect/Vault, .config/gh, .pgpass, .bzkey). Fix `rel.startsWith('..')` for names such as `..foo.txt` here and in index.js pathInside.
- SEC-H4 adjusted. Refuse `pause` only when the person took control (controlMode 'user') and no hand-off is open. An agent calling task_pause while its own hand-off is open (for example after a refused sensitive fill) must keep working; check Stop pressed during an open hand-off.
- SEC-H5 adjusted. doEmulate: checkPage, except reset:true, which must always be able to clean up. new_tab: validateNavigationUrl + allowedOrigins (no embedded credentials), trace how allowedOrigins reaches each action. profileProbe: do not inject into a page outside allowedOrigins after a redirect, but a redirect to a login host is the normal "signed out" case: return an honest verdict from the URL alone, not an error that breaks it.
- SEC-H6 adjusted. Redact JWT/bearer patterns in cross-origin request paths; Refresh and Link headers; quoted credential pairs; 5-part JWE; url(...) in CSS values; tabChanges/tabNotice URLs (query credentials). Do NOT add blanket plural rules: "max_tokens", "total_tokens" and "tokens": 123 must stay readable (add that as a test); only string-valued clear cases such as "secrets".
- SEC-H8 confirmed. Comment screenshot masking must walk shadow roots and contenteditable=plaintext-only; container text must not include sensitive editable text; recorder.ts must check sensitivity before caching a value (still de-duplicate).
- SEC-H10 confirmed. Persist controlMode together with the open pause, and userDetachedTabs, in chrome.storage.session; restore before the first action is handled (await it). A person's Stop must survive a worker restart; a new session must not inherit it; clear at session end and tab removal. For emulation the `touched` record already exists: only close a real gap.
- SEC-H11 partly. Cap unauthenticated sockets and the pre-auth frame size (a hello is small). cmdArg: refuse or correctly handle % and quotes; check who controls the input first (it is the user's own MCP config, so keep it small).
- BUG-H2 confirmed. The keepalive port is not reopened after our own disconnect (onDisconnect does not fire on the caller). Reconnect exactly once. Settings must not open side panel ports, while the panel still connects before first paint.
- BUG-H3 confirmed in parts. emulation.ts command(): re-attach is a no-op while attachedTabs still holds the tab; share input.ts recovery. clearSession deletes `attaching` while an attach is in flight. collectByRole/busyState can match our own overlay hosts. Check the doViewport zoom/hold claim yourself.
- SEC-M1 confirmed: result/event on the slow path must come from the profile bound to that session/in-flight id, as the fast path requires. Keep legitimate events (user_handoff, late results, the built-in panel session).
- SEC-M2 confirmed: own-property lookups in profile-labels (null-prototype or hasOwn), also after JSON load.
- SEC-M3 verify: summaries with substituted parameter values must be masked before they are stored.
- SEC-M4 verify: a default on a parameter used in a sensitive field; safeUrl userinfo when the URL has a template.
- SEC-M5: contain feedback file names from batch.json to the batch folder; redact credentials in stored page URLs (keep ordinary queries, the agent uses them).
- SEC-M6: --purge needs a distinctive marker (bridge-secret/paired.json); restart-bridge must confirm the process is a BrowserZap bridge, yet still work for an old or differently-keyed bridge, which is the command's purpose.
- SEC-M7: Object.hasOwn for required; additionalProperties:false on RETRY_STEP only if existing saved workflows still load; bound recursion.
- SEC-M8 adjusted: `!sender.tab` would break the panel and Settings opened as tabs. Check that sender.url is an extension page of ours instead. Validate the port range and the session type.
- SEC-M9: confirmed for the ring listeners under reduced motion. Headings behind a modal: scope only if it fits what snapshot promises.
- SEC-M10: check `.pill-wait` use (the class is missing); pass the real bridge port.
- SEC-M11: only the failing network field is named; agentTabUrls ref-count.
- SEC-M12: add settings.html to lint INV-3; atomic writes in feedback.js/profile-labels.js. Skip entitlements and the session-id length.

## Split (two runs, each implemented, reviewed and committed on its own)
- **2a, bridge (Node):** SEC-H1, H2, H3, H11, M1, M2, M3, M4, M5, M6, M7, and the feedback.js/profile-labels.js atomic writes of M12.
- **2b, extension:** SEC-H4, H5, H6, H8, H10, M8, M9, M10, M11, BUG-H2, BUG-H3, lint INV-3 of M12, plus: an agent that keeps pressing within reach of the Stop pill keeps it dead (find a bounded answer), `.btn-danger` contrast 3.47 in the active-run state, and the same-millisecond tie in the B-trace hop-order test.
- The 2b reviewer also reviews the last phase 1 edits that had no second pair of eyes: labelLike in keys.ts, NEAR_PX, the cancel handling in requireApproval/approvals.ts/dialogs.ts.
