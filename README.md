# MyChats

[Open the private dashboard](https://mychats-psi.vercel.app) · [Manychat workflow map](docs/product.md) · [Implementation plan](docs/implementation.md) · [Connection guide](docs/setup.md)

MyChats manages automated replies for El Hamaayan. A rule connects an inbound event to one operator-written private message. The project has no dependency on Manychat and never creates posts.

| Channel | Supported triggers | Delivery requirement |
| --- | --- | --- |
| Instagram professional | Post or Reel comment, direct message | Instagram Login, message and comment grants, subscribed public account |
| Facebook Page | Messenger DM | Page access token and subscribed Page |
| TikTok in Israel | Incoming DM | Approved TikTok for Business app and Business Messaging access |

## First run

1. Open **First time here? Set up your login**. Use the approved email address and choose a password. Confirm your email, then sign in. Never paste provider secrets into GitHub.
2. In **Channels**, select Instagram, register the callback and complete authorization using the [connection guide](docs/setup.md). Connection alone does not enable sends.
3. Open **Automations → New automation**. Select the account, trigger and media. Add keywords, exclusions and a private reply. Check matches on the right and save.
4. Review the exact scope and enable the switch only when ready to send real replies. Saving an edit turns the rule off again. Use **Recovery** to review missed requests and scan a recent Instagram post without sending. Check **Activity** for provider acceptance and **Inbox** for human takeover. An accepted API call is not proof of delivery.

This is a first release. Instagram comment-to-DM and three DM adapters are implemented. Real delivery depends on account grants and a live test for each provider. No drag-and-drop flow graph, public reply action, AI writer, follower campaign, bulk sends or Page comment automation is included.

## Development

Use Node 24 or newer and the committed npm lockfile.

```sh
npm ci
npm test
npm run check:edge
npm run build
npm run start
```

The browser build is a React and Vite client. The production API accepts browser requests from the registered origin only. A local preview can render login. For an isolated development workspace deploy the schema and function to a separate Supabase project and update the endpoint, browser origin, redirect URL and CSP together. Do not relax production CORS or point test credentials at real accounts.

- [app](app) contains dashboard, inbox, account settings and the editor.
- [supabase/functions/mychats](supabase/functions/mychats) contains the Edge Function, provider adapters and shared matching engine.
- [supabase/migrations](supabase/migrations) holds the private schema and scheduled jobs. [tests](tests) includes an isolated Postgres pipeline using fake transport. The database test opens a loopback socket.
- A push to main deploys the frontend via Vercel. The Supabase schema and Edge Function have a separate release process. Review migration history before applying any pending file. Never rerun an already-applied migration.

## Operational scope

All approved operators have the same privileges. The dashboard shows the latest 200 threads and 500 events. Sessions are tab-scoped and require a fresh login after access token expiry. Supabase owns the database, Auth, encrypted Vault records and background jobs. Vercel serves static assets without provider or database secrets. The endpoint and OAuth redirect are public identifiers.
