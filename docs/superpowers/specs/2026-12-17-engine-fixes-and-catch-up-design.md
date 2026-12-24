# Part 1 · Engine fixes and catch-up replies — design

**Status:** approved in conversation with the owner on 2026-12-17; awaiting review of this written spec.
**Scope:** part 1 of three. Part 2 (steps model, DM buttons, follow gate, follow-up, stats, templates) and
part 3 (Quick Automation editor redesign) get their own specs. The MCP is parked.
**Principle (owner):** mimic ManyChat, improve on it where we can; the owner's decisions win over both.

## 1. Goals

1. Hebrew and emoji comments match the way a person expects.
2. An "any comment / any message" trigger exists.
3. Editing a live automation never stops it (draft → publish).
4. Replies survive Meta throttling, transient errors and late processing; the operator controls how late.
5. The operator sees an Instagram disconnect coming and stays signed in.
6. After an outage (the ManyChat failure on a viral post), the operator can answer every comment on a post
   that nobody has answered yet — including people already answered outside MyChats — and invite
   commenters older than Meta's 7-day limit to DM us with a public reply.

Non-goals: email alerts (parked), buttons/follow gate/follow-up (part 2), editor redesign (part 3), MCP,
multi-account per channel, broadcasts.

## 2. Grounding — what the code does today

| Area              | Today                                                                                                                                                                             | File                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Matching          | `normalize` turns every non-letter/digit into a space, so emoji vanish; whole-word compare only, so `המדריך`/`למדריך` miss `מדריך` (measured with realistic comments, 2026-12-17) | `supabase/functions/mychats/engine.ts:30-52`   |
| Trigger           | `keywords: words.min(1)`; modes `exact` \| `phrase`                                                                                                                               | `index.ts:45-57`, migration `rules.mode` check |
| Edit              | `save` writes `enabled:false` on every update                                                                                                                                     | `index.ts:299-317`                             |
| Queued after edit | `claim` skips unless `revision` still equals the queued one ("Rule paused or edited")                                                                                             | `store.ts:359-363`                             |
| Lateness          | ingest skips events older than 1 h ("Delayed event"); claim skips sends older than 1 h ("Reply expired")                                                                          | `store.ts:309`, `store.ts:355`                 |
| Errors            | any provider error → `failed` (known) or `unknown`; no retry, no throttle                                                                                                         | `store.ts:384-398`, `providers.ts:186-204`     |
| Expiry            | Unified Login tokens are capped at 60 days and never renewed; nothing warns the operator                                                                                          | `providers.ts:356-362`, `store.ts:262-268`     |
| Session           | browser keeps only the access token in `sessionStorage` → re-login about hourly                                                                                                   | `app/main.tsx:78`, `app/shared.tsx:520-543`    |
| Polling           | full `workspace` read (≤500 events + ≤200 threads) every 20 s                                                                                                                     | `app/main.tsx:324-326`, `index.ts:218-253`     |
| Recovery          | `discover` reads the first 100 comments of one post and imports them as `skipped / Imported for review`; it never sends                                                           | `providers.ts:525-538`, `store.ts:416-468`     |

Platform facts (Meta docs fetched 2026-12-17; quotes in `2026-12-17-meta-api-research.md`):
private reply = one message per comment within **7 days**; private replies limit **750/hour** per account;
throttling codes 4, 17, 32, 613; Meta's guidance is to stop calling until access returns
(`X-Business-Use-Case-Usage` → `estimated_time_to_regain_access`); public replies via
`POST /{comment-id}/replies` on top-level comments, no documented time limit;
conversation history via `GET /{ig-id}/conversations?platform=instagram&user_id=…` at about 2 calls/s.

> **Changed 2026-12-24.** On the unified (Facebook) login Instagram ignores `user_id` and returns the
> account's newest chats for every person, so everyone looked answered. The check now reads the
> account's chat list, newest first, back to the post's oldest comment, and matches people by id. It
> looks at people with a public reply too: a public reply is no proof of a DM.


## 3. Matching and triggers

### 3.1 Trigger modes (per automation)

- `any` — every comment (or DM) matches; exclusions still apply. New value of `rules.mode`; `keywords` may be empty only for `any`.
- `keywords` — renamed from `phrase` in the UI; stored value stays `phrase` (no data rewrite).
- `exact` — whole message equals one keyword after normalization. Prefix/ending rules do **not** apply.

