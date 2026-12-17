# Part 1 · Engine fixes and catch-up — Implementation Plan

> **For agentic workers:** execute task-by-task; steps use checkbox (`- [ ]`) syntax. Each PR ends with the full
> gate (§ Gate) and stops for the owner's merge approval.

**Goal:** ship the approved spec `docs/superpowers/specs/2026-12-17-engine-fixes-and-catch-up-design.md` as four
independently usable PRs.

**Architecture:** the shared matcher stays a pure module (`engine.ts`) imported by the Edge Function and the React editor.
Server behaviour lives in `index.ts` (actions) and `store.ts` (queue). Each PR adds one additive migration, registered in the
PGlite test fixture. UI stays in `app/`.

**Tech stack:** Deno Edge Function + `postgres` + zod 4; React 19 + Vite 8; node:test + PGlite; Playwright Chromium.

## Global Constraints

- Node ≥ 24 per `package.json` (this container runs 22; tests pass on 22 — note it in PRs).
- Every migration is additive (no drops, no rewrites of existing values); one file per PR, named `YYYYMMDDHHMMSS_<name>.sql`,
  and appended to `tests/fixture.mjs` `schema()` (the fixture loads migrations explicitly by name).
- Never rerun applied migrations; migrations are applied to Supabase by the owner's release process, not by this plan.
- No new runtime dependencies.
- Format only edited files: `npx prettier --write <paths>`.
- Gate per PR (§ Gate). Browser tests here need `CHROMIUM_PATH=/opt/pw-browsers/chromium`.
- Realistic data: matcher corpus + viral simulation results are shown to the owner (standing rule).
- UI copy stays English (current product); user-written fields keep `dir="auto"` as today.
- PR 4's catch-up screen is new UI: Mobbin reference + one mock artifact approved by the owner before its UI task.

## Grounding (spec vs code, 2026-12-17)

Verified: every "today" row in spec § 2 (file:line re-read); `mode` check constraint is `('exact','phrase')` in
`20261214083121_mychats.sql`; `one_reply_per_media` is a partial unique index on `(thread, media)`; `events.unique(thread,
kind, external)`; fixture loads migrations by name (`tests/fixture.mjs:11-35`, `tests/e2e/browser.mjs:19`).
Corrected while planning: the spec's `rules.mode` value for "any" needs the check constraint replaced → done by dropping and
re-adding the **check constraint** only (data untouched; still additive in effect). `windowOpen` already enforces the DM
window, so § 5.1 only replaces the two hard-coded 1 h values.
Unverified (live test, spec § 9): Conversations API visibility of Requests-folder DMs; button in private reply; tap consent.

## File Structure

- `supabase/functions/mychats/engine.ts` — extend: `normalize`, `tokens`, new `explain`, `matches` (wraps explain), `choose`
  ordering, `Rule.mode` adds `'any'`, `Rule.endings`. Existing; no second matcher anywhere (the editor imports it).
- `supabase/functions/mychats/index.ts` — actions (save/publish/discard/toggle/settings/refresh/batch-*).
- `supabase/functions/mychats/store.ts` — ingest/claim/drain; extract `classify` use; batch steps go to a new
  `supabase/functions/mychats/batches.ts` (one responsibility: scan → check → queue), keeping `store.ts` the live queue.
- `supabase/functions/mychats/providers.ts` — `classifyError`, `publicReply`, `commentPage` (paged), `answeredIn` (Conversations API).
- `supabase/migrations/2026121710xxxx_*.sql` — one per PR.
- `app/Rules.tsx` — mode select, endings switch, explanation text, draft badges/buttons, unsaved-changes guard.
- `app/main.tsx`, `app/shared.tsx` — session refresh, incremental poll, expiry banner, settings.
- `app/CatchUp.tsx` — new; replaces the scan part of `app/Recovery.tsx`.
- Tests: `tests/engine.test.ts`, `tests/matcher.corpus.test.ts` + `tests/fixtures/comments.json`, `tests/pipeline.test.mjs`,
  new `tests/drafts.test.mjs`, `tests/reliability.test.mjs`, `tests/catchup.test.mjs`, `tests/e2e/workspace.test.mjs`.

---

## PR 1 — Matching and the "any" trigger

### Task 1.1: Tokenizer with emoji + Hebrew prefixes + endings, `explain`

**Files:** Modify `supabase/functions/mychats/engine.ts:1-69`; Test `tests/engine.test.ts`.

