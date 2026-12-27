# Next phase: everything the launch film promises, then one release

Decided by the owner on 26 December 2026. The launch film is made first. It is **not posted** until every line in it is
true in the product. The product changes and the film go out together.

**Where it stands (27 December 2026):** the film is finished and approved, everything it promises is built, and all checks pass.
Only the release itself is left: see [Still to do](#still-to-do).

## Order

1. Finish the film.
2. Build the items below and fix the open release blockers.
3. One reviewer checks every promise in the film against the product.
4. Release everything together: Chrome Web Store, npm, website, README, film.
   The film is in the README (a picture that opens it) and on the home page of the website. The owner has watched the voice
   version and approved it.

## 1. Session mode: default or bypass (built, D-0.10-3)

- The person can ask their agent to start a session in **default mode** or **bypass mode**.
- The mode is chosen when the session starts and stays fixed until it ends. An agent can never change it halfway.
- The yes always comes from the person, in BrowserZap's own window, because a web page could talk an agent into asking. The
  person's own switch in Settings and the side panel stays (D-0.10-1).
- Block still wins, and payments still ask, in both modes.
- Use the same two names everywhere: Settings, side panel, README, website, film.

## 2. Light and dark, with the website's look (built, D-0.10-4)

- Use the design tokens of browserzap.com (`web/app/globals.css`): colours, borders, corner radius, fonts and shadows.
  One set of tokens for the page, the side panel and Settings: `src/theme/tokens.ts`.
- **On the page** (the approval card, the "Your turn" prompt, the Stop pill, notes): two versions, light and dark. The card
  picks the one that fits the page behind it: a dark site gets the dark card.
- **Side panel and Settings**: follow the browser's theme by default, with a switch for Light, Dark and Automatic.
- Icons and the logo change with the theme.
- The approval card stays small and appears only when the person has to decide something.
- The side panel shows the current mode (default or bypass).

## After this release: trusted sites

Owner's idea: a list of sites, such as `localhost` or a staging address, where bypass mode is on by itself, so a test with a local
login never stops. Only the person can add a site. Payments still ask there. Not built; see D-0.10-5.

## After this release: a question behind another tab

An agent works in a tab in the background, and **Approve once** does not bring that tab to the front ("Your turn" does). Someone who is
looking at another tab sees only the badge on the toolbar icon; the owner missed one that way on 27 December. Decided for 0.9.3: leave it. To
think about: bring the tab forward only while the person is not in Chrome, so nothing they type lands on the wrong page.

## After this release: a new design for the side panel

Owner, 26 December 2026: the side panel looks generic. 0.9.3 gave it the website's colours, not a design. What is wrong with it:

- **Everything is a box.** Each step is an outlined pill of its own, so ten small steps look like ten buttons, and none of them can
  be pressed. The agent card, the message box and the buttons wear the same white box, so nothing stands out.
- **The one thing that matters is not visible.** What the agent does now looks the same as what it did five minutes ago, and a
  question for the person is one more row in the list.
- **It repeats itself.** The agent's name, icon and time stand above every group. "Agent working", the profile and "connected" take
  two lines at the top, and the agent card says "working" again at the bottom.
- **Store picture 1 shows it.** When the new design is in, take that picture again (`scripts/store-screenshots.mjs`) and replace it in the
  store. The owner approved the other four as they are.
- **It speaks like a log.** "Control: collaborative", "Waited for the page". A red dot marks a failed step without a reason, and by
  colour alone.
- **The space is used badly.** With one step there is an empty page and no word about what to do. The bottom takes a quarter of the
  height: agent card, message box, two buttons and a help text. "Clear conversation" floats in the middle of the list.

Direction: one quiet list of steps without boxes, the current step large at the top, a card only for a question to the person, one
line for the status, and plain words. The demo on the home page is the level to reach. First pictures of two or three designs, light
and dark, for the owner to choose from; code after that.

## 3. Smaller things found on the way

- Fixed: the agent did not wait for **Approve once**, **Always allow** or **Done** (D-0.10-6). Bypass mode signs in (D-0.10-5).

- Fixed: the switch in Settings read as if questions still appear. It says "Turn on bypass mode" now.
- A Google Sheets tip with a "Got it" button is taken for a cookie banner, so closing it asks for approval. Harmless; after this
  release.
- Excel Online has never been tested with a working account. Until it is, public text says "spreadsheets".

## Promises in the film

| The film says | True today | What is missing |
|---|---|---|
| It automates your browser, you just ask | Yes | |
| Adds the right shoe to your cart, fills in forms | Yes | |
| Repeats a job up to fifty times | Yes, up to 50 rows a run | |
| Your own Chrome, already logged in | Yes | |
| Reads your website and fills in every detail | Yes: a full run on 27 December, with real file uploads | |
| It stops and asks before Submit | Yes | |
| Default mode asks before it submits, deletes, or pays | Yes | |
| Bypass mode doesn't stop to ask, except for payments | In 0.9.3, not released | The release |
| You can ask your agent for the mode you need | In 0.9.3, not released | The release |
| Works with Claude, Codex, Gemini, Cursor, and more | Yes: Claude Code and Codex by test, Gemini CLI and Cursor by the owner | |
| Free and open source | Yes, AGPL-3.0 | |

## Still to do

- [x] The full browser suite on the finished code, then once more with production timers.
- [x] The headed walkthrough (`npm run demo`) and one real run in the owner's Chrome.
- [x] The approval card in the film redrawn to look like the product's card, and the film rendered again.
- [x] New store screenshots in the new look (approved by the owner; picture 1 again after the side panel redesign).
- [x] One reviewer checks every promise in the table above (ready after fixes; fixes in).
- [x] The release checklists (security and SEO): [0.9.3 checklist](releases/0.9.3-release-checklist.md).
- [ ] The release: Chrome Web Store, then npm, then the website, then the film is posted.
