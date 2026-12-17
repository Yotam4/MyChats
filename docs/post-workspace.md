# Instagram post workspace review

## Inventory at 8db6076

GitHub main at audit was 37fcf65. The review branch descends from it through the email test fix 165c101, read-only badge bc9ee64, gate 73a975b and final link 8db6076. Neither history review aefeb5d nor consent guidance 23530f8 was an ancestor. This inventory describes source, without assuming a particular live deployment. I read the supplied messaging product map, particularly sections 5 and 15. Its proposed campaign and recovery workflows inform this review. It cannot establish account access, historical coverage, actual recipient eligibility or API support.

| Stage | Main at audit | Review-only or missing at baseline |
| --- | --- | --- |
| Selection | Rules opens an authenticated media request on editor mount. The current channel's Vault grant reads one 50-item Graph page. The select uses 80 characters and up to eight images. | Older results unreachable, no reliable detail restoration or scope notice. A 2,200-item catalogue would require at least 44 full 50-item responses, with no guarantee Meta exposes them. |
| Rule | Save captures channel/account, post or all posts and replaces the revision. Saving pauses. | No duplicate action, conflict warning, custom follow request or stable resource URL. |
| Live input | Signed webhook, account and sender checks, thread upsert, deduplication, timing, priority, opt-out and takeover. Specific media precede all posts, higher priority wins, ID breaks ties. | The matcher pulls all enabled account rules. The review gate adds prompt-specific consent, fresh follow verification, recheck, single release and optional website template. |
| Delivery | Private outbox reserves requests. It checks current channel and rule, stores receipts and marks uncertain results for review. | No proof yet of the saved Unified Login grant or website template on that grant. |
| Operator | All rules, recent 500 events and recent contacts. Recovery can explicitly import limited comments as skipped and record decisions. | Partial queue scope, in-browser filtering, no deep links. The separate historical review traverses comments and nested reply evidence without importing. |

## Initial measurement

Isolated Chromium, PGlite, intercepted provider calls, synthetic bilingual records. Run `npm run build` then `CHROMIUM_SANDBOX=1 node --import tsx --test tests/scale.mjs`. Compare identical seeded rows with one cold sign-in followed by Inbox, Activity and Recovery. Timing from Playwright action through first visible item includes input scheduling. A second measurement includes two animation frames and reading response sizes. DOM counts are descendants of main. Bytes are uncompressed API bodies. Request counts omit static assets. This is a local diagnostic, not a remote latency or quota guarantee.

## Implementation checklist

- [x] **1. Establish scope** · `013de27` recorded the inventory above. `8124246` carried the read-only history review from `aefeb5d`. `2f8f181` carried consent recovery from `23530f8`. These are source integrations. The two separate branches remain independent. The email navigation test was already present. New post and follow functionality targets Instagram @ela.maayan only.
- [x] **2. Persist the conversation** · `b68ec05` extends `73a975b` and `8db6076`. Start from **Automations → New automation → Instagram comment**. The default is off. Choose Hebrew or English, edit or reset the request, choose the final message and select text, a plain URL or one labeled website button. The simulator and worker use the same prompt builder. Save, re-open or duplicate the paused rule. See [conversation details](follow-to-unlock.md).
- [x] **3. Work by post** · `b1cde5f` adds **Browse posts**, scoped detail, explicit load controls, overlap warnings and duplication. `54da088` moves to the first batch containing newly loaded items when there is no search. A selected older item stays pinned even if outside the current page. A duplicate must target a different specific post. A saved edit pauses its rule and changes the revision. Pause remains available when new activation is blocked.
- [x] **4. Bound reads and link to details** · `b84efac` adds operator pages, case and history links, ownership checks on older history, on-demand messages and query plans. `54da088` keeps the active route on refresh after a scan and distinguishes an enabled rule that cannot verify follows from a live rule.
- [x] **5. Exercise the integrated branch** · `0d02512` isolates picker timing from navigation. `798ec27` clarifies saved developer settings and missing account assignments. At this revision `npm run verify` passed 37 unit and integration tests, Deno type checking, TypeScript, the Vite build and 39 browser tests. Chromium used synthetic Auth, disposable PGlite, intercepted Meta calls and signed local payloads. No live messages were sent.
- [ ] **Separate live acceptance** · Requires explicit approval, a verified saved account and consenting testers. This branch has no production release.

