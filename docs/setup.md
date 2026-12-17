# Connect the production workspace

Open [MyChats](https://mychats-psi.vercel.app) and choose **First time here? Set up your login**. Enter the approved email and a new password. Complete email confirmation if requested and return to the dashboard to sign in. Only members listed in the private operator table can use the API. Do not send credentials to a teammate or commit them to this repo.

Set **Site URL** to `https://mychats-psi.vercel.app` in [Authentication → URL Configuration](https://supabase.com/dashboard/project/dvjqnqmxkwhqnqtoihkd/auth/url-configuration). Add `https://mychats-psi.vercel.app/` and `https://mychats-psi.vercel.app/reset-password` as exact **Redirect URLs** and save. Run `npm run check:redirect` to check the default, signup and password reset destinations with synthetic expired links. This checks hosted routing without sending email. Supabase can replace a requested redirect with its configured default. Changing a Vercel environment variable has no effect on that choice.

Enable email confirmation and add the intended lowercase email in `mychats.operators` with a privileged SQL session. Supabase's [default email service](https://supabase.com/docs/guides/auth/auth-smtp) is limited to team addresses and rate limited. Use custom SMTP for additional addresses. If an earlier confirmation redirected to localhost, try signing in on the production site. The verification may already have succeeded. If it expired, request a fresh confirmation from the sign-in form. MyChats clears returned tokens and requires password login. Revoke access by removing the operator record and revoking their Auth sessions.

## Recover an existing login

Choose **Forgot password?** on the sign-in page. Use the confirmed workspace email and open the newest Supabase email in the same browser profile. Enter and confirm a new password of at least 12 characters, then sign in normally. Keep the link private. If a link opens in a mail app's embedded browser, request another from your usual browser and open it there. No one needs to share a password or a code.

The server checks the hosted recovery redirect before requesting an email for a confirmed operator. If the redirect still falls back to localhost, it blocks the request until the URL settings above are fixed. Supabase binds the single-use code to the browser's PKCE verifier. MyChats checks the recovery session and current operator membership, uses the Supabase Auth user API and signs out the temporary session. The reset page discards URL fragments and never signs the user into the workspace.

## Register callback addresses

The owner has to grant access to real accounts. Ordinary profile links alone cannot authorize reading or sending DMs. Callback URLs are public, credentials are private.

| Setting | Exact address |
| --- | --- |
| OAuth return for all channels, including trailing slash | `https://mychats-psi.vercel.app/` |
| Instagram webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/instagram` |
| Facebook Page webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/facebook` |
| TikTok webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/tiktok` |

### Instagram via Meta Unified Login

New Instagram registrations use [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started), based on Facebook Login for Business. A linked Facebook Page is optional. Use a public professional Instagram account, a Meta business portfolio that owns the app and an app administrator. Leave all automations off during onboarding.

This deployment accepts only [@ela.maayan](https://www.instagram.com/ela.maayan/). **Channels → Instagram** shows the allowed profile before sign-in. There is no handle to enter. Check the Instagram username in Meta even if the portfolio display name looks similar.

1. In [Meta for Developers](https://developers.facebook.com/apps/), open **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**. In **Permissions and features** enable only the three [permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions) listed below. Meta may show a shared permission in another use case on the same app. Check the configuration preview before saving. No Messenger, Page, advertising, publishing, insights or business management grant is needed by this integration.
2. Use **Configure your app** and select or create a configuration marked **Instagram Login Compatible**. Edit the default configuration before accepting it. For a manual configuration select General, System-user access token (SUAT), 60 days and Instagram accounts only. Remove any ad account, advertising and publishing options. If the permissions are absent, add them under the Instagram use case first. If the resulting configuration lacks the compatibility label, return to the Unified Login setup to create or edit it.
3. Set **Redirect URL** to `https://mychats-psi.vercel.app/` including the slash. Save it as a valid OAuth redirect URI in the business login settings if prompted. The app domain is `mychats-psi.vercel.app`. Note the numeric configuration ID shown in the configuration or the login URL's `config_id`.
4. Open **MyChats → Channels → Instagram → Set up Instagram**. Use the Meta app ID, Meta app secret from **App settings → Basic**, and configuration ID. Copy the generated verification token privately before saving. Never send or commit secrets. Saving puts the registration in Supabase Vault. Replacing a registration requires fresh webhook verification.
5. In the Unified Login tab open **Configure webhooks**. Use the Instagram webhook URL above and the copied verification token. Verify and save the Instagram object and subscribe only to `comments` and `messages`. The GET challenge checks the verification token. In MyChats, choose **Check verification** to refresh the callback status. **Continue with Meta** becomes available after verification. Reopening Developer settings shows a new token that becomes valid only after saving that form. POST bodies are verified against the Meta app secret via `X-Hub-Signature-256`. A signed sample for a different account can update the signature timestamp without entering the inbox.
6. In development, use a real professional account invited as an **Instagram Tester** if required. Accept the invitation under **Instagram → Settings → Website permissions → Apps and websites → Tester Invites**. Use an app-role login. In MyChats click **Continue with Meta**, choose Instagram or Facebook at Meta's dialog, then choose the intended portfolio and share only **@ela.maayan**. Complete the flow in the same tab within ten minutes. MyChats does not need a manually generated access token.
7. Check the returned handle and callback status. Use a Meta dashboard sample for a controlled check. Look for **Signed webhook** and separately a matched inbound event from the authorized account. Do not enable sending or change conversation routing as part of setup. Production delivery is a separate decision. Meta's [webhook guide](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup) requires a Live app for user notifications and Advanced Access for comment notifications. Check business verification and [App Review](https://developers.facebook.com/documentation/instagram-platform/app-review) before production.

| Permission | Purpose |
| --- | --- |
| `instagram_basic` | Find the assigned professional account, profile and media |
| `instagram_manage_comments` | Receive comment notifications and read comments |
| `instagram_manage_messages` | Receive DMs and send authorized private replies |

**Check the callback before consent**

After step 5, use Meta's webhook test for the Instagram object. Refresh **Channels → Instagram** and check **Callback verified** and a recent **Signed webhook** time. The channel should still be waiting for login with no inbound events. This verifies the challenge and signature. Account assignment and permissions can be confirmed only after consent.

**Troubleshooting a failed return**

If the workspace read fails after authorization, choose **Reload workspace**. This reads the saved accounts again without repeating the one-time token exchange. If Meta did not confirm the webhook subscription, check the callback, messages and comments permissions before reconnecting. A failed reconnect preserves the previous saved grant.

Meta's consent screen can finish before MyChats has the information required to save a connection. A Meta error number alone cannot identify the failing request. Check the step shown in MyChats before trying again.

On Android, open MyChats directly in Chrome and start under **Channels → Instagram**. If the return opens in another browser with no pending login, sign in there and start a new connection. Never copy a return URL between browsers. Each login works once in the initiating tab for ten minutes.

**Developer settings saved** confirms registration. The replacement form opens blank to protect the stored values. Close it to keep the current registration and verified callback. Only **Replace configuration** changes the registration and requires webhook verification again. Complete **Continue with Meta** to connect the account.

If MyChats shows **Meta 100** with a portfolio and an `instagram_basic` access warning, the code exchange worked. Meta refused the assigned account lookup before profile verification, subscription or saving. Check the configuration and account access below before starting another login. Keep the verified webhook and existing app registration. If Meta returned no matching profile or multiple profiles, select only @ela.maayan in the owning portfolio. The tab remembers only a fixed category for these errors or an expired attempt. Refreshing the page restores the notice. Dismissing it, starting a new attempt or signing out clears it.

To verify a successful connection, reload **MyChats**, reopen **Channels → Instagram** and check that **@ela.maayan** still shows **Connected**. A verified webhook alone does not confirm a connected account. No test message is needed.

| Step | Check |
| --- | --- |
| Code exchange | Use the Meta app ID and matching secret. Check the exact OAuth redirect, including its trailing slash. Start a new login instead of reloading the return page. |
| Portfolio lookup | Check the Instagram-compatible system-user configuration and the selected business portfolio. |
| Instagram assignment lookup | Check that the selected Unified Login configuration uses a compatible system-user token and includes `instagram_basic`. Confirm the owning portfolio shared only the intended Instagram asset. |
| Instagram profile lookup | Meta returned one assigned ID. Check access to that professional profile and the `instagram_basic` grant. The returned ID and username must match. |
| Webhook subscription | Verify the Instagram callback, field selections and their permissions. A successful GET challenge confirms the callback only. |

**If Meta rejects the assignment lookup**

1. In **API setup with Unified login → Configure your app**, inspect the selected configuration preview. Check the configuration ID against the Login URL, the **Instagram Login Compatible** label, system-user token type, Instagram asset and `instagram_basic`. The intended automation also uses `instagram_manage_comments` and `instagram_manage_messages`. Leave Page, ad and business-management permissions alone.
2. For development testing, check the signing-in person's app role and full control of the business portfolio, separately from access to the Instagram account. Check whether the brand account's Instagram Tester invite was accepted. No manually generated token is needed. Under **Business Settings → Integrations → Connected apps**, inspect the existing grant if visible. Leave it in place.
3. Compare the portfolio that owns the app with the one selected during consent. [Facebook Login for Business](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business) describes separate portfolios for app and client businesses, while the [Instagram guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started) also describes testing your own account. If these roles overlap, confirm eligibility with Meta before moving assets or changing ownership.
4. If everything matches, use [Meta’s support checklist](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/eligibility-and-troubleshooting) with the app and configuration IDs, login method, stage, time and error number. Keep provider payloads, login URLs, credentials and personal information out of support reports.

The function emits `instagram_login_failed` with a fixed stage, HTTP status, numeric Meta code and subcode when available. For failed assignment and profile requests, `category`, `permission_mentions` and `access_mentions` are selected from local lists. These indicate terms mentioned in the error. They cannot establish which permissions were granted. Empty lists mean no recognized terms. On an assignment rejection, `portfolio` reports whether the parallel request returned a client business ID, omitted it or failed, without recording the ID. Failed attempts leave the stored account and token unchanged.

**How the account is checked**

The dialog uses `config_id` with a one-use session-bound state and no inline scope list. The server exchanges the code at `graph.facebook.com/v27.0/oauth/access_token`. The [business integration system-user token](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) resolves `/me?fields=client_business_id` and `/me/assigned_instagram_accounts` in parallel.

[Meta’s getting started guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started) shows a combined request for ID and username. MyChats follows [step 7 of the migration guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide) to request the assigned IDs without field expansion. For exactly one ID, MyChats reads [the IG User](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user) at `/{id}?fields=id,username` with the same token and `instagram_basic`. The profile ID must equal the assigned ID. The returned Instagram ID is used for `/{id}/subscribed_apps`, media and messages. On success, MyChats stores the portfolio ID, configuration ID and Instagram ID alongside the token in Vault.

MyChats rejects missing, ambiguous, paginated or switched account grants. Both login paths check the provider's username against the workspace handle, ignoring letter case only, before subscribing or storing a token. A rejected login consumes its one-use state. Start a new login to retry. For a separate deployment, set `instagramHandle` alongside `origin` in `supabase/functions/mychats/providers.ts` and deploy both the frontend and the function.

Reconnect by the earlier of the provider expiry and MyChats' 60-day limit. Automatic system-user token management would require broader access. Revocation errors flag the account for reconnection. Existing legacy Instagram Login registrations retain their original provider and refresh path until disconnected and replaced.

### Check whether an Instagram contact follows @ela.maayan

This Inbox badge is read-only. The separate [follow-to-unlock review](follow-to-unlock.md) describes the optional comment automation, its independent activation locks and the remaining live checks.

Open **Inbox**, select the Instagram conversation and read the badge below the contact name. The badge uses the browser language. Use **Refresh follow status** to check again. The selected conversation also checks again when the Inbox receives a new inbound DM. An ordinary refresh with no new DM does not poll Meta.

| Meta result | English | Hebrew |
| --- | --- | --- |
| Boolean true | Follows | עוקב |
| Boolean false | Does not follow | לא עוקב |
| No eligible DM, missing field, denied access or error | Could not verify | לא ניתן לאמת |

The operator-only `instagram-follow` action accepts a thread UUID. The server resolves the sender from that thread, checks the active Unified Login assignment, and requires a retained inbound DM from a verified webhook. A public comment, an imported comment or a private reply sent by the business cannot qualify a contact. Stopped contacts are excluded. The result stays in the open conversation. It never enables a rule, gates a link, queues a job or sends a message.

**What still needs live verification**

Meta's [User Profile API](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/user-profile) describes consent, the sender's Instagram-scoped ID and `is_user_follow_business`. Its example uses a Page token. The [Unified Login authentication guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) and [migration guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide) document the business integration system-user token and Graph host for messaging. They do not explicitly confirm this particular field for that token. The mock tests verify MyChats sends a bearer-authenticated GET for just this field on the sender node at `graph.facebook.com`. Live support remains unconfirmed. There is no Page token fallback.

1. After review and release, sign in and confirm **Channels → Instagram** shows **@ela.maayan** connected after reload. Verify the saved account matches the intended professional account privately. Check that messaging is enabled and all reply automations are off.
2. Use two consenting test accounts eligible for the app's access mode. Confirm in Instagram that one follows the business and the other does not. Have each send one new ordinary DM to the business. Do not reply from MyChats.
3. Refresh **Inbox** and select each conversation. Expect **Follows** for the first and **Does not follow** for the second. Use the badge refresh button on each. A fresh public-comment-only contact must remain **Could not verify**.
4. If either DM still shows **Could not verify**, confirm inbound receipt and Unified Login access to the field before proceeding. Record only the time and outcome. Keep identifiers, payloads, credentials and private messages out of logs. Leave link gating off.

### Facebook Page

1. In Meta add Messenger and Facebook Login for the relevant Page. Register the OAuth return URL. The connecting person needs to manage the Page and have the messaging and subscription tasks.
2. Request `pages_show_list`, `pages_manage_metadata` and `pages_messaging`. Obtain the required advanced access for non-role users. Configure the Facebook app ID, secret and numeric Page ID in **Channels**. Save before verifying the Page callback with the generated verification token.
3. Subscribe to Page `messages`, connect the Page, verify conversation routing and test a user-initiated Messenger conversation. This release does not subscribe to Page feed comments.

### TikTok, Israel

1. Use a dedicated [TikTok API for Business app](https://business-api.tiktok.com/portal/). Register for TikTok account authorization, add an app logo, configure the exact return URL and complete the [Business Messaging review](https://business-api.tiktok.com/portal/docs/access-to-business-messaging-api/v1.3). An ordinary Login Kit grant is insufficient. Check DM privacy settings. Requests that need manual acceptance may have no webhook until accepted.
2. Enable message read and send permissions. Copy the **TikTok account holder authorization URL** from My Apps. Use the provider's client ID and client secret for token exchange and app ID and app secret for the developer webhook. Check the [signature key](https://business-api.tiktok.com/portal/docs/webhook-verification/v1.3). Enter them once in **Channels → TikTok → Set up TikTok**, then choose **Continue with TikTok** and authorize the account.
3. Connecting configures the developer app's `DIRECT_MESSAGE` webhook. That callback applies across the developer app. Do not repurpose a shared provider app serving another system. Confirm an inbound text DM and the response in the native app. [Comment-to-Message availability](https://business-api.tiktok.com/portal/docs/enable-or-disable-comment-to-message-for-a-business-account/v1.3) excludes Israel.

## After initial registration

In **Channels**, select the platform and click **Continue with Meta** for Instagram, **Continue with TikTok** or **Continue with Facebook**. Sign in on the provider's page and grant access. The return must open in the same tab within ten minutes. A successful return stores the account token in Vault, subscribes to the relevant events and shows the connected account. MyChats checks Meta's webhook verification or observed events before enabling sends. The connection screen keeps the developer registration and provider login separate. The provider still controls app review and account eligibility.

Click **Create automation** to start with that channel. Choose a post from the list or thumbnails when Instagram supplies one. Check the selected audience and preview at least one positive and one negative example in **Test this rule**. Exclusions, matching mode and priority are under **Matching options**. Enabling is a separate decision after saving.

## What operators control

- The highest-priority matching rule for that account and trigger wins, with media-specific rules first. Equal priority falls back to the stable rule ID. Exact and whole-phrase matching normalize punctuation, case and marks. Exclusions are checked per rule. Use distinct rules for different languages.
- The engine accepts a matching comment once per sender and post over retained history, with a single private reply. Only a new eligible inbound DM permits manual follow-up. Ordinary Meta sends stop before 24 hours. TikTok uses a conservative ceiling of 10 sends per thread in a rolling 48 hours and a fresh inbound DM within that window.
- Exact DM commands include `STOP` or `הסר` to opt out, `START` or `הרשמה` to opt back in and `HUMAN` or `נציג` for human takeover. No automated response goes out for a command. Manual mode remains until resumed. Newly queued sends are checked before dispatch. A request already in flight cannot be recalled.
- **Activity** reports inbound events, unmatched or blocked reasons, provider acceptance and failures. An unknown result requires manual reconciliation in the native inbox. Automatic delivery stops for stale events older than one hour. Recovery runs every five minutes for queued work, with periodic refresh where supported. It does not resend an uncertain request.
- **Disconnect** pauses that channel's rules and deletes the account token. The developer registration stays in Vault for the next login. To delete it, use **Developer settings → Remove developer settings** after disconnecting. Also revoke consent in the provider UI. Application events expire after 30 days. Inactive threads expire after 31 days except for opt-out records. Use the inbox erase action for a verified deletion request. It removes the associated local preferences too. Backups and the social platforms have independent retention policies.

## Deployment checks

Vercel builds from GitHub with `vercel.json`. The backend uses hosted Edge Function secrets supplied by Supabase. The function handles verification internally because public OAuth-related operations and signed provider notifications share a gateway. Only the production browser origin is enabled. Supabase Auth and allowlist checks protect operator operations. The service validates webhook HMACs on the original body. Cron authenticates against a separate secret stored in Vault.

Deploy database changes before compatible Edge Function updates. Use the repository's pinned CLI and check `supabase --help` and the target project before hosted operations. The function directory includes its own Deno import map. Compare the migration history against the actual project by migration name before a CLI push if SQL was previously applied through the connector.

For smoke testing, check that an anonymous POST to the workspace route returns 401, an unconfigured or unsigned webhook is rejected and no channels or rules are enabled automatically. A production delivery test requires real consent and review. Always distinguish a verified callback from an actual received event.

### Owner consent verification

Keep all rules off. Record each check as pass, pending or failed with UTC time and an opaque trace ID only. Never share tokens, callback URLs with parameters, screenshots of conversations, account IDs or message text.

1. Confirm the tester invitation is accepted for **@ela.maayan** before owner consent. Sign in to MyChats with an approved operator. A successful workspace login only proves operator access.
2. After consent, verify a single assigned ID matches the returned profile, the subscription succeeded and the workspace saved a connected account with that ID and the exact handle. The allowed handle printed before login and the GET challenge are insufficient.
3. Sign out. In a separate browser session, sign in again and confirm the same saved identity without repeating consent.
4. Check signed POST evidence separately from callback verification. A signed dashboard sample alone cannot prove account delivery.
5. Look for a newly stored, account-matched Instagram inbound event after consent. Check the event exists and is unique using a redacted count. A timestamp alone can advance for a discarded event. Leave this pending if no natural inbound exists. Do not send a test message or activate a rule.

## Reviewing missed requests

In **Recovery**, choose **Load posts**, select one recent owned Instagram post or Reel, then **Scan comments**. For older media use **Automations → Browse posts → Load older posts**. Open the chosen post and select **Review comment history → Scan comments**. No automation is required. The preview reads available top-level pages and visible reply continuations, then checks retained MyChats evidence in batches of up to 100 comments. It does not import data, queue work or open a DM window. The separate review queue searches eligible saved events for connected accounts in pages of 24.

The shortcut in Recovery checks up to 50 recent items. The [post workspace](post-workspace.md) can read further provider pages on demand. Search covers only loaded excerpts, dates, types and IDs. The picker and preview require the connected account to match the media owner. Items with missing or different owners are excluded. A creator-owned Collab visible on the brand profile is excluded from this workflow. See [Meta's collaborative media comments reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/collaboration#collaborative-media-comments). No collaboration feed or new grant is used.

**Partial** means coverage is unfinished. Counts apply to loaded records only. Unconfirmed results stay **Unknown** and the **Not evidenced** column displays a dash. Resume in the same open view after a timeout or rate limit. Restart if access or cursor validation fails. Leaving the view or reloading clears all scan rows and cursors. A session flag records only that the scan was lost. Use **Reload posts**, select the post and start a fresh scan.

**Complete** covers the visible pages and saved records available during that scan. Each table row counts unique top-level comments. Duplicate rows, replies read and the API headline count are separate metrics. The headline can be unavailable or differ from the scan. Flags can overlap. **Inspect comments** shows up to 20 records per page.

**Not evidenced** means no matching evidence was found. Manual, external or deleted replies may still exist. Never infer that a comment is unanswered or eligible. **Unknown** indicates ambiguous or incomplete evidence. Public evidence requires an identifiable account reply. A matching DM receipt confirms provider acceptance only. The seven-day cutoff uses original comment time and does not authorize a send.

The separate **Import first page** action saves identifiable comments aged one hour to 30 days for review. It does not import the full preview.

**Review** shows the source, recorded outcome and possible action. Verify native inbox activity and any previous service's replies. Record your decision and an internal note or go to the existing conversation. No scan, filter or decision sends a message. Only the normal inbox can send a manual reply inside an eligible DM window. Historical comment sending and bulk catch-up are intentionally unavailable.

### Local verification with synthetic accounts

From the repository root with Node 24 and a free loopback socket, run `npm ci`, then `npm test` and `npm run check:edge`. The focused scan test is `node --import tsx --test tests/history.test.mjs`. It uses 1,802 unique comments, 37 Graph pages, two duplicate rows, an interrupted reply chain and 19 independent evidence batches. All provider traffic is intercepted.

For the read-only browser smoke check, run **`npm run smoke:history`** after installing dependencies. Open **http://127.0.0.1:4179/** in an ordinary browser. The compiled client uses a synthetic operator session, an ephemeral local database and mock Graph responses. No credentials are needed. Use one tab for the scan. The server exposes only the workspace, media and preview read paths. Do not use this harness with live accounts.

1. Choose **Recovery → Load posts**. Confirm four selectable posts and two ownership exclusions. Choose a post and press **Scan comments** for each case.
2. **Access lost on page two** shows Partial, two loaded and one confirmed public reply. **Access lost in reply chain** shows Partial, one loaded and an unknown API count. Both require a restart and suppress negative totals.
3. **Expired only • nested reply** shows two expired parents, four reply rows and an API count of nine. The second reply page contains an embedded brand reply three levels deep. Inspect the comments to see that only the first parent has a confirmed public reply. Check the Hebrew and English views.
4. **Large post • two interruptions** pauses at 650 rows and 648 unique comments. Refresh the post list, then reload the browser. Confirm the lost-scan warning with no old results or Resume button. Reload posts, select the same post and repeat. Press **Resume** after the simulated rate limit and again after the simulated reply timeout.
5. Expect 1,804 top-level rows, 1,802 unique, two duplicates, five reply rows and an API count of 1,943. In column order (already replied, not evidenced, unknown), Public is 2 / 1,798 / 2 and DM is 600 / 1,199 / 3. The expired, unknown date, hidden and unknown author flags each count one. Check **1–20**, **21–40**, **1701–1720** (unknown author) and **1801–1802** (last DM receipt and disabled Next).
6. Open **http://127.0.0.1:4179/counts** separately. Expect `{"writes":0,"unexpected":0,"jobs":0}`. Stop the local server with Ctrl+C.

Run `npm run test:history` for the handler and isolated Chromium checks. The browser test starts its own loopback fixture and saves panels in `playwright-report/history/`. It checks the entire selected caption using keyboard navigation in the English and Hebrew views at 320 and 390 CSS pixels. The native menu appearance depends on the device. The selected value wraps in the panel.

For the broader mocked Chromium suite, run `npx playwright install chromium` if no local browser is installed, then `npm run test:e2e`. Its smaller workspace fixture checks that a preview does not import or send, including after reload.

### Production database notes

The hosted project uses a non-exposed `mychats` schema. Client roles have no schema access or RLS policies. The Edge Function uses a server-only database connection after validating the request. Supabase's advisor flags the intentionally absent client policies as informational. It also warns about the `pg_net` extension registered in `public`. The installed version is non-relocatable. Leave `net`, `vault` and `mychats` out of the Data API schema list. Review extension placement on a maintenance deployment before granting any broader database access.
