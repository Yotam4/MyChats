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
4. Review the exact scope and enable the switch only when ready to send real replies. Saving an edit turns the rule off again. Use **Recovery** to review missed requests and scan a recent Instagram post without sending. Check **Activity** for provider acceptance and **Inbox** for human takeover. An accepted API call is not proof of delivery.

This review adds a [post workspace](docs/post-workspace.md) and an optional [follow check](docs/follow-to-unlock.md) for Instagram comments on @ela.maayan. Open **Automations → Browse posts** to find an older Reel, inspect its rules or preview comment history. Verification and website buttons require separate approval on the saved grant. All rules start paused. The existing DM adapters are unchanged in scope. Real delivery depends on account grants and a live test for each provider. No bulk recovery, public reply, Page comment or outbound follower campaign is included.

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
- After building, `PLANS=1 node --import tsx --test tests/scale.mjs` measures the current signed-in browser and the SQL it actually issues. See [results and limitations](docs/post-workspace.md). The older `npm run benchmark` exercises the compatibility endpoint with 20,000 synthetic events, 2,000 conversations and 40 rules.
- `npm run check:redirect` is a separate hosted Auth check for the production [URL settings](docs/setup.md). It does not send email.

The browser build is a React and Vite client. The production API accepts browser requests from the registered origin only. A local preview can render login. For an isolated development workspace deploy the schema and function to a separate Supabase project and update the endpoint, browser origin, redirect URL and CSP together. Do not relax production CORS or point test credentials at real accounts.

- [app](app) contains dashboard, inbox, account settings and the editor.
- [supabase/functions/mychats](supabase/functions/mychats) contains the Edge Function, provider adapters and shared matching engine.
- [supabase/migrations](supabase/migrations) holds the private schema and scheduled jobs. [tests](tests) includes an isolated Postgres pipeline using fake transport. The database test opens a loopback socket.
- A push to main deploys the frontend via Vercel. The Supabase schema and Edge Function have a separate release process. Review migration history before applying any pending file. Never rerun an already-applied migration.

## Operational scope

All approved operators have the same privileges. Automations and Channels skip message history on refresh. Dashboard lists load up to 24 items at a time. Inbox loads the selected conversation separately. Shared MyChats links require operator sign-in and check the current account on the server. Sessions are tab-scoped and require a fresh login after access token expiry. Supabase owns the database, Auth, encrypted Vault records and background jobs. Vercel serves static assets without provider or database secrets. The endpoint and OAuth redirect are public identifiers.