## What the operator can rely on

**Login.** Completing Meta's consent screen can still leave a disconnected account. The one-time state belongs to the originating operator session and expires after ten minutes. The server exchanges the code, verifies one professional account, confirms the exact handle and subscription, then writes the grant to Vault and updates the channel in one transaction. A failed replacement preserves the prior working connection. Missing or ambiguous account selection, a recognized Meta 100 assignment denial with portfolio and permission evidence, a failed webhook subscription, or a used or expired state produces a persistent notice in that tab. Only the fixed warning category survives refresh. The blank replacement form protects the saved app registration. [Troubleshooting](setup.md) explains how to check the selected configuration and account access. This diagnosis in the fixture cannot establish which error a live operator saw.

**Posts.** The client requests one authorized graph page at a time, up to 50 per request. It does not follow provider-supplied URLs. Cursors are bound to the account and connection generation. Each page explicitly reports missing ownership, loaded count and whether another page is available. Search matches date, media type, ID and the first 160 caption characters of loaded items. Opening a result fetches the available full caption and a sanitized Instagram permalink. A missing or broken thumbnail uses a placeholder. A missing, deleted or unowned post cannot activate a rule. Reconnecting invalidates the previous page sequence. A provider rate limit pauses list retries and preserves loaded results. There is no unattended full sync. An account may expose fewer items than its profile shows. There is no measured live quota.

**Conflicts.** Use the same keyword on post A and post B. Matching first restricts the candidates to the connected account, channel, trigger, enabled revision and selected media or all posts. A matching specific rule beats a matching all-post rule, then higher priority wins, then the stable ID. A single inbound event selects at most one rule. The editor checks representative keywords against up to 200 relevant rules, flags partial coverage and shows up to four potential overlaps. It cannot prove the absence of every possible overlap. Exclusions and the actual inbound text still determine the result. An all-post row visible on a detail page affects other posts too.

**Delivery.** All eligible commenters in one gated campaign receive the same neutral invitation first, even if a previous check showed they follow the account. Only a signed, eligible interaction can advance a private prompt. Consent must match the current prompt and sender. Fresh true after opt-in releases the configured message once without asking an existing follower to follow. False includes the fixed profile, distinct recheck and typed fallback. Unknown keeps the content private. The code checks the generation, current revision, provider flags, takeover, opt-out and time window again after the profile request. A receipt records provider acceptance. On an ambiguous send, review the native conversation. The worker never retries with another format. Deduplication depends on retained events. An all-post gated rule has one opening and release per conversation and revision across its posts.

**History and recovery.** Open an older post, then **Review comment history → Scan comments**. The preview creates no imported events, jobs or messages. Opening a shareable post creates only a private account-to-media reference when needed. A scan does not retain its rows across reload. Partial evidence stays unknown. Even a complete scan with **Not evidenced** cannot establish that no one replied. Deleted, external or manual replies may be invisible. The separate legacy first-page import remains explicit in Recovery. No historical-send action was added.

## Data access and navigation

| Surface | Retrieval and limits |
| --- | --- |
| Post browser and editor | 20 visible results, eight lazy editor thumbnails, up to 2,500 unique excerpts in the tab cache. The UI reports evictions. Cache reuse lasts 60 seconds after a successful page read. One immediate detail handoff can reuse a verified response for five seconds. Scope change, logout and explicit refresh prevent reuse of stale results. |
| Automations | 24 summaries ordered by priority, update time and UUID. Detail is fetched when opened. The post filter includes all-post rules. Ownership is rechecked before enabling a specific post. |
| Inbox | 24 contacts ordered by update time and UUID with at most 100 characters per snippet. Fetch one selected conversation in pages of 24 by creation time and UUID. |
| Activity | 24 retained event summaries by creation time and UUID. Status filtering runs in PostgreSQL. |
| Recovery | 24 review rows by occurrence time and UUID. Search and filters run on the server. Each excerpt has up to 180 characters. Load the full case and related-reply indicator when opening it. |
| History | 20 rendered comment rows, progressive Graph pages and batches of up to 100 for local evidence. Large scans keep evidence in the current view until it closes. |

