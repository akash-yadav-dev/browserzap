# Review later — found in the owner's real Chrome (2026-10-29)

Parked by the owner to keep moving; to be reviewed and fixed together. Everything else passed in the owner's Chrome:
14/14 automated checks (connection, page reading, fill, select, ambiguity refusal, console, network, helper tabs,
screenshot, feedback tools) and the Comment mode walkthrough. Same list as docs/STATUS.md §2b.

| # | Area | What we saw | Ideas |
|---|---|---|---|
| K-1 | **Upload approval is easy to miss** | `file_upload` asked for approval correctly, but the only place to approve is the side panel (plus a ring on the field and a Windows notification). With the panel closed it looked like the agent was working without progress: the session log shows `USER_CONFIRMATION_REQUIRED` re-asked every ~20 s for 2 minutes. | An approve/deny card on the page itself (real clicks only, out of the agent's reach like Done), or draw attention to the side panel. |
| K-2 | **A file the person picks themselves is not noticed** | The owner chose files in the page's own picker (both inputs on the test page); the agent kept waiting for approval and never moved on. | While `file_upload` waits, check the input: if the person attached a file, report it and stop asking. |
| K-3 | **Downloads: re-test** | A native dialog was reported during the download step. The owner's Chrome has "Ask where to save" off, so it was most likely the file picker from the upload page. An extension cannot route downloads (`setDownloadBehavior` is a browser-level command). | The file picker is now intercepted during agent clicks (D-46); doctor and `browser_downloads` detect "Ask where to save". Re-test downloads in the owner's Chrome. |
| K-4 | ~~Comment mode in real Chrome~~ **Passed** | 4 notes (button, header link, header title, paragraph): `feedback_get` returned all four with the elements, the React component `<SiteHeader>` and `src/components/SiteHeader.tsx:14`, and 4 screenshots; the page's own click handler never ran; delivered once. | — |
| K-5 | **Comment screenshots are cropped tightly** | Each is the element plus 16 px (a button alone): little context for layout or colour fixes. | Wider padding, or a small context shot of the surrounding area next to the element crop. |
| K-6 | **Side panel feels dense** | Connection, Comments, Workflows, sessions and Activity all show at once with little separation. It works, but it is not clean, simple or premium. | Redesign: one primary area at a time (tabs or collapsible sections), quieter secondary information, clearer hierarchy and spacing. Keep the plain classes the code and tests use (`.status-dot`, `.approval-btn`, `.wf-start`, `#cm-*`). |
| K-7 | **Agent tabs are left open after every run** (owner: major, 0.6.1 P0) | Each `check:chrome` run (2026-10-30, three runs) opened a new tab in the BrowserZap group; when the agent ended, the tab stayed open (ungrouped) because it was the active tab in the focused window (`personIsLooking`, D-38). Repeated runs pile up duplicate tabs | Close a session's tabs at the end unless the person typed or clicked in one, or a hand-off is open; if one is kept, say so on the page (see K-10) |
| K-8 | **Approval needs the side panel, which never opens by itself** (confirms K-1) | In three real-Chrome runs the owner clicked the ringed page button instead of **Approve once**; the side panel was closed and Chrome only opens it on a user gesture. The ring on the button reads as "click this" | On-page Approve/Deny card beside the ringed element (trusted clicks only, `tabIndex = -1`, out of the agent's reach like Done); badge the toolbar icon while an approval waits |
| K-9 | **The "Your turn" card does not say what comes after typing** | The owner typed the password, then submitted the form themselves; the page navigated and the hand-off stayed open with no explanation; once Done did not register | Card text: type here, then press Done, do not submit; tell the person on the card when the page moved during a hand-off; re-test Done after a navigation |
| K-10 | **Silent end of session** | After the run the result page had no instruction; the agent had gone and nothing said so | When a session ends on a tab the person is looking at, a short "Agent finished: this tab is yours" note; `check:chrome` shows each instruction in the page, not only the terminal |

## Evidence

- Session log `%LOCALAPPDATA%\BrowserZap\logs\2026-10-29.jsonl`: the real-Chrome runs at 12:37 and 12:48 UTC (session
  "BrowserZap real-Chrome check") and the Comment mode check ("Comment mode check").
- Comment batch `fb-20261029182622-053aa6` in `%LOCALAPPDATA%\BrowserZap\feedback\` (kept 7 days).
