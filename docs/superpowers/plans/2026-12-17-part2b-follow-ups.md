# Part 2b · Follow-ups and click tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Track clicks on link buttons through our own redirect, then send at most one gate reminder and one
link nudge per person, inside Meta's 24-hour window.

**Architecture:** Each link button in a sent message gets a random code in `mychats.links`. The `mychats`
function serves `GET /l/<code>` as a counted 302. Follow-ups are ordinary queued `events` rows (`kind='followup'`,
lane 2) due at `next_attempt`, queued when the message they follow is accepted, and checked again when due.

**Tech Stack:** Supabase Edge Function (Deno, postgres.js `prepare:false`), Postgres migrations, node:test +
PGlite, React 19 + Vite, Playwright e2e.

Spec: `docs/superpowers/specs/2026-12-17-follow-ups-design.md`. Mock (approved 2026-12-17):
`docs/superpowers/mocks/2026-12-17-follow-ups-v1.html`.

## Global Constraints

- postgres.js runs with `prepare:false`: cast parameters in comparisons (`::text`, `::uuid`, `::int`), objects through `sql.json()`.
- Every new table: RLS on and `revoke all … from public, anon, authenticated`.
- Each test scenario that calls `start()` lives in its own file.
- Delay menu: `30, 60, 180, 720, 1380` minutes; default `60`.
- Codes: 8 characters of `[0-9A-Za-z]`, random from `crypto.getRandomValues`.
- Bots not counted: `/facebookexternalhit|facebot|meta-externalagent/i` on `user-agent`.
- No IP and no user agent stored.
- Gates per PR: `npm test`, `npm run check:edge`, `npx tsc --noEmit`, `npm run test:e2e` (`CHROMIUM_PATH=/opt/pw-browsers/chromium`).
- Commits end with the session's Co-Authored-By and Claude-Session lines.

## Grounding (verified against the code, 2026-12-17)

| Spec claim | Verified | Where |
|---|---|---|
| `events.next_attempt` exists, `claim()` skips rows not yet due | yes | `store.ts` claim query `(e.next_attempt is null or e.next_attempt <= now())` |
| The minute cron wakes the worker only for due rows | yes | `20261217130000_catch_up.sql` `mychats-recover` |
| Lanes 0/1, order `lane, action, occurred, id` | yes | `store.ts` claim, `events_due` index |
| `kind <> 'comment'` takes from `DM_BUDGET` | yes | claim `case` |
| One place sets `accepted` | yes | `send20` receipt update |
| `verify_jwt = false`, path routing | yes | `supabase/config.toml`, `index.ts` `Deno.serve` (`route.at(-2) === 'hooks'`) |
| Function base URL | `Deno.env.get('SUPABASE_URL') + '/functions/v1/mychats'` (same as `hook()` in `index.ts`); spec said `runtime.endpoint`, corrected here |
| Link URLs are https only | yes | `parseRule` `final.links[].url` regex `^https://[^\s]+$` |
| Snapshot vs sent payload | `send20` builds `message` from `events.message`; the tracked copy is only what is delivered | `store.ts` send20 |
| Tests reach the handler | `start()` returns `handler` (the `Deno.serve` callback) | `tests/fixture.mjs` |

Corrections to the spec, folded into tasks: the base URL comes from `SUPABASE_URL`, not `runtime.endpoint`.
Existing tests that assert sent link URLs (`tests/steps.test.mjs` § 4 and the "link refused" case) change to
expect tracked URLs.

Edge cases folded in: a retried send reuses codes (`unique(event, idx)`); a code collision leaves that one
button untracked; the code insert failing sends the message untracked; `HEAD` redirects without counting; a
malformed code is a 404 without a database read; text fallback (`asText`) carries the tracked URLs.

## File structure

