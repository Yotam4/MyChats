# Implementation plan · MyChats for El Hamaayan

Start with the [workflow map](product.md). The goal is the shortest route from a published Reel to a verified private reply, followed by everyday inbox work. This is a delivery plan. Consult the [README](../README.md) for current status.

## Architecture

```mermaid
flowchart LR
  A[Operator] --> B[Vercel · React dashboard]
  B -->|Authenticated requests| C[Supabase Edge Function]
  C --> D[Supabase Auth]
  C --> E[(Private Postgres schema)]
  E --- V[Vault]
  P[Instagram / Pages / TikTok] -->|Signed webhook| C
  C -->|Persist before ACK| E
  E -->|Scheduled recovery| C
  C -->|Approved send| P
  P -->|OAuth code| B
```

Serve a static Vite app from Vercel. The production origin is the registered OAuth redirect. An authenticated call exchanges the one-use code in Supabase. The Edge Function owns authentication checks, account credentials, inbound webhooks and dispatch. The browser has no database credentials. This removes the need to copy server keys between platforms. Private Postgres tables, a small durable outbox and a scheduled recovery job are sufficient for one app. Revisit a dedicated queue when sustained backlogs justify one.

## Delivery sequence

| Order | Work and dependencies | Evidence required to advance |
| --- | --- | --- |
| 0. Access | Start Meta verification, Instagram comment permission review, Page messaging review and TikTok security review in parallel. Identify each owning account, callback, responsible operator and any previous automation service. | Production projects identified, contact and deletion paths ready, no change to existing routing until cutover. |
| 1. Foundation | Migrate Supabase, restrict schema, set administrator allowlist, connect Auth, store provider credentials in Vault, establish a production origin. | Unauthorized and unconfirmed accounts denied. No server secrets in Vercel bundles or Git. |
| 2. Instagram | Add [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started), [webhook verification and subscription](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup), media selection, comment and DM parsing, draft editor, matching, preview and one [private reply](https://developers.facebook.com/documentation/instagram-platform/private-replies). | Real owned media appears. Negative case sends nothing. Matching non-role comment receives one DM. Duplicate delivery has one outcome. A link click leaves manual reply locked. |
| 3. Operations | Expose message history, delivery state, opt-out, pause, manual reply, disconnect and token renewal. Add bounded background processing, recovery, expiry and retention. | An operator can trace a miss and hand off before another reply. No retry of an uncertain send. Revocation prevents dispatch. |
| 4. Other channels | Use [Page access](https://developers.facebook.com/documentation/business-messaging/messenger-platform/get-started) and [subscriptions](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks) for Messenger. Add [TikTok grant](https://business-api.tiktok.com/portal/docs/authorization/v1.3), [refresh](https://business-api.tiktok.com/portal/docs/business-messaging-api-authentication/v1.3), [events](https://business-api.tiktok.com/portal/docs/subscribe-to-business-messaging-webhook-events-via-webhooks-api/v1.3), [verification](https://business-api.tiktok.com/portal/docs/webhook-verification/v1.3) and [send](https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3). | Independent inbound text and reply from a non-admin on each granted channel, verified signature rejection and opt-out. No TikTok comment option in Israel. |
| 5. Pilot | Pick one Reel and a low-volume DM intent. Disable overlapping native or Manychat responses. Observe misses, duplicate deliveries, response lag and token health. | Review at least 20 eligible interactions individually, with no duplicate, unintended or prohibited sends. Expand only after checking account limits. |
| 6. Expansion | Add Page feed subscriptions and [private replies](https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies), public replies with a separate approval switch, story-specific rules, assignment, reports, version history and eventually branching. | Prioritize from unmatched events and operator workload. Recheck permissions and write fixtures for each new trigger. |

## Engineering contracts

- Scope identities by provider, owned account and participant. Store all external IDs as strings. Keep original text for operators and normalize Unicode, case, marks and spacing for matching. Test Hebrew punctuation and English words inside longer words.
- Consume only signed, recognized inbound events. Record the provider event key once. Match the highest-priority eligible active rule. Specific media outranks an all-media rule. Exclusions win within a rule. An explicit stop command, takeover or disabled rule wins over any keyword.
- Commit the inbox item and reply intent atomically. Claim queued work once. Recheck ownership, consent, paused state, quota and window at dispatch. A crash before dispatch leaves recoverable queued work. A crash during an external call can have an unknown outcome. Surface that state for reconciliation and never blindly resend.
- Use a strict 24-hour ordinary DM deadline on Meta with no marketing or human-agent exceptions. A comment grants only its own single private reply. Apply a shorter internal delivery lifetime than the provider maximum. Constrain TikTok replies to the user-initiated conversation and a conservative 48-hour quota. Respect provider throttling.
- Keep the API behind validated Auth sessions and an operator allowlist. Use a dedicated private schema, explicit grants, RLS, parameterized SQL and encrypted secrets. Do not log bodies, tokens, codes or app secrets. Constrain OAuth origins, bind state to the initiating session and expire it. Limit history and document erasure.
- For each release run type checks, matcher and provider fixtures, database tests, production build, authenticated and anonymous smoke checks and desktop/mobile walkthroughs. Provider approval and an actual delivery test are distinct gates.

## Operating and rollback

Disconnecting must stop delivery, remove local credentials for that link and prevent a future account from inheriting active rules. For a bad rule pause it, compare affected event IDs against the provider inbox and inspect uncertain attempts. For a bad deployment disable all sends first, revert the frontend and Edge Function to compatible versions and use a forward migration for data repairs. Take a backup before destructive changes. A Vercel rollback alone cannot stop a Supabase worker.

Monitor webhook rejection rates, queue age, failures, token expiry, opt-outs and data growth. During the pilot investigate queued events older than five minutes and any uncertain delivery. Budget against actual Vercel traffic, Supabase database size, function calls and network egress. Review paid plan requirements before expanding.

Technical references include [Supabase Edge database access](https://supabase.com/docs/guides/functions/connect-to-postgres), [API security](https://supabase.com/docs/guides/api/securing-your-api), [Vault](https://supabase.com/docs/guides/database/vault), [Cron](https://supabase.com/docs/guides/cron/quickstart), [background work](https://supabase.com/docs/guides/functions/background-tasks) and [Vercel Git deployment](https://vercel.com/docs/git).

## Recovery delivery plan

The timer that drains pending messages and the operator's Recovery screen serve different purposes. The former handles service interruptions. The latter examines possible missed requests. A history scan must never call the delivery worker.

| Increment | Design | Release test |
| --- | --- | --- |
| Available now | Read a bounded page of comments for an owned media ID. Insert skipped events with original timestamps, enforce a unique provider event per thread and show scan coverage. Save a review decision and note separately from transport state. | Scan the same fixture twice and preserve its review status, event count and empty DM window. Check that neither scan contacted the send endpoint. |
| More history | Record cursor, account, media, date range, source and gaps in a scan table. Add resumable pages, a job lease and provider-specific quota handling. Read authorized conversation history only where supported. | A failed page is visibly incomplete. Resuming an interrupted import produces the same cases as a clean import. |
| Fulfillment | Introduce campaign destinations, asset versions, an evidence log and an operator assignment per request. Group repeated requests by verified channel identity, asset and campaign. | Separate requests for different assets survive grouping. An answer from another service marks the case for reconciliation. |
| Approved actions | Freeze draft text, destination, eligibility snapshot and estimated charges. Separate manual tasks from bulk-eligible cases. Invalidate pending items when an operator replies, a person opts out, the deadline passes or the cost threshold is reached. | Dry runs send nothing. Cancel halfway and resume without duplicating completed actions. A human-only response cannot enter the automation queue. |

Before expanding past the first increment, validate real provider coverage and review the first missed cases with an operator. Avoid a bulk resend feature until the reconciliation checks can reliably detect prior fulfillment.