### 3.2 Normalization

`normalize` keeps today's NFKD, lowercase, combining-mark and format-char stripping, and additionally:

- keeps every `\p{Extended_Pictographic}` character as its own token; strips skin-tone modifiers
  (U+1F3FB–1F3FF), variation selector U+FE0F and ZWJ, so `🔥🔥` → tokens `🔥 🔥` and `👍🏽` → `👍`;
- a keyword that normalizes to emoji only is valid (today `words` rejects it).

### 3.3 Keyword match (mode `phrase`)

A keyword of one or more words matches when its token sequence appears in the comment's tokens, where:

- **Hebrew prefixes:** the first keyword token, if it starts with a Hebrew letter, also matches a comment token equal to
  `P + token` where `P` is 1–3 letters from `ו ה ב ל מ ש כ`. (`מדריך` ↔ `ושהמדריך` yes; ↔ `תמדריך` no.)
- **Word endings (switch `endings`, default off):** the last keyword token, if ≥3 letters, also matches a comment token that
  starts with it (`מעיין` ↔ `מעיינות`, `link` ↔ `links`). Combines with prefixes (`למעיינות`).
- Exclusions use exactly the same rule; an exclusion hit blocks the match.
- DM commands (`stop`, `human`, …) still take precedence over rules, as today.

### 3.4 Choosing between automations

Sort stays deterministic: specific post first, then **keyword/exact before `any`**, then priority, then id.
So an `any` automation acts as the fallback, as in ManyChat.

### 3.5 Explanation (improvement)

New pure function `explain(rule, body)` → `{ matched, keyword?, token?, via: 'whole'|'prefix'|'ending'|'exact'|'any', excludedBy? }`.
The editor's test box renders it: "matched 'מדריך' in 'למדריך' (prefix ל)", "blocked by exclusion 'מחיר'".
`matches()` becomes `explain().matched` so UI and server share one implementation.

## 4. Draft → publish

- New nullable column `rules.draft jsonb` holding the editable fields (`name, trigger, channel, media, keywords,
exclusions, mode, endings, reply, priority`). The engine never reads it.
- **Save** on a rule that is live (`enabled`) writes only `draft` (revision-checked). Save on a rule that is off writes the
  live columns directly, as today, minus the forced `enabled:false`.
- **Publish** (`action: publish`, revision-checked, one transaction): validate the draft with the same schema and the same
  connection checks as `toggle`, copy it into the live columns, clear `draft`, bump `revision` and `updated`, keep `enabled`.
- **Discard draft** clears `draft`.
- **Go live** on a new or off rule = save + enable in one call; keeps today's scope confirmation.
- Turning off is immediate and cancels that rule's queued sends. Delete still requires off.
- `claim` drops the revision-equality check: a queued automatic send goes out if its rule still exists and is enabled
  (the reply text is already stored on the event). Owner decision: replies queued under the old version still go out.
- UI: badges **Live**, **Off**, **Unpublished changes**; editor buttons **Publish changes** / **Discard draft** / **Go live**.
  Escape or closing with unsaved edits asks before discarding (UX finding).

## 5. Reliability

### 5.1 Settings

New singleton table `mychats.settings` (same pattern as `runtime`): `reply_window interval not null default '24 hours'`,
check `between '1 hour' and '7 days'`. Shown on a small **Settings** section (in Channels) with presets
1 h / 24 h / 3 d / 7 d. Ingest ("Delayed event") and claim ("Reply expired") use it for live automated replies.
DM sends additionally keep the provider's own window (`windowOpen`).

### 5.2 Throttle and retry

- New columns: `events.attempts smallint default 0`, `events.next_attempt timestamptz`, `events.lane smallint default 0`
  (0 = live, 1 = catch-up); `channels.throttled_until timestamptz`.
- `claim` takes the next `queued` event with `next_attempt is null or next_attempt <= now()`, whose channel is not
  throttled, ordered by `lane, created, id`. Live always beats catch-up.
- Per-channel budget: Instagram sends counted over the last hour (accepted + sending + unknown) must stay under **700**
  (headroom below 750); when reached, catch-up waits and live still sends until 740.