The dashboard reads the active view on entry and visibility-aware refresh. The compatibility workspace action keeps its older bounded response. Keyset cursors retain PostgreSQL microseconds. UUID breaks exact ties. Concurrent edits can change ordering between reads, so refresh to see newly moved rows. Text search uses literal substrings on a limited set of fields. A broad search can still scan the retained table. No full-text service or virtualization was justified at the measured sizes. Paging bounds the rendered elements while keeping native focus, keyboard controls and screen reader status. Search waits 240 ms for typing to settle. Overlap checks wait 300 ms. Obsolete requests are aborted and checked against the active view or scope.

MyChats routes use `?automation=<uuid>`, `?post=<uuid>`, `?case=<uuid>` and `?history=<uuid>`. Share the internal address only with approved operators. It contains no caption, search, account ID, external post ID, credential or personal text. A valid link still requires sign-in, authorization and the current account. The detail endpoint resolves off-page records directly. Deleted and inaccessible resources show an unavailable state. **View on Instagram** is a separate external link. Going back restores the resource or list. Ephemeral searches and unsaved edits do not travel in links.

## Measurements and evidence

Each cell shows baseline → review. Medians of three paired runs on the same host with Chromium 156, Node 24, PGlite and 2,200 bilingual rules, 2,400 contacts, 12,000 events and 2,200 synthetic media entries. Baseline UI and handler are from `013de27` and the new ones are from `54da088`. Both runs used the same final `tests/scale.mjs` and `tests/post-fixture.mjs`. Install dependencies, run `npm run build` and use `CHROMIUM_SANDBOX=1 node --import tsx --test --test-reporter=spec tests/scale.mjs`. Use `PLANS=1` only on the new revision for the index comparison. Copy just the two test files into a separate export of the baseline for comparison.

| View | API calls | Bytes | Rendered rows or options | Main DOM elements | Response ms | First item ms | Settled sample ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Automations | 2 → 2 | 1,348,348 → 8,741 | 2,200 → 24 | 48,428 → 659 | 146 → 93 | 1,108 → 145 | 1,168 → 175 |
| Inbox | 1 → 2 | 1,738,545 → 11,951 | 631 → 24 | 6,988 → 335 | 1,814 → 55 | 2,294 → 93 | 2,386 → 136 |
| Activity | 0 → 1 | 0 → 10,540 | 500 → 24 | 6,872 → 356 | cached → 66 | 435 → 89 | 459 → 125 |
| Recovery | 0 → 1 | 0 → 15,124 | 325 → 24 | 3,926 → 322 | cached → 55 | 401 → 84 | 437 → 116 |
| Editor picker | 1 → 1 | 12,999 → 18,229 | 50 → 20 | 48,577 → 840 | 1,758 → 92 | 1,816 → 117 | 1,839 → 153 |

Response time starts at the browser action and ends at the first data response headers, excluding the password endpoint. The first item is visible, or attached in a closed select. The settled sample includes two frame callbacks, collecting response sizes and DOM counts, and the new Inbox's selected thread. These are browser journey timings, not server execution times. Counts include sign-in on the first row. Activity and Recovery previously reused the large Inbox response. The new Inbox spends one extra call on the selected thread. Picker measurement starts after returning to Automations. Its first response grew by 5,230 bytes for longer excerpts and metadata. This exercise excludes real networks, image transfer, provider quotas, remote Auth, concurrent operators and background refresh.