**Produces:**

```ts
export type Rule = { …existing; mode: 'exact' | 'phrase' | 'any'; endings?: boolean }
export function normalize(text: string): string          // tokens joined by ' ', emoji kept
export type Verdict = { matched: boolean; keyword?: string; token?: string;
  via?: 'whole' | 'prefix' | 'ending' | 'exact' | 'any'; excludedBy?: string }
export function explain(rule: Rule, body: string): Verdict
export function matches(rule: Rule, body: string): boolean // = explain(...).matched
```

- [ ] Step 1 — failing tests appended to `tests/engine.test.ts`:

```ts
test('Hebrew prefixes, endings switch, emoji keywords and explanations', () => {
  const r = (k: string[], extra: Partial<Rule> = {}): Rule => ({
    ...rule,
    keywords: k,
    exclusions: [],
    ...extra,
  })
  assert.ok(matches(r(['מדריך']), 'המדריך בבקשה'))
  assert.ok(matches(r(['מדריך']), 'אשמח למדריך!'))
  assert.ok(matches(r(['מדריך']), 'ושהמדריך'))
  assert.ok(!matches(r(['מדריך']), 'תמדריך'))
  assert.ok(!matches(r(['מעיין']), 'מעיינות'))
  assert.ok(matches(r(['מעיין'], { endings: true }), 'למעיינות'))
  assert.ok(matches(r(['link'], { endings: true }), 'links please'))
  assert.ok(!matches(r(['ab'], { endings: true }), 'abc'))
  assert.ok(matches(r(['🔥']), '🔥🔥'))
  assert.ok(matches(r(['🔥']), 'wow🔥'))
  assert.ok(matches(r(['👍']), '👍🏽'))
  assert.ok(matches(r(['trail map']), 'the trail map'))
  assert.ok(matches(r(['מפת שבילים']), 'אשמח למפת שבילים'))
  assert.ok(!matches(r(['מדריך'], { exclusions: ['מחיר'] }), 'מה המחיר של המדריך'))
  assert.ok(!matches(r(['מדריך'], { mode: 'exact' }), 'המדריך'))
  assert.ok(matches(r([], { mode: 'any' }), 'anything'))
  assert.ok(!matches(r([], { mode: 'any', exclusions: ['spam'] }), 'spam'))
  assert.ok(!matches(r([], { mode: 'any' }), '   '))
  assert.deepEqual(explain(r(['מדריך']), 'למדריך'), {
    matched: true,
    keyword: 'מדריך',
    token: 'למדריך',
    via: 'prefix',
  })
  assert.equal(explain(r(['מדריך'], { exclusions: ['מחיר'] }), 'המחיר למדריך').excludedBy, 'מחיר')
})
```

- [ ] Step 2 — `npm test` → FAIL (`explain` not exported).
- [ ] Step 3 — implement in `engine.ts`:

```ts
const EMOJI = /\p{Extended_Pictographic}/u
const HEB = /^[\u05d0-\u05ea]/
const PREFIX = /^[והבלמשכ]{1,3}$/
export function normalize(text: string) {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, '')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .replace(/(\p{Extended_Pictographic})/gu, ' $1 ')
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]+/gu, ' ')
    .trim()
}
const tokens = (s: string) => (s ? normalize(s).split(' ').filter(Boolean) : [])
function tokenHit(word: string, kw: string, first: boolean, last: boolean, endings: boolean) {
  if (word === kw) return 'whole' as const
  const emoji = EMOJI.test(kw)
  if (!emoji && first && HEB.test(kw) && word.endsWith(kw) && PREFIX.test(word.slice(0, -kw.length)))
    return 'prefix' as const
  if (!emoji && last && endings && [...kw].length >= 3) {
    for (let i = 0; i <= 3 && i < word.length; i++) {
      const head = word.slice(0, i)
      if ((i === 0 || (first && HEB.test(kw) && PREFIX.test(head))) && word.slice(i).startsWith(kw))
        return 'ending' as const
    }
  }
}
function find(words: string[], phrase: string, endings: boolean) {
  const kw = tokens(phrase)
  if (!kw.length) return
  for (let i = 0; i + kw.length <= words.length; i++) {
    let via: 'whole' | 'prefix' | 'ending' = 'whole'
    const ok = kw.every((k, j) => {
      const hit = tokenHit(words[i + j], k, j === 0, j === kw.length - 1, endings)
      if (hit && hit !== 'whole') via = hit
      return !!hit
    })
    if (ok) return { token: words.slice(i, i + kw.length).join(' '), via }
  }
}
export function explain(rule: Rule, body: string): Verdict {
  const words = tokens(body)
  if (!words.length) return { matched: false }
  const endings = !!rule.endings
  for (const x of rule.exclusions) if (find(words, x, endings)) return { matched: false, excludedBy: x }
  if (rule.mode === 'any') return { matched: true, via: 'any' }
  for (const k of rule.keywords) {
    if (rule.mode === 'exact') {
      if (tokens(k).join(' ') === words.join(' '))
        return { matched: true, keyword: k, token: words.join(' '), via: 'exact' }
      continue
    }
    const hit = find(words, k, endings)
    if (hit) return { matched: true, keyword: k, ...hit }
  }
  return { matched: false }
}
export const matches = (rule: Rule, body: string) => explain(rule, body).matched
```