- Provider responses are classified in `providers.ts`:
  - **throttled** (Graph codes 4, 17, 32, 613, HTTP 429): set `channels.throttled_until` from
    `estimated_time_to_regain_access` if present, else 1 → 5 → 15 min by consecutive hits; event back to `queued`
    with `next_attempt`.
  - **transient** (HTTP 5xx, timeout or network error **before a response arrived**, Graph `is_transient`): retry up to
    3 attempts at 1 / 5 / 15 min, then `failed`.
  - **revoked** (190): as today.
  - **everything else**: `failed` as today.
  - A request whose response was lost after it may have reached Meta stays `unknown` — never retried (no double DMs).
- Cron: `mychats-recover` runs every minute (was five) and only calls the function when something is due
  (queued with `next_attempt` due, a scanning batch, or expiring tokens). Sending stays capped per invocation.

### 5.3 Expiry banner

From 14 days before `channels.expires`, every page shows "Instagram disconnects in N days — Reconnect" (one tap to the
existing connect flow, which keeps rules and history because the account id is unchanged). Red when expired; skipped
replies say "Reconnect channel" as today. Email alerts: parked.

### 5.4 Session and refresh

- **Stay signed in until sign-out** (owner, 2026-12-17: "forever, like most apps"). `login` also returns the refresh
  token; the browser keeps the session in `localStorage`, shared by every tab, and calls a new `refresh` action when
  the access token expires (Supabase rotates refresh tokens; renewals are serialized with `navigator.locks` so two tabs
  never spend the same token). A refresh re-runs the operator check, so removing an operator ends their sign-in. Any
  4xx from `refresh` signs out; an outage keeps the session. Logout revokes it. This deliberately replaces the README's "tab-scoped sessions" decision (owner, 2026-12-17);
  README updated in the same PR.
- **Incremental refresh.** New column `events.changed timestamptz` maintained by trigger + index. `workspace` accepts
  `since`; the 20 s poll fetches only events/threads changed after it and merges them. Full reload on navigation stays.
- Busy-lock: a background poll never blocks a user click (the click waits for the poll, then runs).

### 5.5 Small fixes

Password minimum 12 for signup and reset; `login` returns the same status and message for "not an operator" and
"wrong password"; `delete`/`pause`/`erase` report "nothing changed — refresh" when no row was affected; the reply counter
shows characters (bytes stay enforced server-side); the failing e2e reset test reloads the page instead of a hash-only
navigation.

## 6. Catch-up replies (Recovery that sends) — Instagram only

### 6.1 Flow

1. Operator picks a post in Recovery and starts a **scan**. A batch row is created.
2. **Scan** reads all top-level comments page by page (`after` cursor, 100 per page), storing each as an event in the batch
   with status `held` (new status). Comments by the account itself are ignored. Progress is shown.
3. **Answered check** for every distinct commenter, newest first:
   - already answered in MyChats (any accepted/unknown/sending reply to that person on that post), or
   - Instagram history shows a message **from @ela.maayan to them after their comment time** (Conversations API), or
   - a public reply by @ela.maayan exists under their comment (`replies{from}` read during the scan).
     Any hit → `skipped / Already answered` (with the source: MyChats / Instagram DM / public reply).
4. Operator picks **an automation** (its keywords, exclusions and reply are used) or **any comment + custom reply**, an
   optional **"only comments after"** time (to skip the ManyChat-era period), and the **public reply** toggle + text.
5. **Preview** groups with counts and expandable lists: will get a DM · already answered · no match · opted out / human
   takeover · older than 7 days (→ public reply if toggled on, else skipped). Nothing is sent before **Confirm**.
6. **Confirm** queues DMs (lane 1, private reply to the comment id) and public replies (lane 1, action `public`).
   Progress: sent · waiting · failed; **Pause** / **Resume** / **Cancel** on the batch.

### 6.2 Public reply for comments older than 7 days

- Toggle per batch; one editable text plus 1–3 optional variants, rotated round-robin.
- One public reply per comment, top-level comments only; recorded as an event with `action = 'public'`.
- If the text names a keyword, preview checks that a **live DM automation** matches that keyword; if not, a warning with
  "Create one now".

### 6.3 Safety

- At most one automated DM per person per post across live and catch-up: the existing `one_reply_per_media` unique
  index gains `and action = 'private'`, so a public reply never blocks a later DM; one public reply per comment via a new
  partial unique index on `(thread, external) where action = 'public'`.
