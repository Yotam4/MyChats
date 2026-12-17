# MyChats

[Open the private dashboard](https://mychats-psi.vercel.app) · [Manychat workflow map](docs/product.md) · [Implementation plan](docs/implementation.md) · [Connection guide](docs/setup.md)

MyChats manages automated replies for El Hamaayan. A rule connects an inbound event to one operator-written private message. The project has no dependency on Manychat and never creates posts.

| Channel | Supported triggers | Delivery requirement |
| --- | --- | --- |
| Instagram professional | Post or Reel comment, direct message | Meta Unified Login, an Instagram-compatible configuration, a professional account and approved message and comment grants |
| Facebook Page | Messenger DM | Page access token and subscribed Page |
| TikTok in Israel | Incoming DM | Approved TikTok for Business app and Business Messaging access |

## Interface

See the [before and after editor](docs/editor-comparison.png). The [ManyChat trigger flow](https://mobbin.com/flows/d553aa32-0b01-48c9-813f-dbb72f03b2aa?tab=screens&utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) informed the trigger choices and side-by-side reply preview. [Channel settings](https://mobbin.com/screens/92dc2e01-21ec-441d-a87d-bd23b3c2eaf1?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) and the [inbox](https://mobbin.com/screens/fabe9c7f-1d2e-4e15-9d1d-aba47c29e07e?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) informed the selected account panel, conversation previews and channel filter. All screenshots of MyChats use synthetic data.

## First run

1. Open **First time here? Set up your login**. Use the approved email address and choose a password. Confirm your email, then sign in. Never paste provider secrets into GitHub.
2. In **Channels**, select Instagram, register Meta Unified Login, verify the webhook and choose **Continue with Meta** using the [connection guide](docs/setup.md). Connection alone does not enable sends.
3. Open **Automations → New automation**. Select the account, trigger and media. Add keywords, exclusions and a private reply. Check matches on the right and save.
4. Review the exact scope and choose **Go live** only when ready to send real replies. Editing a live automation saves a draft: the live version keeps replying until you **Publish changes**. Turning an automation off cancels its queued replies. Use **Recovery** to review missed requests, and **Catch up on a post** to answer comments missed during an outage: MyChats reads every comment, skips anyone who already got a reply (from MyChats, ManyChat, by hand or publicly), shows who would get what, and sends only when you confirm. Comments older than 7 days can get a public reply inviting a DM. Check **Activity** for provider acceptance and **Inbox** for human takeover. An accepted API call is not proof of delivery.

This is a first release. Instagram comment-to-DM and three DM adapters are implemented. Real delivery depends on account grants and a live test for each provider. No drag-and-drop flow graph, AI writer, follower campaign or Page comment automation is included. Public replies and bulk sends exist only in catch-up, after you confirm.

## Development

Use Node 24 or newer and the committed npm lockfile.

```sh
npm ci
npx playwright install --with-deps chromium
npm run verify
npm run start
```

**Verification** runs the matching and database tests, Edge Function type check, production build and Chromium journeys. The browser uses an installed Chromium at `/usr/bin/chromium`, an explicit `CHROMIUM_PATH` or Playwright's bundled Chromium. The suite intercepts app traffic, runs the real handler against an ephemeral database and mocks Auth and provider consent, signing, media, subscriptions and delivery. The mock Vault is a local test table. No live messages, credentials or accounts are needed.

- `npm run test:e2e` rebuilds and runs the browser suite alone.
- `npm run benchmark` compares the workspace queries with and without the latest indexes using 20,000 synthetic events, 2,000 conversations and 40 rules. It checks result equality and prints medians of five warm runs. Local timings vary by machine.
- `npm run check:redirect` is a separate hosted Auth check for the production [URL settings](docs/setup.md). It does not send email.

The browser build is a React and Vite client. The production API accepts browser requests from the registered origin only. A local preview can render login. For an isolated development workspace deploy the schema and function to a separate Supabase project and update the endpoint, browser origin, redirect URL and CSP together. Do not relax production CORS or point test credentials at real accounts.

- [app](app) contains dashboard, inbox, account settings and the editor.
- [supabase/functions/mychats](supabase/functions/mychats) contains the Edge Function, provider adapters and shared matching engine.
- [supabase/migrations](supabase/migrations) holds the private schema and scheduled jobs. [tests](tests) includes an isolated Postgres pipeline using fake transport. The database test opens a loopback socket.
- A push to main deploys the frontend via Vercel. The Supabase schema and Edge Function have a separate release process. Review migration history before applying any pending file. Never rerun an already-applied migration.

## Operational scope

All approved operators have the same privileges. Automations and Channels skip message history on refresh. The other views load the latest 500 captured events and the 200 most recently updated conversations plus any contacts needed to display those events. You stay signed in until you sign out, in every tab: the browser keeps the Supabase refresh token in `localStorage` and swaps it for a new access token when one expires (keep Supabase Auth's session time-box and inactivity timeout off, or sign-in will end at that limit). A refresh still runs the operator check, so removing someone from `mychats.operators` signs them out. Supabase owns the database, Auth, encrypted Vault records and background jobs. Vercel serves static assets without provider or database secrets. The endpoint and OAuth redirect are public identifiers.
