# Part 2a · Steps, buttons and the follow gate: implementation plan

> Executed inline by the main session, task by task. Steps use `- [ ]` checkboxes.

**Goal:** add the ManyChat-style opening message, follow gate and link buttons from
`docs/superpowers/specs/2026-12-17-steps-buttons-follow-gate-design.md`.

**Architecture:**
- `rules.steps` (jsonb) describes the shape.
- `events` carry a `step` and a buttons `message`.
- Taps arrive as `kind='tap'` events through the existing ingest → queue → `send20` path.
- Per-person progress lives in `mychats.flows`.
- The follow check runs inside `send20` as a `gate` job.

**Tech stack:**
- Supabase Edge Function (Deno, postgres.js with `prepare:false`, zod 4);
- the React 19 app;
- node:test + PGlite;
- Playwright e2e.

## Global constraints

- **Limits:**
  - message text 1–640 characters and at most 1000 bytes;
  - button titles 1–20 characters;
  - up to 3 link buttons, `https://` only, URLs up to 2000 characters.
- **Channels:** the gate is Instagram only. On TikTok, `open` and `gate` are null and links go into the text.
- **Compatibility:**
  - `rules.reply` always equals the final message's text;
  - `steps = null` behaves exactly as today.
- **Taps:**
  - taps follow the live rule;
  - a rule that is off or deleted means the tap is skipped.
- **Tap cap:**
  - 5 counted taps on "I followed" per (thread, rule);
  - "Already checking" taps don't count;
  - a newly queued opening resets the count.
- **Budgets:**
  - only private replies to comments count toward 740/700 per hour;
  - every other private send counts toward `DM_BUDGET = 6000`.
- **postgres.js parameters:** cast them in comparisons or `any()`, as `::text` / `::text[]` / `::jsonb`.
- **Tests:**
  - each PGlite scenario that calls `start()` lives in its own test file;
  - serialize `pending` before asserting.
- **Commits** end with the session trailer. Never merge without the owner's approval.

## Grounding (verified against the code, 2026-12-17)

**Verified:**
- `parseEvents` drops `postback`; `payload()` builds text only.
- `subscribe()` is called with `messages,comments` (providers.ts l.412 and l.505).
- `claim()`'s `used` counts every private send.
- `fieldsOf()` drives drafts.
- Catch-up `confirm` writes `custom_reply ?? rule.reply` (batches.ts l.323).
- Events have `unique(thread,kind,external)`, which makes taps idempotent on `mid`.

**Corrected in the spec:** the budget split; the typed-reply tap. The typed reply is needed for the approved text fallback.

**Still unverified (live checks):**
- buttons in a private reply;
- a postback granting consent;
- the profile read with a Unified Login system-user token.

## File structure

- `supabase/migrations/20261217140000_steps.sql` (PR 1): `rules.steps`; `events.step`, `events.message` and kind `tap`; `mychats.flows`; `channels.fields`, `buttons_rejected`, `follow_issue`; indexes.
- `supabase/functions/mychats/engine.ts`:
  - `Steps` and `Message` types;
  - `payload(channel, account, recipient, comment, message)`, which now takes a `Message`;
  - `parseEvents` emits `kind:'tap'` with `payload`;
  - `openingOf(rule)`, `finalOf(rule)`, `sameWords(a,b)`.
- `supabase/functions/mychats/store.ts`: ingest for taps and steps, `claim` budgets, `send20` (messages, the gate job in PR 2), `DM_BUDGET`.
- `supabase/functions/mychats/providers.ts`: `send()` takes a `Message`; subscribe fields; `follows(account, token, person)` (PR 2).
- `supabase/functions/mychats/index.ts`: the `steps` zod schema, `fieldsOf` + `steps`; the workspace returns `steps`, `step`, `message`, and the channel's `fields`/`buttons_rejected`/`follow_issue`.
- `supabase/functions/mychats/batches.ts`: confirm uses the opening message.
- `app/shared.tsx`: `Steps` and `Rule.steps` types. `app/Rules.tsx` + new `app/Steps.tsx`: the editor section and preview (PR 3). `app/Inbox.tsx` / Activity: step labels.
- Tests:
  - `tests/engine.test.ts` (unit);
  - `tests/steps.test.mjs` (PR 1 scenario);
  - `tests/gate.test.mjs` (PR 2, 300 commenters);
  - `tests/e2e/workspace.test.mjs` plus mocks in `tests/e2e/browser.mjs` (PR 3).

---

## PR 1 · Steps and buttons (branch `claude/focused-lamport-qn0ems-steps`)

### Task 1.1: Migration