`command()` keeps using `normalize` (unchanged semantics for words).

- [ ] Step 4 — `npm test` → all PASS (existing `trail mapping` negative still holds without `endings`).
- [ ] Step 5 — commit "Match Hebrew prefixes, optional word endings and emoji keywords".

### Task 1.2: Realistic corpus

**Files:** Create `tests/fixtures/comments.json` (≥100 rows `{ "text", "rule", "expect" }`), `tests/matcher.corpus.test.ts`
(loads the file, asserts every verdict, prints a summary table with `console.table` when `CORPUS_TABLE=1`).
Rows cover: 7 prefixes and 2–3 letter stacks, plurals with/without `endings`, niqqud, emoji runs/skin tones/ZWJ families,
mixed Hebrew+English, punctuation/URLs, exclusions, look-alike words that must NOT match (`תמדריך`, `מדריכה` without endings,
`linkedin` with `link`+endings → documented as a match), empty and emoji-only comments.

- [ ] write fixture + test; run; fix engine only if a row exposes a real bug; commit "Add realistic comment corpus".

### Task 1.3: Server + schema for `any` and `endings`; choose ordering

**Files:** Create `supabase/migrations/20261217100000_matching.sql`; modify `index.ts:36-57`, `engine.ts:53-69`,
`tests/fixture.mjs`, `tests/engine.test.ts`, `tests/pipeline.test.mjs`.

```sql
set local lock_timeout = '3s';
alter table mychats.rules drop constraint rules_mode_check;
alter table mychats.rules add constraint rules_mode_check check (mode in ('exact','phrase','any'));
alter table mychats.rules add column endings boolean not null default false;
```

Schema: `mode: z.enum(['phrase','exact','any'])`, `endings: z.boolean().default(false)`, `keywords: words` with
`.superRefine` → at least one keyword unless `mode === 'any'`. `record` in `save` includes `endings`.
`choose` sort: `Number(!!b.media) - Number(!!a.media) || Number(a.mode === 'any') - Number(b.mode === 'any') || b.priority - a.priority || id`.
Tests: engine test "keyword rule beats any-comment rule on the same media; specific-media any beats all-media keyword";
pipeline: save an `any` rule with no keywords → 200; save `phrase` with none → 400.

- [ ] tests first, fail, implement, pass, commit "Add any-comment trigger and endings switch".

### Task 1.4: Editor

**Files:** `app/Rules.tsx`. Mode select options: "Any comment" / "Any message" (label follows trigger), "Keywords",
"Exact message". Keyword input hidden and not required for `any`. Checkbox "Also match word endings (מעיין → מעיינות)".
Test box text from `explain`: `Matched “k” in “token” (prefix …)` / `Blocked by exclusion “x”` / `No match`. Reply counter in
characters with server byte limit kept as an error only when bytes > 1000. Save validation mirrors the server rule.
E2E: extend `tests/e2e/workspace.test.mjs` Hebrew Reel test to type `למדריך` and read the explanation.

- [ ] implement, `npm run build`, e2e, commit "Show match explanations and any-comment option in the editor".

### PR 1 gate → push → open PR → owner approval.

---

## PR 2 — Draft → publish

### Task 2.1: Migration + server actions

`supabase/migrations/20261217110000_drafts.sql`: `alter table mychats.rules add column draft jsonb;`
`index.ts`:

