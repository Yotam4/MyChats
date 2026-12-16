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