- [ ] Write `20261217140000_steps.sql`:
  ```sql
  set local lock_timeout = '3s';
  alter table mychats.rules add column steps jsonb;
  alter table mychats.events drop constraint events_kind_check,
    add constraint events_kind_check check (kind in ('comment','dm','manual','tap')),
    add column step text check (step in ('open','follow','again','final','gate')),
    add column message jsonb;
  create table mychats.flows (
    thread uuid not null references mychats.threads on delete cascade,
    rule_id uuid not null references mychats.rules on delete cascade,
    stage text not null check (stage in ('opened','gating','done','quiet')),
    taps smallint not null default 0,
    started timestamptz not null default now(), updated timestamptz not null default now(),
    primary key (thread, rule_id));
  create index flows_rule on mychats.flows(rule_id);
  create unique index one_gate_per_flow on mychats.events(thread, rule_id)
    where step = 'gate' and status in ('queued','sending');
  alter table mychats.channels add column fields text, add column buttons_rejected timestamptz,
    add column follow_issue text;
  alter table mychats.flows enable row level security;
  revoke all on mychats.flows from public, anon, authenticated;
  ```
- [ ] Check the kind-constraint name in PGlite (`\d`, or by reading `pg_constraint`), then run `npm test`; the existing suites must stay green.

### Task 1.2: Engine types, payload and postback parsing (unit TDD)

- [ ] Failing tests in `tests/engine.test.ts`:
  - `payload('instagram',…, {text:'Hi', buttons:[{title:'Go',payload:'mc:open:R'}]})` returns the button template with a `postback` button;
  - link buttons become `web_url`;
  - with no buttons the payload is the same as today;
  - TikTok adds `label: url` lines;
  - `parseEvents` on Meta's postback example returns `{kind:'tap', body:title, payload, external:mid}`, and drops a postback whose recipient isn't the account;
  - `sameWords('עקבתי ✓','עקבתי')` is true.
- [ ] Implement:
  - `type Message = {text:string; buttons?: Button[]}`;
  - `type Button = {title:string; payload:string} | {title:string; url:string}`;
  - `Inbound` gains `payload?: string` and `kind: 'dm'|'comment'|'tap'`;
  - `Steps` type;
  - `openingOf(rule)` returns `{text, buttons:[{title, payload:'mc:open:'+id}]}`;
  - `finalOf(rule)` returns `{text: reply, buttons: links as url buttons}`;
  - `sameWords` compares `words()` and ignores emoji;
  - `choose()` ignores taps.
- [ ] `npm test`, then commit.

### Task 1.3: Rule schema, drafts, workspace

- [ ] `index.ts`: the zod `steps` schema, as in the spec, with these refinements:
  - gate needs open;
  - gate is Instagram only;
  - TikTok means no open and no gate;
  - every text at most 640 characters.

  Add `steps` to `ruleSchema` (nullable, default null), add `steps` to `fieldsOf`, and make the save insert `steps` as jsonb. The workspace already returns `rules.*`; check that `steps` and the draft come through, and add the channel's `fields`, `buttons_rejected` and `follow_issue` to the channels it returns.
- [ ] Tests in `tests/steps.test.mjs`:
  - save a rule with steps → read it back;
  - an invalid gate on TikTok → 400;
  - a live rule edit → a draft with steps → publish copies steps.
- [ ] Commit.

### Task 1.4: Ingest steps and taps; send messages; budgets

- [ ] `store.ts` ingest:
  - when the match has `steps?.open`, insert the event with `step='open'` and `message=openingOf(rule)` (reply = open text), then upsert flows `(thread, rule)` to stage `opened`, taps 0;
  - otherwise use `step='final'` and `message=finalOf(rule)` when it has links, or keep the plain reply.
- [ ] Taps (kind 'tap'):
  - upsert the thread with `last_dm`;
  - apply stop/pause;
  - parse `mc:<step>:<uuid>`;
  - load the live rule (enabled; same channel and account);
  - `open` tap with no gate: queue `final` (lane 0, reply = rule.reply, message = finalOf) and set the flow to `done`;
  - otherwise skip, with reasons such as "Automation turned off", "Button no longer in this automation" or "Link already sent".
  - PR 2 adds the gate branch.
- [ ] `claim`:
  - `used.n` counts `kind='comment' and action='private'`, and a new `used.d` counts the other private sends;
  - non-comment private sends are capped at `DM_BUDGET`;
  - a tap event needs the window open (`windowOpen(last_dm)`), which the tap itself sets.
- [ ] `send20` passes `{text: event.reply, buttons: event.message?.buttons}` to `send()`. `providers.send` takes a `Message` and builds it with `payload()`.
- [ ] Subscribe fields: `messages,comments,messaging_postbacks` (Instagram) and `messages,messaging_postbacks` (Facebook). Store `channels.fields` on connect, in index.ts where connect saves the channel row.
- [ ] Buttons rejected: in `send20`, when `send` throws `Rejected` for a message with postback buttons on a private reply (kind comment):
  - re-send once as text: `text + '\n\n' + 'Reply "' + title + '" to get it'`;
  - set `channels.buttons_rejected=now()`;
  - when `buttons_rejected` is set, later private replies go straight to text.