**Query plans.** The scale script captures actual PostgreSQL statements, runs `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)` and compares the same statements after removing the five new read indexes inside a rolled-back transaction in disposable PGlite. Shared block hits without → with the indexes were identical across the three comparisons.

| Query | Hits | Index retained |
| --- | ---: | --- |
| First rules page | 281 → 124 | `rules_page` |
| Contact snippets | 284 → 102 | `thread_messages_page` |
| Recovery for one post | 835 → 21 | `recovery_post_page` |
| Rules for one post | 121 → 10 | `rules_by_media` |
| Activity with no matching unknown status | 45 → 2 | `activity_status_page` |
| Global Activity | 178 → 178 | Existing `events_recent` |
| Global Recovery | 59 → 59 | Existing `review_by_date` |

Existing indexes sufficed for unfiltered activity and recovery. A single short thread still used 11 hits and common skipped status still used 191. The snippet and rare status queries justified the new indexes. Recheck plans and write cost on representative hosted data before rollout. A zero-hit filter cannot predict the cost of a large matching result.

### Test coverage

- `tests/e2e/instagram.test.mjs` exercises Android Chrome emulation, same-tab consent, expired and mismatched returns, Meta assignment denial, saved identity after reload and a new browser sign-in, and preservation after a denied reconnect.
- `tests/unlock.test.mjs` and `tests/e2e/unlock.test.mjs` cover signed comment and DM events, already following, false then true, unknown, ambiguous delivery, replay, stale revisions, expiry, opt-outs, takeover, simultaneous campaigns, button and plain URL. Local tests inspect payloads and mocked receipts. They do not prove Instagram rendering.
- `tests/posts.test.mjs`, `tests/e2e/catalogue.test.mjs` and `tests/e2e/posts.test.mjs` cover 44 pages of 50, one unowned and one repeated item, 2,198 unique results, a simulated 429, manual retry, keyboard selection of the last post, disabled duplicates, independent activation and pause, and restricted or deleted media. No more than 20 cards render at once. The browser made 44 successful list reads, one throttled attempt and one final detail read.
- `tests/pages.test.mjs` and `tests/e2e/paging.test.mjs` cover equal timestamps, microsecond boundaries, stale account references, operator guards, page navigation, row 101, full detail, login from a shared link, reload and Back. English and Hebrew mobile tests cover widths of 320 and 390 CSS pixels. The new controls support both languages. The existing application shell still contains English labels.
- `tests/history.test.mjs` and `tests/e2e/history.test.mjs` exercise 1,802 unique comments, missing evidence, nested replies, interrupted scans, permission loss, resumption, a late DM receipt and a read-only counter check. No preview writes, unexpected requests or jobs.

### Older Reel history through the dashboard

Run `npm run build` and `CHROMIUM_SANDBOX=1 node --import tsx --test --test-reporter=spec tests/history.test.mjs tests/e2e/older-reel-history.test.mjs`. The browser test signs in through the compiled app, opens a new document at an existing `?post=<uuid>` and chooses **Review comment history → Scan comments → Inspect comments**. The fixture uses the 152nd media item and a pre-existing private reference. No media list is loaded. The app reads the owned Reel directly for the post, pinned history and ownership recheck.

On `f0411af` the scan stopped at 20 comments on page two. The handler rejected the empty page and the client treated any page with no new IDs as a repeated cursor. The fix follows valid, advancing top-level cursors through short, empty and duplicate-only pages. After ten consecutive pages without new IDs it pauses at the next cursor for **Resume**. Repeated cursors, inconsistent duplicate identity or invalid cursor proofs still require a restart. This change covers top-level comments only. Empty reply pages with a continuation still stop the scan. Reloading loses the scan.

The test follows 44 provider pages with 2,003 rows and three duplicates. The app checks 2,000 unique comments in 20 batches of 100 against retained events, independent of the compatibility endpoint's 500-event limit and current dashboard pages. The operator advances to page 100 in the browser.