- `save`: if `r.id` and the row is `enabled` → `update rules set draft=${record json},revision=gen_random_uuid() where id and revision returning id`; else write live columns (no forced `enabled:false`).
- `publish {id, revision}`: in one tx: `select … for update`; parse `draft` with `ruleSchema`; run the same connection predicate as `toggle`; `update rules set <draft fields>, draft=null, updated=now(), revision=gen_random_uuid()`.
- `discard {id, revision}`: `draft=null`, new revision.
- `toggle` unchanged; when turning **off**: `update events set status='skipped',reason='Automation turned off' where rule_id=$id and status='queued'`.
- `store.ts claim`: replace revision check with `select id from rules where id=$rule_id and enabled`.
- `workspace` returns `draft` (rules row already `r.*`).
  Tests `tests/drafts.test.mjs` (fixture `start`): live rule + saved draft keeps matching old keyword; publish swaps; stale revision → 400; queued event from previous version still sends after publish; turning off skips queued.
- [ ] tests → fail → implement → pass → commit.

### Task 2.2: Editor

Rule cards: badge `Unpublished changes` when `draft`. Editor opens draft values when present. Footer: live rule → "Save draft" + "Publish changes" + "Discard draft"; off rule → "Save" + "Go live" (save then toggle with existing confirm). Unsaved-change guard on Escape/close (`confirm('Discard unsaved changes?')`).
E2E: edit live rule → still Live + badge → publish → badge gone.

- [ ] implement → build → e2e → commit. PR 2 gate.

---

## PR 3 — Reliability

### Task 3.1: Settings + lateness

Migration `20261217120000_reliability.sql`:

```sql
create table mychats.settings(singleton boolean primary key default true check(singleton),
  reply_window interval not null default '24 hours' check (reply_window between interval '1 hour' and interval '7 days'));
insert into mychats.settings default values;
alter table mychats.settings enable row level security; revoke all on mychats.settings from public, anon, authenticated;
alter table mychats.events add column attempts smallint not null default 0, add column next_attempt timestamptz,
  add column lane smallint not null default 0, add column changed timestamptz not null default now();
alter table mychats.channels add column throttled_until timestamptz, add column throttle_hits smallint not null default 0;
create index events_due on mychats.events(lane, created, id) where status = 'queued';
create index events_changed on mychats.events(changed desc);
create index events_sent_recent on mychats.events(claimed) where status in ('accepted','sending','unknown');
create function mychats.touch() returns trigger language plpgsql as $$ begin new.changed = now(); return new; end $$;
create trigger events_touch before update on mychats.events for each row execute function mychats.touch();
```

Cron rescheduled to `* * * * *` with the same body plus `next_attempt` and batch conditions (PR 4 extends).
Server: `settings {reply_window_hours}` action (1–168); ingest + claim read `reply_window` once per call.
Tests: 2-hour-old comment queued with 24 h window, skipped with 1 h.

### Task 3.2: Throttle and retry

`providers.ts`: export `class Throttled extends Problem { wait?: number }` and `class Transient extends Problem`; `call()`
classifies: codes 4/17/32/613 or 429 → `Throttled` (wait from `x-business-use-case-usage` `estimated_time_to_regain_access`
minutes); HTTP ≥500 or `error.is_transient` → `Transient`; fetch rejection **before** a response → `Transient` only for
non-send calls; for `send`, a timeout/abort after the request was written stays a plain Error (→ `unknown`).
`store.ts`: `claim` filters `(next_attempt is null or next_attempt<=now())` and `channels.throttled_until` and the hourly budget
(`count(*) from events where claimed > now()-interval '1 hour' and status in (...) and thread in channel` < 700, live lane up to
740); `drain` catch: `Throttled` → channel `throttled_until = now()+wait|[1,5,15][hits]`, event back to queued with
`next_attempt=throttled_until`; `Transient` → attempts+1, `next_attempt` 1/5/15 min, `failed` after 3; success resets
`throttle_hits`.
Tests `tests/reliability.test.mjs`: fake 613 then success; fake 500 ×3 → failed; abort during send → unknown, never retried;
live lane overtakes queued lane 1.

### Task 3.3: Session refresh + login parity + small fixes

`login` returns `{access, refresh}`; new `refresh {refresh}` → `auth('token?grant_type=refresh_token')` then `operator()` check,
returns new pair. Browser: store `{access, refresh}` in `localStorage` (no limit: until sign-out, owner 2026-12-17), on 401 try one refresh under `navigator.locks` then retry.
`logout` clears both. `allowed()` failure returns 401 with the generic message. Signup `min(12)`. `delete/pause/erase` check
row counts → `Problem('Nothing changed. Refresh and try again.')`. README "Sessions are tab-scoped" sentence updated.
Fix e2e reset test: `page.reload()` after the hash `goto`.

