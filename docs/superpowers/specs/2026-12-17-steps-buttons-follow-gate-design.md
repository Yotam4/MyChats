# Part 2a · Steps, buttons and the follow gate: design

Status: design approved by the owner in conversation, 2026-12-17. The interactive mock is approved too:
`docs/superpowers/mocks/2026-12-17-steps-follow-gate-v1.html`.
Later parts: 2b is follow-up, 2c is stats and templates, 3 is the editor redesign. The issue
"Catch up on everything" is parked as GitHub issue #4.

## 1. Goals

- An automation can send an **opening message with one button**. The link comes only after the person taps it.
- An optional **follow gate**: the person taps "I followed". We check, and either send the link or ask again.
  - The gate is strict. They must tap; every tap checks again.
  - When they still don't follow, they get the follow message again in a second wording.
  - Changed 2026-12-31: the **3rd tap** on "I followed" gets the link even if the follow doesn't show, and after each "not yet" the follow is checked again by itself for 6 hours. (Before: 5 taps, then silence.)
- The **final message** has text and up to 3 link buttons.
- Mimic ManyChat's Quick Automation, keep our own decisions, and improve where it is weak:
  - the gate re-checks after a short wait, which fixes ManyChat's loop where people who already followed get asked again;
  - a capped number of tries;
  - a typed reply works the same as a tap.

## 2. Grounding: what the code does today (verified 2026-12-17)

- **A rule has one `reply`** (`rules.reply`, text only). `engine.payload()` builds `{recipient, message:{text}}`.
  - Facebook adds `messaging_type: 'RESPONSE'`.
  - TikTok uses `message_type: TEXT`.
- **`parseEvents` reads only `messaging[].message`** (DMs) and `changes[field=comments]`. Postbacks are dropped.
- **Webhook fields** are subscribed in `providers.ts` as `messages,comments` for both the unified login (l.412) and the classic login (l.505). There is no `messaging_postbacks`.
- **`events.kind`** is one of `comment | dm | manual`. `unique(thread,kind,external)` deduplicates webhook retries.
  - `one_reply_per_media` (thread, media) applies where kind='comment' and action='private' and the reply is live.
- **`claim()` counts every private send toward the 740/700 hourly budget**, including DMs. Meta's 750/h limit is for **private replies to comments** only. Other DMs fall under the Send API's 100/s.
- **The worker runs** after every webhook (`waitUntil(drain())`) and every minute from cron, which only wakes it if something is due.
- **Drafts** store `fieldsOf(rule)`. Publish copies them onto the rule.
- **Catch-up confirm** puts `options.custom_reply ?? rule.reply` into each queued event.
- **Meta facts used here** (`2026-12-17-meta-api-research.md`):
  - the button template allows 1–3 buttons, titles up to 20 chars, text up to 640;
  - a tap arrives on `messaging_postbacks` with `postback{mid,title,payload}` and opens the 24 h window;
  - the follow status comes from `GET /{IGSID}?fields=is_user_follow_business` and needs the person's consent (a message, an icebreaker or a menu tap).
- **Unverified, and covered by fallbacks (§8):**
  - whether a private reply accepts a button template;
  - whether a postback tap counts as consent.

## 3. The automation shape (fixed, stored as a general steps list)

`rules.steps jsonb` (null means the old one-message automation):

```json
{ "open":  { "text": "…", "button": "Send me the link" } | null,
  "gate":  { "text": "…", "button": "I followed ✓", "again": "…" } | null,
  "final": { "links": [ { "label": "Guide", "url": "https://…" } ] } }
```

- **The final text stays in `rules.reply`.** So catch-up, Activity, older readers and the matcher are unchanged, and `reply` always equals the final message's text.
- **Validation (zod):**
  - texts are 1–640 characters (1–1000 bytes, as today);
  - button titles are 1–20 characters;
  - links: 0–3, each an `https://` URL up to 2000 chars with a label of 1–20 characters;
  - `gate` requires `open`;
  - `gate` is Instagram only;
  - on TikTok, `open` and `gate` must be null (no buttons).
- **Drafts:** `fieldsOf()` includes `steps`, so a draft and its publish carry them.
- **Existing automations** keep `steps = null` and behave exactly as today. The editor shows them with both switches off and no links.

## 4. Flow per person: `mychats.flows`