- Create `supabase/migrations/20261217150000_follow_ups.sql`: the `links` table, `followup` kind, `remind`/`nudge` steps (all of 2b's schema).
- Create `supabase/functions/mychats/links.ts`: code generation, `track()` (codes for one message), `click()` (one redirect lookup). No import of `store.ts` (takes `db`), so `index.ts` and `store.ts` can both use it.
- Modify `supabase/functions/mychats/store.ts` (`send20`): track a message's links before delivery.
- Modify `supabase/functions/mychats/index.ts` (`Deno.serve`): route `GET|HEAD /l/<code>`.
- Create `tests/links.test.mjs`: redirect, counting, bots, 404, retry reuse, untracked fallback.
- Modify `tests/steps.test.mjs`: tracked URLs in the two link assertions.

Existing foundation searched: no redirect or click code exists (`grep -rn "302\|Location" supabase/functions` → none).

---

## PR 2b-1 · Link codes and redirect

### Task 1: Migration and `links.ts`

**Files:**
- Create: `supabase/migrations/20261217150000_follow_ups.sql`
- Create: `supabase/functions/mychats/links.ts`
- Test: `tests/links.test.mjs`

**Interfaces:**
- Produces: `newCode(): string`, `CODE: RegExp`, `BOT: RegExp`,
  `track(db: DB, event: string, m: Message, base: string): Promise<Message>`,
  `click(db: DB, code: string, count: boolean): Promise<string | null>`.

- [ ] **Step 1: Migration**

```sql
-- Part 2b: link buttons go through our redirect (clicks), and follow-up messages.
set local lock_timeout = '3s';
alter table mychats.events drop constraint events_kind_check;
alter table mychats.events add constraint events_kind_check
  check (kind in ('comment','dm','manual','tap','followup'));
alter table mychats.events drop constraint events_step_check;
alter table mychats.events add constraint events_step_check
  check (step in ('open','follow','again','final','gate','remind','nudge'));

-- One row per link button per sent message. The button's URL is <function>/l/<code>.
create table mychats.links (
  code text primary key check (code ~ '^[0-9A-Za-z]{8}$'),
  event uuid not null references mychats.events on delete cascade,
  idx smallint not null check (idx between 0 and 2),
  url text not null,
  first_click timestamptz,
  clicks int not null default 0,
  unique (event, idx)
);
alter table mychats.links enable row level security;
revoke all on mychats.links from public, anon, authenticated;
```

Check the step constraint's real name first: `grep -n "step text check" supabase/migrations/20261217140000_steps.sql` (an inline column check is named `events_step_check`).

- [ ] **Step 2: `links.ts`**

```ts
import type { Message } from './engine.ts'
type DB = any
export const CODE = /^[0-9A-Za-z]{8}$/
export const BOT = /facebookexternalhit|facebot|meta-externalagent/i
const ABC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
export function newCode() {
  let out = ''
  while (out.length < 8)
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 248 && out.length < 8) out += ABC[b % 62]
  return out
}
// The message as sent: each link button points at our redirect. A retry reuses its codes.
export async function track(db: DB, event: string, m: Message, base: string): Promise<Message> {
  const buttons = m.buttons ?? []
  if (!buttons.some((b) => 'url' in b)) return m
  for (const [i, b] of buttons.entries())
    if ('url' in b)
      await db`insert into mychats.links(code,event,idx,url) values(${newCode()},${event},${i},${b.url})
        on conflict do nothing`
  const rows = await db`select code,idx,url from mychats.links where event=${event}`
  return {
    ...m,
    buttons: buttons.map((b, i) => {
      const row = rows.find((r: { idx: number }) => r.idx === i)
      return 'url' in b && row && row.url === b.url ? { ...b, url: base + '/l/' + row.code } : b
    }),
  }
}
// The destination for a code; counts the click unless it is a bot or a HEAD.
export async function click(db: DB, code: string, count: boolean): Promise<string | null> {
  if (!CODE.test(code)) return null
  const [row] = count
    ? await db`update mychats.links set clicks=clicks+1,first_click=coalesce(first_click,now())
        where code=${code} returning url`
    : await db`select url from mychats.links where code=${code}`
  return row?.url ?? null
}
```

- [ ] **Step 3: Commit** (`feat: links table and link codes`)

### Task 2: Track links in `send20`

**Files:** Modify `supabase/functions/mychats/store.ts` (`send20`), `tests/steps.test.mjs`.

**Interfaces:** Consumes `track()` from Task 1. Produces: every delivered message with link buttons carries
`https://<SUPABASE_URL>/functions/v1/mychats/l/<code>` URLs.

- [ ] **Step 1: Failing test.** In `tests/steps.test.mjs` § 4, change the button assertion to:

```js
const [btn] = sends[1].message.attachment.payload.buttons
assert.equal(btn.type, 'web_url')
assert.equal(btn.title, 'Guide')
assert.match(btn.url, /^https:\/\/test\.invalid\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/)
const [code] = await sql`select url,clicks from mychats.links where code=${btn.url.slice(-8)}`
assert.deepEqual(code, { url: 'https://example.com/guide', clicks: 0 })
```

and the "link refused" text to `assert.match(sends.at(-1).message.text, /^Here is the guide\n\nGuide: https:\/\/test\.invalid\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/)`.
Run `node --import tsx --test tests/steps.test.mjs`: FAIL (direct URL).

- [ ] **Step 2: Implement.** In `store.ts`: `import { track } from './links.ts'`,
`const FUNCTION_URL = Deno.env.get('SUPABASE_URL') + '/functions/v1/mychats'`. In `send20`, after the `gated`
block and before `asText`:

```ts
      // Link buttons go through our redirect so a click can be counted. If that fails, the
      // link still goes out, untracked: sending it matters more than counting it.
      let sent = message
      if (event.action !== 'public')
        try {
          sent = await track(sql, event.id, message, FUNCTION_URL)
        } catch (e) {
          console.error('Link tracking failed', e instanceof Error ? e.name : 'Unknown')
        }
```

and deliver `sent` (in `asText(sent)`, `deliver(sent)`, the `buttons_rejected` branch and the
`every((b) => !('url' in b))` check use `sent.buttons`).

- [ ] **Step 3:** Run the steps test: PASS. Run `npm test`: all pass.
- [ ] **Step 4: Commit** (`feat: link buttons go through the redirect`)

### Task 3: `GET /l/<code>` and its tests

**Files:** Modify `supabase/functions/mychats/index.ts`; create `tests/links.test.mjs`.

- [ ] **Step 1: Failing tests** (`tests/links.test.mjs`, own `start()`):
  - unit: `newCode()` × 2000 all match `CODE`, ≥ 1990 distinct.
  - a link message goes out (opening tap → link, as in `steps.test.mjs`), its code read from the sent URL;
  - `GET /mychats/l/<code>` → 302, `location` = `https://example.com/guide`, `cache-control: no-store`,
    `referrer-policy: no-referrer`; `links.clicks` 1 and `first_click` set; a second GET → clicks 2,
    `first_click` unchanged;
  - `user-agent: facebookexternalhit/1.1` → 302, clicks unchanged; `HEAD` → 302, clicks unchanged;
  - unknown code `ZZZZZZZZ` → 404 `text/html`, no `location`; `abc`, `../../x`, `AAAAAAAA?u=https://evil.example` (query ignored: a known code still goes to its own URL) → 404 or its own URL, never `evil.example`;
  - retry: `track()` called twice for one event → same codes, 1 row per button;
  - code collision: pre-insert a row with the code `newCode` would return (mock `crypto.getRandomValues` once) → that button is sent with its direct URL;
  - tracking failure: `drop table mychats.links` inside a savepoint is not possible across the worker, so mock by renaming the table for one drain (`alter table mychats.links rename to links_x`), send a link → delivered with the direct URL, event `accepted`; rename back.
- [ ] **Step 2: Implement** in `Deno.serve`, before the content-length check:

```ts
    if (route.at(-2) === 'l' && (req.method === 'GET' || req.method === 'HEAD')) {
      const count = req.method === 'GET' && !BOT.test(req.headers.get('user-agent') ?? '')
      const to = await click(sql, action, count)
      return to
        ? new Response(null, {
            status: 302,
            headers: { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
          })
        : new Response(
            '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Link not available</title><p style="font:16px system-ui;margin:40px">This link isn’t available.</p>',
            { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
          )
    }
```

(`sql` and `BOT`, `click` imported.) A database error falls to the existing `catch` (500 JSON), which is fine
for a redirect: Instagram's browser shows an error and a retap works.
- [ ] **Step 3:** Run `node --import tsx --test tests/links.test.mjs`: PASS. Mutation-test: remove the `BOT`
  check → the bot case fails; `coalesce(first_click, now())` → `now()` → the second-click case fails; drop the
  `row.url === b.url` guard and return a stored URL for a changed button → collision case fails.
- [ ] **Step 4:** Full gates; commit (`feat: click redirect`); push; open PR 2b-1 against `main`.
- [ ] **Step 5:** Opus review rounds until 0 Critical/High and < 3 Medium; results table for the owner.

---

## PR 2b-2 · Follow-ups

Grounding at build (2026-12-17): `claim()` already skips a non-comment send when `windowOpen(thread.last_dm)`
fails, and every tap sets `last_dm`, so the window check is the existing one plus a 5-minute margin for
follow-ups. The original kind of a follow-up lives in its `external` (`remind:` / `nudge:`), so a reminder
that became the link still retries as a reminder. A nudge gets its own codes (spec § 5, amended).



1. **Settings.** `engine.ts` `Steps` gains `gate.remind` and `final.nudge` (`{text, after} | null`);
   `parseRule` (`index.ts`) adds `followUp = z.object({ text, after: z.union([30,60,180,720,1380].map(z.literal)) }).nullable().optional()`
   and refuses `remind` without `gate`, `nudge` without `open` or links. Tests in `steps.test.mjs` § 1.
2. **Queue on accept.** In `send20`, in a transaction with the `accepted` update: for `follow`/`again` with
   `gate.remind`, and for `final` with `final.nudge` and tracked links, insert
   `kind='followup', step, lane=2, rule_id, next_attempt=occurred=now()+after, external=step||':'||rule_id||':'||epoch(flow.started)`
   `on conflict do nothing`.
3. **Due checks** (`store.ts` new `followUp(event, thread, token)` returning `{message, step}` or `{skip}`), in
   spec § 7 order; reminder's live `follows()` swaps to the link; `later()` past the window skips.
4. **Tests.** `tests/follow-ups.test.mjs` (300 commenters, mixed outcomes, results table) and
   `tests/follow-ups-edge.test.mjs` (turned off mid-wait, steps started over, window, Meta refusal, retry, no
   duplicates). Mutation-test each check.

## PR 2b-3 · Editor and Activity (from the approved mock)

1. `app/Steps.tsx`: `Flow` gains `remind`/`nudge` `{on, after, text}`; `stepsOf` writes them; defaults are the
   Hebrew texts in spec § 3; `problem()` refuses empty follow-up text; the follow-up card with switch, wait pill
   (`<select>` of the menu), textarea and count, disabled with the reason when not allowed.
2. `StepsPreview`: the "Skip ahead" control, `⏱ <delay> later` divider, reminder/nudge/skip outcomes as in the
   mock.
3. `app/shared.tsx` `stepNames`: `remind: 'Reminder'`, `nudge: 'Nudge'`; Activity shows `Follow-up: <reason>`
   skips; link rows show "Clicked" (workspace read adds `exists(select 1 from mychats.links where event=e.id and first_click is not null)`).
4. Tests: `tests/steps-editor.test.ts` (stepsOf/problem), e2e subtest in `tests/e2e/workspace.test.mjs`.

## Self-review

- Spec coverage: § 3 → 2b-2.1; § 4 → Task 1; § 5 → Task 2; § 6 → 2b-2.2; § 7 → 2b-2.3; § 8 → Task 3; § 9 → 2b-3; § 11 tests in each; § 13 stays a live checklist.
- Corrected: base URL source. Unverified until live: Instagram's in-app browser on a `supabase.co` redirect, and whether Meta's crawler fetches `web_url` buttons (spec § 13).