### Task 3.4: Incremental poll + expiry banner + settings UI

`workspace {since}` → events/threads with `changed/updated > since` (same caps) + `cursor` (max timestamp). Client merges by
id. Poll no longer locks the busy flag; user `run` waits on an in-flight poll promise instead of being ignored.
Banner component in `main.tsx` from `ws.connections` (`expires - now < 14d`). Settings card in Channels: reply window select.
PR 3 gate.

---

## PR 4 — Catch-up replies

### Task 4.0: Mock (UI loop)

`mobbin-search` for bulk-action preview/progress patterns (≤3 refs) → one interactive mock artifact of: scan progress,
preview groups, public-reply toggle + variants, sending progress with pause/cancel → owner approval before 4.3.

### Task 4.1: Migration + providers

`20261217130000_catch_up.sql`: `batches` table per spec § 6.4 (RLS on, revoked); `events.batch`, `events.action`
(`'private'|'public'`), status check adds `'held'`; replace `one_reply_per_media` with the same index `and action='private'`;
`create unique index one_public_per_comment on mychats.events(thread, external) where action='public' and status <> 'skipped'`.
`providers.ts`: `commentPage(account, token, post, after?)` → `{items:{id,from,text,timestamp,replies:[{from}]}[], after?}`
(`fields=id,from,text,timestamp,replies{from}`, limit 100); `answeredIn(account, token, person, since)` →
`'dm' | null` via `/{account}/conversations?platform=instagram&user_id=…&fields=messages.limit(20){from,created_time}`;
`publicReply(account, token, commentId, text)` → `POST /{comment}/replies` (`message`). Unit tests with fake fetch.

### Task 4.2: Batch engine (`batches.ts`)

`startBatch(media, actor)`, `step(batchId)` (scan one page or check ≤100 people), `preview(batchId, options)` (pure SQL
grouping, returns counts + first 50 per group), `confirm(batchId, options)` (held → queued lane 1 private for ≤7 days,
public for older when enabled, rotating texts; others → skipped with reason), `pause/resume/cancel`. `recover()` calls `step`
for scanning/checking batches. `ingest`: a live comment found `held` in an unconfirmed batch → delete the held row and process live.
Tests `tests/catchup.test.mjs`: 2,500 synthetic comments over 3 posts, 40 people already DM'd (fake Conversations API), 30
publicly answered, 20 opted out, 200 older than 7 days → preview counts exact; confirm → drain under a fake clock: no
duplicates per person/post, live comment injected mid-run sends first, pause stops, cancel skips remainder. Prints table.

**As built (2026-12-17):** `answeredIn` became `lastMessageTo` (returns the time of the account's last message,
compared per comment). No separate `one_public_per_comment` index: a comment is one event row, so
`unique(thread,kind,external)` already allows one reply of either kind per comment. Added: `batches.lease` (one worker
per step), `batches.total` (Instagram's comment count, for progress), `events.answered`, a 60-per-hour public reply
budget (anti-spam; not in the spec), catch-up skipping the rule-live check (the owner confirmed), and `events_due`
re-keyed to `(lane, action, occurred, id)` so catch-up sends private replies oldest-first before they expire.
Comments skipped earlier (e.g. "Reply expired" during an outage) join a new catch-up.

### Task 4.3: UI `app/CatchUp.tsx`

Per approved mock; Recovery's scan button routes here. E2E journey: scan → preview → toggle public → confirm → progress.
PR 4 gate.

---

## Gate (each PR)

`npm test` · `npm run check:edge` · `npm run build` · `CHROMIUM_PATH=/opt/pw-browsers/chromium node --import tsx --test
--test-reporter=spec tests/e2e/*.test.mjs` · prettier check on edited files · senior-code-review rounds until 0 Critical/High
and <3 Medium · push · PR · stop for owner approval. Migrations listed in the PR body for the owner's release step.

## Self-review

Spec coverage: §3 → 1.1–1.4; §4 → 2.1–2.2; §5.1 → 3.1; §5.2 → 3.2; §5.3 → 3.4; §5.4 → 3.3–3.4; §5.5 → 3.3/1.4;
§6 → 4.0–4.3; §8 indexes → 3.1/4.1; §9 → tests listed per task; §10 → PR split. Live test (§9) is an owner step after deploy.