One row per (thread, rule). Columns:
- `stage`: `opened | gating | done | quiet`;
- `taps` smallint;
- `started` and `updated` (timestamptz).

- **A reply that opens the flow** resets the row: stage `opened`, taps 0. That is a comment (or DM) matched to an automation that has an opening message.
- **Taps change the stage.** The count lives here, not in the button, so an old button can't reset the cap.
- **The cap (until 2026-12-31, see § 1):** the 6th tap on "I followed" gets no reply. Its event is `skipped` with the reason "Stopped after 5 taps", and the stage becomes `quiet`.
- **After the link is sent** (stage `done`), more taps are `skipped` with "Link already sent".
- A row cascades when its thread or rule is deleted. Retention follows threads (31 days).

## 5. Messages and buttons

- **The payload of a postback** is `mc:<step>:<ruleId>`, where `step` is `open` or `followed`.
- **`engine.payload()` takes a message:** `{text, buttons?: ({title,payload}|{title,url})[]}`.
  - With buttons on Instagram or Facebook it sends `message.attachment = {type:'template', payload:{template_type:'button', text, buttons:[…]}}`, using `postback` or `web_url` buttons.
  - On TikTok it sends text, with each link added as "label: url" on its own line.
- **`events`** gains:
  - `step text` (`open | follow | again | final | gate`, null for old rows);
  - `message jsonb` (the buttons snapshot, taken when the send was queued).
- **New event kind `tap`:**
  - `external` is the postback `mid`;
  - `body` is the button title;
  - the reply is decided as in §6.

## 6. Engine

**Ingest:**
- **A comment or DM that matches an automation with `steps.open`** queues the opening message (`step 'open'`) with its postback button, and resets the flow.
- **Without `open`** it queues the final message (`step 'final'`) with link buttons. A DM-triggered automation works the same way.
- The checks from today still apply first: opted out, human takeover, already replied, delay.

**A tap** (`messaging[].postback`, kind `tap`):
1. The tap updates `last_dm`, because it opens the 24 h window.
   - `STOP` and the takeover rules apply as they do for DMs.
   - A tap is never matched as a keyword.
2. Look up the rule from the payload. **Taps follow the live version.** If the rule is gone, turned off or has no such step, the tap is skipped as "Automation turned off" or "Button no longer in this automation".
3. **The `open` tap:**
   - gate off: queue `final`, stage `done`;
   - gate on: queue a `gate` job due now, stage `gating`.
4. **The `followed` tap:**
   - count it; over 5, skip it;
   - otherwise queue a `gate` job **5 s later** (`next_attempt`), which gives Instagram time to register the follow.
   - Only one gate job per flow may be waiting: the partial unique index `one_gate_per_flow`. Extra taps while one waits are skipped as "Already checking" and do **not** count.
5. **A typed reply works like a tap.** A DM whose words equal the button title (normalized, as the matcher does) from a person whose flow waits on that button counts as the tap. This also covers the text fallback in §8.

**The gate job (in `send20`):**
- Call `is_user_follow_business`.
  - true: send `final`, stage `done`;
  - false: send `follow` (first time) or `again` (later), with the "I followed" button.
- **If the check fails because of permission or consent** (Graph codes 3, 10, 200, 230 or a consent message), send the follow message and set `channels.follow_issue`. The editor shows the warning. A later successful check clears it. **We never send the link on a guess.**
- Throttle and transient errors back off like any send.

**Budget fix:** `claim()` counts only **private replies to comments** (kind='comment', action='private') toward the 740/700 per hour. Taps, gate jobs and other DMs use a separate cap of 6,000 per hour. That stays far under Meta's 100/s, while a viral post's taps are no longer starved by its own private replies.

## 7. Webhook subscription and Reconnect

- **Subscriptions** become `messages,comments,messaging_postbacks` for Instagram, and `messages,messaging_postbacks` for the Facebook Page. Saved in `channels.fields`.
- **Existing connections** have `fields = null`. If any live automation uses buttons, Channels and the editor show "Reconnect Instagram once so we can hear taps".

## 8. When things go wrong

- **Buttons rejected in a private reply** (Rejected on a template send):
  - nothing was sent, so we send the text instead: opening text + a blank line + `Reply "<button title>" to get it`;
  - we set `channels.buttons_rejected = now()`, and later private replies go out as text straight away;
  - the editor shows "Instagram didn't accept buttons in this reply…";
  - the typed-reply rule (§6.5) makes the flow work anyway.
