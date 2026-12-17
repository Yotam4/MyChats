# Part 2b · Follow-ups and click tracking: design

Status: approved in dialogue 2026-12-17. Builds on Part 2a (`2026-12-17-steps-buttons-follow-gate-design.md`).
Later parts: 2c is stats and templates, 3 is the editor redesign.

## 1. Goals

ManyChat's comment-to-DM flow can send one follow-up DM to people who did not click the link. MyChats gets
that and one more:

- **Link nudge:** one message to a person who got the link and has not clicked it, with the same link buttons.
- **Gate reminder:** one message to a person stuck at the follow gate (got "follow us", never followed), with
  the same "I followed" button. If they already follow when it comes due, they get the link instead.
- **Click tracking:** link buttons go through our own redirect, so we know who clicked. 2c reuses the counts.

Owner decisions (dialogue 2026-12-17):

| Question | Answer |
|---|---|
| Who gets a follow-up | Both groups: link not clicked, and stuck at the gate |
| When | Per follow-up, a delay from a menu: 30 min · 1 h · 3 h · 12 h · 23 h (default 1 h) |
| What it says | The owner's text, prefilled with a Hebrew default, plus the same buttons |
| How many | One of each at most, per person per run of the steps |
| How it is built | Follow-ups are ordinary rows in the send queue, due at a later time |

Out of scope: a nudge to people who never tapped the opening button (Meta forbids it, § 2), more than one
nudge per kind, per-automation click stats (2c), free-typed delays.

## 2. Grounding: what Meta and the code allow (verified 2026-12-17)