- [ ] Typed reply: a DM with no command whose `sameWords` equals the waiting button of the newest flow for that thread (stage `opened`, the open button) acts as that tap. It is stored as a dm event with `reason='Counted as a tap'`, plus the queued reply.
- [ ] Tests in `tests/steps.test.mjs`, against a fake Graph:
  - comment → opening with a template;
  - postback → link with web_url buttons;
  - duplicate postback mid → one link;
  - tap on a rule that is off → skipped;
  - typed reply → link;
  - rejected template → text fallback plus `buttons_rejected`;
  - budget: 740 private comment replies in the last hour still let a tap's DM go out;
  - an old rule (`steps` null) is unchanged.
- [ ] Commit.

### Task 1.5: Catch-up opening

- [ ] `batches.ts` confirm: when the rule has `steps.open`, set `step='open'`, `message=openingOf(rule)` and the reply to the open text, and upsert a flow for each queued person (one `insert … select` from the plan rows). A custom reply is unchanged.
- [ ] Test (in `tests/steps.test.mjs`, or its own file if it needs a second `start()`): a catch-up confirm with a gated rule queues openings with buttons.
- [ ] Commit; run the gates (`npm test`, `npm run check:edge`, `npx tsc --noEmit`, `npm run test:e2e`); push; review rounds; PR into `main` with a results table.

## PR 2 · Follow gate (branch `…-gate`, on top of PR 1)

### Task 2.1: The follow check

- [ ] `providers.follows(account, token, person)`:
  - `GET {graph}{person}?fields=is_user_follow_business`;
  - returns `true`, `false`, or throws `Rejected` / `Throttled` / `Transient`.
- [ ] Unit-test it with a mocked fetch.

### Task 2.2: Gate taps and jobs

- [ ] Ingest taps:
  - `open` with the gate on: queue a `gate` job (reply null, `next_attempt` = now) and set the flow to `gating`;
  - `followed`: when the flow is `quiet` or `taps >= 5`, skip it as "Stopped after 5 taps" and set the stage to `quiet`.
  - If a gate job is already waiting (the `one_gate_per_flow` insert conflicts: `on conflict do nothing` + a check), skip it as "Already checking" without counting.
  - Otherwise taps+1 and queue a gate job with `next_attempt = now() + 5 s`.
- [ ] Typed replies also match the follow button while the flow is `gating`.
- [ ] `send20`, gate job:
  - read the live rule; if it is off, skip;
  - `follows()`:
    - true: send `finalOf(rule)` and record `step='final'`;
    - false: send the follow or again message with the button `mc:followed:<rule>`, `step='follow'` for the first one and `'again'` after that (taps > 1);
    - Rejected with a permission or consent code: treat it as false and set `channels.follow_issue`;
    - success: clear `follow_issue`.
  - Update the flow stage. Throttle and transient errors back off as for sends.
- [ ] Webhook `waitUntil`: when a queued gate job is due within 10 s, wait until it is due, then drain (a single `setTimeout`, capped at 6 s).

### Task 2.3: The 300-commenter scenario

- [ ] `tests/gate.test.mjs`: build the spec §12 data set, stub Graph (messages, profile), drive webhooks for comments, taps and typed replies, drain, and assert every bullet in §12. Print a results table.
- [ ] Commit; run the gates; push; review rounds; stacked PR.

## PR 3 · Editor (branch `…-editor`, on top of PR 2)

### Task 3.1: The steps editor and preview

- [ ] `app/Steps.tsx`:
  - the "They will get" section with switches, textareas, button inputs, counters, link rows and the TikTok note, plus the warnings (Reconnect / buttons / follow);
  - `StepsPreview` — the chat simulation from the mock.
- [ ] `Rules.tsx`:
  - replace the "Send a private reply" section and the old simulator exchange;
  - `reply` = the final text;
  - `steps` built from the switches; a rule from before (steps null) opens with both switches off.
- [ ] `style.css`: classes taken from the mock.

### Task 3.2: Step labels

- [ ] In Activity and the Inbox history:
  - a send shows its step label;
  - a tap shows `Tapped “…”`;
  - a skipped tap shows its reason.

### Task 3.3: Browser test and screenshots

- [ ] e2e: create a gated automation, walk the preview, save, go live; check the publish payload has `steps`; Activity shows the labels from a seeded tap. Take screenshots at 390 and 1280.
- [ ] Gates, push, review rounds, stacked PR.

## Self-review

- Every spec section has a task: §3 → 1.3; §4 → 1.4/2.2; §5 → 1.2; §6 → 1.4/2.2; §7 → 1.4 (+3.1 warning); §8 → 1.4/2.2/3.1; §9 → 3.x; §10 → 1.5; §11 → 1.1 indexes + 1.4 budget; §12 → 1.4/2.3/3.3.
- Names are consistent: `openingOf`, `finalOf`, `sameWords`, `DM_BUDGET`, `follows`, `one_gate_per_flow`.