- A live webhook comment that is already `held` in an unconfirmed batch is taken out of the batch and processed live
  (today's `prev` check would otherwise skip it silently).
- Opt-outs and human takeovers are re-checked at send time, as today.
- If the Conversations API cannot see a thread (e.g. a DM still in the person's Requests folder), the preview says the
  answered check is "MyChats + public replies only" for those people. Verified in the live test (§9).

### 6.4 Data

- `mychats.batches(id uuid pk, media text, rule_id uuid null, custom_reply text null, since timestamptz null,
public_enabled bool, public_texts text[], status text check in ('scanning','checking','ready','sending','paused',
'cancelled','done','failed'), cursor text, scanned int, checked int, created_by uuid, created timestamptz, finished timestamptz)`.
- `events.batch uuid null references batches on delete set null`, `events.action text not null default 'private'
check in ('private','public')`, status check adds `held`.
- Scanning and checking run in resumable steps (one page or ~100 lookups per invocation), continued by the one-minute
  cron, so the Edge Function wall-clock limit never matters.

## 7. API changes (Edge Function actions)

New: `publish`, `discard`, `refresh`, `settings`, `batch-start`, `batch-preview`, `batch-confirm`, `batch-pause`,
`batch-resume`, `batch-cancel`. Changed: `save` (draft semantics), `toggle` (go-live), `workspace` (`since`, settings,
batches), `login` (refresh token), `discover` (replaced by `batch-start`; the endpoint stays as an alias until the UI
ships). Webhook subscription is unchanged in part 1 (`messages,comments`); part 2 adds `messaging_postbacks`.

## 8. Scale

| Item           | Expected volume                                          | Design                                                                                                                                                                              |
| -------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live comments  | normal tens/day; viral post ≤ 5,000/day                  | ingest stays one transaction per webhook; rules read once per webhook instead of once per event (N+1 removed)                                                                       |
| Sends          | ≤ 750/h per account (Meta)                               | budget query uses `events_in_flight`-style partial index on `(claimed)` for accepted/sending/unknown in last hour; new index `events_due (lane, created, id) where status='queued'` |
| Catch-up scan  | ≤ 10,000 comments per post, 100/page → ≤ 100 Graph calls | resumable via `batches.cursor`                                                                                                                                                      |
| Answered check | ≤ 5,000 people at ~2/s → ≤ 45 min                        | resumable via `batches.checked`; newest commenters first so the preview is useful early                                                                                             |
| Catch-up send  | 2,000 DMs ≈ 3 h at the budget                            | lane 1, never delays live                                                                                                                                                           |
| Workspace poll | every 20 s                                               | `since` read on new `events_changed (changed desc)` index; full read only on navigation                                                                                             |
| Retention      | 30-day event retention stays                             | batch rows deleted with their events after 30 days                                                                                                                                  |

Bounded reads: workspace lists stay capped (500/200) and are labelled as "latest"; batch previews read per-group counts
with `count(*)` and page their lists (50 per page), never the whole batch. Deferred: per-automation stats over >30 days
(part 2 decides retention).

## 9. Testing

- Existing suite (`npm run verify`) green; the reset e2e test fixed.
- **Matcher corpus:** 100+ realistic Hebrew/English comments (prefixes, endings, niqqud, emoji, mixed scripts, exclusions)
  in `tests/fixtures/comments.json`, with an expected verdict per rule; output table shown to the owner.
- **Viral simulation:** 2,500 synthetic comments through scan → check → preview → confirm → throttled drain against the
  ephemeral Postgres + fake transport: no person gets two DMs, live events overtake catch-up, pause/cancel stop sending,
  throttle errors pause and resume, `unknown` never retries.
- Draft/publish: live rule keeps matching while a draft exists; publish swaps atomically; concurrent edit rejected.
- Browser journeys for: any-comment rule, draft badge + publish, expiry banner, catch-up preview and confirm.
- **Live test on @ela.maayan after deploy (owner + agent):** (1) private reply with a button arrives — for part 2;
  (2) a button tap allows the follow-status read — for part 2; (3) a DM still in Requests appears in the Conversations
  API; (4) a public reply posts on an old comment.

## 10. Rollout

Four PRs, each usable alone, each with an additive migration applied deliberately to Supabase:

1. Matching + any trigger + explanation.
2. Draft → publish.
3. Reliability: settings, throttle/retry, one-minute cron, expiry banner, refresh session, incremental poll, small fixes.
4. Catch-up batches + public replies.
   No merge without the owner's approval.