- **Meta window.** A private reply allows one message; "Follow-up messages can only be sent if the recipient
  responds, and must be sent within 24 hours of the response" (`2026-12-17-meta-api-research.md` § 1). A
  postback tap opens the standard 24-hour window (same doc § 2). A comment does not, and a tap on a `web_url`
  button sends no webhook, so it does not either. So every follow-up depends on a tap (or a typed DM) in the
  last 24 hours. Our opening button is a postback, which is the workaround ManyChat users are told to use
  ([community](https://community.manychat.com/general-q-a-43/how-to-follow-up-with-those-who-didn-t-click-comment-reply-message-4674)).
- **ManyChat parity.** Its follow-up DM targets people who did not click
  ([help](https://help.manychat.com/hc/en-us/articles/16654065283100)); the example delay given is 30 min.
- **Queue.** `events.next_attempt` exists (reliability, `20261217120000`) and `claim()` already skips rows whose
  `next_attempt` is in the future (`store.ts` claim query). The minute cron wakes the worker only when a queued
  row is due. So a delayed row needs no new scheduler.
- **Lanes.** `events.lane`: 0 live, 1 catch-up; `claim()` orders by `lane, action, occurred, id`. Rows with
  `kind <> 'comment'` take from `DM_BUDGET` (6000/h), never from the private-reply budget.
- **Acceptance.** `send20` sets `status='accepted'` in one place (`store.ts`, the receipt update). Follow-ups are
  queued in that same statement's transaction.
- **Routing.** The `mychats` function runs with `verify_jwt = false` (`supabase/config.toml`) and routes on
  `url.pathname` (`index.ts`), so it can serve `GET /l/<code>`.
- **Flow state.** `mychats.flows(thread, rule_id, stage, taps, started)`; `linkSent()` and the gate job exist
  (2a). A new comment restarts a flow by moving `started`.

## 3. Automation settings (`rules.steps`)

```
gate:  {text, button, again, remind: {text, after} | null}
final: {links: [{label, url}],  nudge: {text, after} | null}
```

- `after` is minutes, one of `30, 60, 180, 720, 1380`. `parseRule` rejects any other value.
- `remind` needs `gate` (so Instagram only). `nudge` needs `open` and at least one link: without the opening
  tap no window opens, so a nudge could never be sent (no nudge on TikTok, where there is no opening).
  `parseRule` rejects either one without its parents, and the editor disables the switch with the reason.
- Text rules are the same as the message it follows: up to 640 characters (button template), `plainText` up to
  1000 bytes.
- Missing keys read as `null`, so every 2a automation keeps working unchanged.
- Defaults, prefilled when the switch is turned on:
  - Reminder: «רק מזכירים 🙂 עקבו אחרינו ולחצו על הכפתור, ונשלח לכם את הקישור»
  - Nudge: «הקישור עדיין מחכה לך 👇»

## 4. Data

Migration `20261217150000_follow_ups.sql`:

- `events_kind_check` adds `followup`. `events.step` adds `remind` and `nudge`.
- A follow-up row: `kind='followup'`, `step` = `remind` | `nudge`, `rule_id`, `lane=2`,
  `next_attempt` = due time, `occurred` = due time (so the earliest due goes first),
  `external = '<step>:<rule_id>:<flow started, epoch ms>'`. The existing `unique(thread, kind, external)` then
  makes "one of each per run of the steps" a database guarantee. A second insert (another "Not yet")
  only moves a still-queued row's due time: the reminder's wait starts again from the person's last tap.
- New table `mychats.links`:

| column | type | meaning |
|---|---|---|
| `code` | text primary key | 8 random base62 characters |
| `event` | uuid → `events` on delete cascade | the sent message the button is in |
| `idx` | smallint | which button, 0–2 |
| `url` | text | the owner's link |
| `first_click` | timestamptz null | the first counted click |
| `clicks` | int default 0 | counted clicks |

  `unique (event, idx)`, which also serves lookups by event. RLS on, all privileges revoked from `public, anon, authenticated` (as every
  other table).

## 5. Link codes

- When a `final` message is built for sending (`send20`, before deliver), each link button gets a code: one
  insert per button, `on conflict do nothing` keyed on `(event, idx)` (unique), so a retry reuses the codes.
- The button's `url` becomes `<endpoint>/l/<code>`, where `<endpoint>` is the function's public URL
  (`runtime.endpoint`'s origin plus `/functions/v1/mychats`). The snapshot in `events.message` keeps the
  owner's real URL for the inbox; the sent payload carries the tracked one.
- A gate job that ends in the link (`final`) gets codes the same way.
- A nudge gets its own codes (changed in 2b-2: no special case in the send path, and 2c can tell the two
  apart). "Clicked" is any click on this person's link message or nudge in the current run of the steps.
- If the code insert fails, the message goes out with direct links (untracked) and no nudge is queued for it.
  Sending the link matters more than counting it.

## 6. Queueing a follow-up

In the transaction that marks a send `accepted`:

- `step` in (`follow`, `again`) and the rule has `gate.remind` → insert the reminder, due at
  `now() + remind.after`.
- `step = 'final'` and the rule has `final.nudge` and the message has tracked links → insert the nudge, due at
  `now() + nudge.after`.

Not queued when the send ends `failed` or `unknown`. Settings are read at queue time for the delay; text and
the on/off switch are read again when it comes due (§ 7), so turning a follow-up off stops the ones waiting.

## 7. When a follow-up comes due

`claim()` takes it like any row once `next_attempt <= now()`. Before building the message, checks run in this
order; the first that matches marks the row `skipped` with `outcome='resolved'` and
`review_note='Follow-up: <reason>'`. It shows in Activity, never in the review queue.

**Both kinds, first:**

1. **Window.** `threads.last_dm` (set by every tap and DM; `claim()` already checks it for every non-comment
   send). Older than 23 h 55 m → "24-hour window closed". The 5-minute margin covers send time. A reason
   `claim()` found first (contact paused, channel to reconnect) is kept.
2. The automation is off or deleted, or the follow-up was turned off → "Follow-up turned off".
3. `flows.started` is later than the row's `created` → "Steps started over".

**Reminder, then:**

4. A link was already sent in this run (`linkSent`) → "Already got the link".
5. A tap's check is queued or sending (step `gate`, or `follow`/`again` once it chose its message) → the
   reminder waits for its answer (back in the queue for 15 s, not skipped). A "Not yet" then restarts its
   wait; the link ends it. The other way round, a tap that arrives while a reminder of this run is being
   sent is answered "Already checking" (the reminder checks the follow itself), and a check skips with
   "Link already sent" if a reminder sent the link meanwhile.
6. Live follow check (`follows()`): following → send the link (`final`, with codes) instead of the reminder,
   and set the flow to `done`. That send can queue a nudge (§ 6). If the check fails for any reason, send the
   reminder.
7. Otherwise send the reminder text with the gate button (`mc:followed:<ruleId>`), as a button template.

**Nudge, then:**

4. Any code of the link message has `first_click` set → "Clicked the link".
5. Otherwise send the nudge text with the same link buttons and codes.

**Sending:**

- Lane 2 comes after live (0) and before catch-up (1): follow-ups have a deadline, catch-up does not.
  Index `events_due_order` matches that order. It takes from `DM_BUDGET`.
- A reminder that became the link and then failed or ended unknown shows in Recovery (the person may
  not have the link); every other follow-up stays out of review.
- When `later()` would push it (throttle, transient error) past the window, it is skipped as
  "24-hour window closed" instead.
- Meta refusing it (window closed or any other code) → `failed` with Meta's reason, no retry, no later
  follow-up.
- Instagram refusing buttons falls back to text exactly as in 2a (`asText`).

## 8. Click redirect: `GET /l/<code>`

- One statement: `update mychats.links set clicks = clicks + 1, first_click = coalesce(first_click, now())
  where code = $1 returning url`. For a bot user agent (`facebookexternalhit`, `Facebot`, `meta-externalagent`,
  matched case-insensitively) the statement is a plain `select url` and nothing is counted.
- Found → `302` to `url`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`.
- Not found, or a code that is not 8 base62 characters → `404` with a small page: "This link isn't available."
  Never a redirect.
- Not an open redirect: the destination comes only from the table, never from the request.
- We store no IP and no user agent.
- Links sent before 2b stay direct and untracked; their messages get no nudge.
- If the function is down, tracked links fail until it is back. The webhook already depends on it.

## 9. App

Inside the existing steps editor, from an approved mock (Mobbin check first, then the mock, per the loop):

- Under the follow-gate card: switch "Remind them if they don't follow". On: text (prefilled), delay menu
  (default 1 h), hint "Only sent within 24 h of their last tap. Skipped if they follow first."
- Under the link message: switch "Nudge them if they don't open the link", shown once a link exists. Same text
  and menu; hint "Sent with the same link buttons. Skipped if they've clicked."
- The preview adds a "⏱ 1 h later" divider and the follow-up bubble.
- `problem()` adds: an empty follow-up text, and the shared length rules.
- Activity and Inbox: step labels "Reminder" and "Nudge"; a skipped follow-up shows its reason; a link message
  shows "Clicked" once clicked.

## 10. Scale

- **Volume.** One viral post: ~5,000 comments an hour. At most every tapper gets one reminder and one nudge, so
  at most ~10,000 follow-up rows a day, and ~15,000 `links` rows (up to 3 per link message).
- **Queue reads.** `claim()` scans `events_due (lane, action, occurred, id) where status='queued'`; lane 2 rows not
  yet due are filtered by `next_attempt`. With lanes 0 and 1 empty the scan walks lane 2 in due order, so the
  first row is the earliest due. Deferred: a partial index on `(next_attempt)` for lane 2 once more than 50,000
  follow-ups wait at once.
- **Window check.** `thread_activity (thread, created desc)` serves the last-inbound lookup per thread; one row.
- **Redirect.** A primary-key update per click, no join. A viral post at 1,000 clicks a minute is well inside
  one function and one Postgres.
- **Budgets.** Follow-ups share `DM_BUDGET` (6000/h) and never touch the 740/h private-reply budget.
- **Retention.** `links` rows live with their event (cascade). No cleanup job now; revisit at 1 M rows.

## 11. Testing (realistic data, results table for the owner)

- PGlite scenario, 300 commenters on one post with the gate and both follow-ups on, mixed: follow at once;
  follow late (reminder becomes the link); never follow; click; never click; window expires; comment again
  mid-wait; automation turned off mid-wait; nudge turned off mid-wait. Asserts per person what was sent, and
  that nobody gets two of the same follow-up.
- Each scenario that calls `start()` in its own file (as today).
- Redirect: a click counts once in `first_click` and adds to `clicks`; a bot is not counted; an unknown or
  malformed code is a 404; nothing in the request changes the destination.
- Queueing: not queued on `failed`/`unknown`; queued once on a retried accept; due time is the accept time
  plus `after`.
- `parseRule`: rejects an `after` off the menu, a remind without a gate, a nudge without links or without an
  opening.
- e2e: editor switches, defaults, delay menu, preview divider.
- Mutation-test each guard (undo it, see a test fail).
- Gates: `npm test`, `npm run check:edge`, `npx tsc --noEmit`, e2e.

## 12. Delivery (stacked PRs)

1. **2b-1 Link codes and redirect.** Migration (links table, kinds, steps), codes in `send20`, `GET /l/<code>`.
   Useful alone: clicks start being recorded.
2. **2b-2 Follow-ups.** `rules.steps` keys and `parseRule`, queueing on accept, the due checks, lane 2.
3. **2b-3 Editor and Activity.** From the approved mock.

Each PR: Opus review rounds until one finds 0 Critical/High and fewer than 3 Medium. No merge without the
owner's approval.

## 13. Live checks once Supabase is connected

- A tracked link button in a button template opens our redirect and lands on the real page in the IG in-app
  browser.
- Whether Meta's crawler fetches `web_url` buttons at all (if it does, the bot filter matters).
- A message sent at 23 h after a tap is accepted; one at 24 h 5 m is refused with the window code.