- **Follow check blocked:** see §6 (gate job).
- **Missing postbacks subscription:** the Reconnect prompt from §7.
- **A broken link:** zod refuses anything other than `https://`. The preview shows the label.

## 9. App (from the approved mock)

**Editor:** the "Send a private reply" section becomes **They will get**:
- **An opening message:** switch, message, button label. It is forced on while the gate is on, with the note that explains why.
- **Ask them to follow first:** switch, follow message, button label, the "If they tap but don't follow yet" text, and the 5-tap note.
- **And then they get:** message plus up to 3 link buttons (label and URL), with "+ Add a link button".
- **Counters** show 640 and 20. On TikTok the steps section collapses to one message with a note.

**Preview:** an interactive chat. Tap the buttons to walk through it. The "This person: doesn't follow / follows" switch appears when the gate is on, plus "Start over".

**Warnings:** one line each, with an icon (no tinted boxes):
- needs Reconnect;
- buttons rejected;
- follow check blocked.

**Activity and Inbox:**
- sent rows show their step ("Opening message", "Follow message", "Follow message again", "Link sent");
- taps show as "Tapped “…”";
- the Inbox thread history shows the same, so it gives the person's path.

## 10. Catch-up

- With an automation that has `open`, catch-up sends the opening message with its button (`step 'open'`, `message` set) and resets each person's flow when confirmed.
- With a custom reply, catch-up stays text only.
- Taps that come back are live (lane 0).

## 11. Scale

- **Viral post of 2,500 commenters, 1,900 matched, gate on:**
  - 1,900 private replies at 700/h;
  - roughly 60% tap the opening and 40% tap "I followed" 1–2 times, which makes about 3,000 tap events, 3,000 profile reads and 3,000 DMs over a few hours.
  - DMs have their own 6,000/h cap (§6), so taps get answers within seconds.
  - Profile reads count against the non-messaging budget of 4,800 × impressions per 24 h, which is ample.
- **Reads and writes per tap:**
  - one `flows` upsert by its primary key `(thread, rule_id)`;
  - one rule read by its primary key;
  - one event insert;
  - one gate event.
  - New indexes:
    - `flows(rule_id)`, for the cascade when a rule is deleted;
    - `one_gate_per_flow` on events(thread, rule_id) where step='gate' and status in ('queued','sending');
    - `events_due` is unchanged.
- **The budget query** in `claim()` already scans `events_sent_recent(claimed)`. It splits the count by `kind='comment' and action='private'` with no new index.
- **Storage:** `steps` is under 4 KB per rule, and `message` under 2 KB per event. Retention is unchanged (events 30 days).

## 12. Testing (realistic data, results table for the owner)

- **Unit tests:**
  - steps schema;
  - `payload()` for template, links and TikTok;
  - `parseEvents` for postbacks (including a Meta example payload);
  - the typed-reply match.
- **PGlite scenario (own file):** 300 commenters on one Reel with a gated automation, against a stubbed Graph.
  - 180 already follow;
  - 70 follow after 1–2 taps;
  - 30 never follow and tap 6+ times;
  - 10 opted out;
  - 10 comment twice.

  Assert:
  - one opening per person;
  - one link per follower;
  - no link to non-followers;
  - the cap at 5;
  - "Already checking" for double taps;
  - the reset on a new comment;
  - the budget split;
  - the fallbacks (buttons rejected, follow check blocked).
- **Browser:** set up a gated automation, walk the preview, publish, and see the step labels in Activity.
- **Live checks once Supabase is connected:**
  - buttons in a private reply;
  - a postback granting consent;
  - the follow check with a Unified Login token.

## 13. Delivery (stacked PRs)

1. **Steps and buttons (backend):** migration, steps schema, payload, postback parsing, taps, flows, the budget split, the subscription fields, catch-up opening.
2. **Follow gate (backend):** gate jobs, the follow check, the cap, typed replies, both fallbacks.
3. **Editor (app):** the mock built in the real editor, the preview, warnings, step labels, browser test.

Each PR runs `npm test`, `npm run check:edge`, `tsc` and e2e, then review rounds until a round finds 0 High and fewer than 3 Medium. The owner approves before each merge. The backend deploy stays manual: migrations first, then the function.