| Synthetic comment | Expected DM evidence | Separate observation |
| --- | --- | --- |
| 1,981 | Already replied | An accepted receipt from 11 days ago matches the exact account, Reel, sender and comment despite 650 newer account events. The seven-day window has expired. |
| 1,982 | Not evidenced | Receipts for a different account and another post are excluded. A public reply is visible. The DM window has expired. |
| 1,983 and 1,984 | Unknown | The first attempt has uncertain delivery. The second sender has a receipt for another comment on this Reel. Neither establishes fulfillment. |
| 1 | Not evidenced | The comment is recent. Its age and a lack of evidence do not authorize a send. |

The fixture keeps 655 saved events unchanged with the database set to read-only after setup. It checks zero queued or sending events, opened DM windows, provider writes, subscriptions, sends and background jobs. Totals are one matching DM receipt, 1,997 without evidence and two unknown. Provider acceptance does not prove delivery. Visibility, manual replies, deletions and the local 30-day event retention limit prevent any conclusion of definite nonreply. No real Meta access or live delivery was tested.

**Why import differs.** The pinned scan never calls `discover`. The separate **Recovery → Import first page** action can write threads and skipped review events. It verifies ownership among up to 50 recent media items and takes only the first comment response, capped at 100. It filters for identifiable non-owner comments one hour to 30 days old. It does not chase subsequent pages, inspect public replies or establish eligibility. It is unavailable on this older Reel's pinned history page and was never run in this test.

## Release and rollback

No production migration, function update, deployment, Meta settings change, real webhook activation, direct message or bulk recovery is part of this branch. Git deployments are disabled for this review branch in `vercel.json`.

1. With separate release approval, inspect migration history, back up the private schema and rehearse on a disposable copy. Schedule the index builds for a low-write window. They are ordinary index builds with a three-second lock timeout. Stop on a lock failure. Apply only missing migrations, in order.
2. `20261216160000_instagram_follow_unlock.sql` adds gate state and uniqueness constraints. `20261216170000_instagram_unlock_link.sql` adds nullable URL, label and event snapshot fields. `20261216204000_follow_prompt.sql` adds nullable copy with length checks. `20261216210000_post_workspace.sql` adds a private RLS-protected reference table and media index. `20261216212000_operator_pages.sql` adds the four page indexes. `20261217070000_follow_outcomes.sql` adds the nullable C and D fields and a partial index for accepted request history. A null value means reuse A or B. Existing rules need no data backfill or activation change. Keep older editors away from rules with custom C and D until the matching client is deployed.
3. Deploy the matching function before the dashboard. Keep gated rules paused and all three follow flags unset. Check operator login, OAuth return, workspace reads, individual details, and read-only preview before considering a pilot. Validate the app registrations and grants separately.
4. For rollback, first pause every gated rule and verify no gated work is queued or in flight. Preserve receipts and reconcile ambiguous sends manually. Clear pilot settings. Old code can interpret a gated rule as an unconditional reply. Keep such rules inaccessible to older editors and workers. Prefer reverting only the UI to a compatible version and keeping the gate-aware function until those records are safely archived. Leave additive columns, private references and uniqueness protections in place. Removing fields or restoring data requires separate review.

## Live checks still required

- [ ] Sign in to the real workspace afresh and verify **Channels → Instagram → @ela.maayan → Connected** after reload and again in another authenticated browser. Confirm a single intended account, current grants and access to an older owned Reel. Check that ownership and media fields are actually returned. Stop if Meta rejects assignment or omits required fields.
- [ ] Obtain separate approval for controlled testing with two consenting testers, one follower and one non-follower. Confirm signed inbound events on the exact saved Unified Login grant and explicit true and false responses. A missing or unsupported field must leave activation blocked.
- [ ] Follow the [controlled pilot checklist](follow-to-unlock.md#review-and-controlled-proof). Prove typed replies first, then first-message Quick Reply support, recheck, mobile website button rendering, destination and receipts independently. Instagram web requires the plain URL choice. Keep real sends and bulk recovery disabled pending approval. No simulated pass substitutes for live proof.
