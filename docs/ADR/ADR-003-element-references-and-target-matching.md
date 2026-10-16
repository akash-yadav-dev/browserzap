# ADR-003 — Element references and semantic target matching

**Status:** Accepted
**Date:** 2026-10-16
**Evidence:** upstream action layer (`src/actions/browser-actions.ts` @ `4e6c262`) uses raw CDP with
caller-supplied selectors; plan §6 and Phase 3 acceptance criteria

---

## Context

Upstream gives the agent CSS-selector-ish targeting and a `browser_get_dom` dump. That is the wrong
primitive for an agent, for three reasons observed in the upstream code and the product plan:

1. **CSS selectors are brittle against real sites** — generated class names, hashed attributes and
   virtualised lists break them constantly. A stale selector does not throw; it silently matches the
   *wrong* element, and the click lands somewhere unintended.
2. **Ambiguity is invisible.** If a selector matches two elements, upstream's path takes a match and
   proceeds. For an agent acting on someone's logged-in account, "probably the right button" is not
   an acceptable outcome, and the plan's Gate B requires *zero* ambiguous misclicks.
3. **A click is not a result.** The plan requires verification: `ok: true` must mean a postcondition
   was observed, never merely that a dispatch call returned.

## Decision

### 1. Semantic snapshots, not DOM dumps

`page_inspect` returns a **bounded semantic snapshot**: for each interactive element, a stable
`ref`, role, accessible name, resolved label, input type, visible/enabled state, href (if a link),
and bounded visible text. Caps on node count and byte size, both enforced server-side. Sensitive
values are redacted at harvest time — a password field's value never enters the snapshot.

### 2. Snapshot-scoped references that expire

Every snapshot gets an id, a monotonic version, and a page-identity fingerprint. A `ref` is valid
only against the snapshot that produced it. Any of the following invalidates it and yields
`STALE_SNAPSHOT` rather than a best-effort guess:

- a navigation or route change (including hash-only SPA routes where the fingerprint changes)
- a DOM mutation affecting the referenced element's identity or its enclosing scope
- a new snapshot being taken
- the configured TTL elapsing

A stale reference is **never** re-resolved by position or by "closest match". The caller must
re-inspect.

### 3. Deterministic resolution ladder (first tier with exactly one match wins)

| Tier | Strategy |
|---|---|
| 0 | Explicit `ref` from the current snapshot |
| 1 | Exact role + accessible name |
| 2 | Associated label (`for`/`id`, `aria-labelledby`, wrapper label) |
| 3 | Unique exact link href / known route |
| 4 | Scoped text inside a uniquely-named container |
| 5 | Fallback — return structured evidence, do not act |

**Uniqueness is enforced, not preferred.** A tier matching 2+ elements stops the ladder, returns
`TARGET_AMBIGUOUS` with the candidate list, and performs **no** action. It does not fall through to
a later tier, and it does not rank-and-pick. Ranking is only ever advisory input to a human or to the
planner; the planner may *propose*, and policy still authorises.

### 4. Postcondition verification

Each action declares an expected postcondition, checked after the action:

| Action | Default postcondition |
|---|---|
| `browser_navigate` | Final URL matches the allowed target after redirects (re-checked on **every** redirect hop, including cross-origin) |
| `element_click` | A relevant change occurred: URL change, target node removed/changed state, or an expected follow-up node appeared |
| `field_fill` | Field reports the expected value **locally** (the value is never returned or logged) |
| `select_option` | Selection state observed |
| `wait_for_state` | The stated condition, or `TIMEOUT` |

If the postcondition is not observed: `ok: false` with `state: "failed"`. Emitting `ok: true` on a
dispatched event alone is treated as a **P0 defect**.

### 5. Locks, retries and idempotency

- One action lock per tab; a second client receives `TAB_BUSY` rather than interleaving actions.
- Retries are bounded, and permitted **only** for safe/idempotent actions. `element_click` on a
  risk class ≥ external side effect (submit/pay/send/delete) is **never** auto-retried.
- On timeout of a submit-class action, the engine **re-checks the postcondition first** — it does not
  resubmit. Pointer: `fixtures/site/slow-submit.html` + `GET /__count` exists to prove this.

## Consequences

**Positive:** the common case needs no model call and no screenshot; ambiguity fails closed; every
success carries evidence. This is the core differentiator and the basis of Gate B.

**Negative:** more code than "run this selector". Snapshot versioning plus staleness rules will
occasionally force a re-inspect where a naive tool would have "worked" — accepted deliberately:
re-inspecting is cheap, a misclick on a real account is not.

**Known limits (must be documented, not papered over):** canvas-drawn controls, role-less custom
comboboxes, shadow roots we do not pierce, huge selects and virtualised lists. These return
`UNSUPPORTED_CONTROL` and offer human handoff instead of a guess. Fixture: `unsupported.html`.

## Revisit condition

Revisit if real-world measurement shows the ladder's strictness causing more false `TARGET_AMBIGUOUS`
than misclicks prevented — measured with the fixture suite and real usage, not by intuition. The
ladder order may then be tuned; the *uniqueness requirement* may not.
