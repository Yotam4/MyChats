# Connect the production workspace

Open [MyChats](https://mychats-psi.vercel.app) and choose **First time here? Set up your login**. Enter the approved email and a new password. Complete email confirmation if requested and return to the dashboard to sign in. Only members listed in the private operator table can use the API. Do not send credentials to a teammate or commit them to this repo.

Set **Site URL** to `https://mychats-psi.vercel.app` in [Authentication → URL Configuration](https://supabase.com/dashboard/project/dvjqnqmxkwhqnqtoihkd/auth/url-configuration). Add `https://mychats-psi.vercel.app/` to **Redirect URLs** and save. Run `npm run check:redirect` to check both the default and requested return with synthetic expired links. This checks hosted routing without sending email. Supabase can replace a requested redirect with its configured default. Changing a Vercel environment variable has no effect on that choice.

Enable email confirmation and add the intended lowercase email in `mychats.operators` with a privileged SQL session. Supabase's [default email service](https://supabase.com/docs/guides/auth/auth-smtp) is limited to team addresses and rate limited. Use custom SMTP for additional addresses. If an earlier confirmation redirected to localhost, try signing in on the production site. The verification may already have succeeded. If it expired, request a fresh confirmation from the sign-in form. MyChats clears returned tokens and requires password login. Revoke access by removing the operator record and revoking their Auth sessions.

## Register callback addresses

The owner has to grant access to real accounts. Ordinary profile links alone cannot authorize reading or sending DMs. Callback URLs are public, credentials are private.

| Setting | Exact address |
| --- | --- |
| OAuth return for all channels, including trailing slash | `https://mychats-psi.vercel.app/` |
| Instagram webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/instagram` |
| Facebook Page webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/facebook` |
| TikTok webhook | `https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/hooks/tiktok` |

### Instagram first

1. In [Meta for Developers](https://developers.facebook.com/apps/), select or create the app for your business. Add Instagram API with Instagram Login. Use a public professional account, allow connected tools to access messages and register the OAuth return URL. Use the Instagram app ID and secret from Instagram setup. The parent Meta app may have a distinct webhook signing secret.
2. Request `instagram_business_basic`, `instagram_business_manage_comments` and `instagram_business_manage_messages`. Prepare current privacy and user data deletion instructions, business verification, reviewer access, a recording of the workflow and the explanation for each permission. Follow [App Review](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review) and the [webhook access requirements](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup). Confirm production Advanced Access for comments. Test roles alone cannot prove access to the public audience.
3. In MyChats open **Channels → Set up Instagram**. Copy the generated verification token before saving. Enter the Instagram credentials and, if different, the webhook signing secret. **Save configuration** first so the verification endpoint knows the token.
4. Enter the Instagram callback URL and verification token in Meta. Subscribe to `comments` and `messages`. Check callback verification in MyChats and click **Continue with Instagram**. Return in the same browser tab after consent. MyChats exchanges the code server-side and subscribes the selected account. Confirm its name. If the token was lost before verification, replace the settings and copy the new one.
5. Check conversation routing and disable any overlapping Manychat or native auto-replies before switching traffic. Select one specific owned Reel in **Automations**. Verify positive and negative keyword cases with the test field first. A live test requires an enabled rule and a consenting tester on the actual account. Confirm exactly one delivered message in the native inbox. Test a DM response separately.

### Facebook Page

1. In Meta add Messenger and Facebook Login for the relevant Page. Register the OAuth return URL. The connecting person needs to manage the Page and have the messaging and subscription tasks.
2. Request `pages_show_list`, `pages_manage_metadata` and `pages_messaging`. Obtain the required advanced access for non-role users. Configure the Facebook app ID, secret and numeric Page ID in **Channels**. Save before verifying the Page callback with the generated verification token.
3. Subscribe to Page `messages`, connect the Page, verify conversation routing and test a user-initiated Messenger conversation. This release does not subscribe to Page feed comments.

### TikTok, Israel

1. Use a dedicated [TikTok API for Business app](https://business-api.tiktok.com/portal/). Register for TikTok account authorization, add an app logo, configure the exact return URL and complete the [Business Messaging review](https://business-api.tiktok.com/portal/docs/access-to-business-messaging-api/v1.3). An ordinary Login Kit grant is insufficient. Check DM privacy settings. Requests that need manual acceptance may have no webhook until accepted.
2. Enable message read and send permissions. Copy the **TikTok account holder authorization URL** from My Apps. Use the provider's client ID and client secret for token exchange and app ID and app secret for the developer webhook. Check the [signature key](https://business-api.tiktok.com/portal/docs/webhook-verification/v1.3). Enter them once in **Channels → TikTok → Set up TikTok**, then choose **Continue with TikTok** and authorize the account.
3. Connecting configures the developer app's `DIRECT_MESSAGE` webhook. That callback applies across the developer app. Do not repurpose a shared provider app serving another system. Confirm an inbound text DM and the response in the native app. [Comment-to-Message availability](https://business-api.tiktok.com/portal/docs/enable-or-disable-comment-to-message-for-a-business-account/v1.3) excludes Israel.

## After initial registration

In **Channels**, select the platform and click **Continue with Instagram**, **Continue with TikTok** or **Continue with Facebook**. Sign in on the provider's page and grant access. The return must open in the same tab within ten minutes. A successful return stores the account token in Vault, subscribes to the relevant events and shows the connected account. MyChats checks Meta's webhook verification or observed events before enabling sends. The connection screen keeps the developer registration and provider login separate. The provider still controls app review and account eligibility.

Click **Create automation** to start with that channel. Choose a post from the list or thumbnails when Instagram supplies one. Check the selected audience and preview at least one positive and one negative example in **Test this rule**. Exclusions, matching mode and priority are under **Matching options**. Enabling is a separate decision after saving.

## What operators control

- The highest-priority matching rule for that account and trigger wins, with media-specific rules first. Equal priority falls back to the stable rule ID. Exact and whole-phrase matching normalize punctuation, case and marks. Exclusions are checked per rule. Use distinct rules for different languages.
- The engine accepts a matching comment once per sender and post over retained history, with a single private reply. Only a new eligible inbound DM permits manual follow-up. Ordinary Meta sends stop before 24 hours. TikTok uses a conservative ceiling of 10 sends per thread in a rolling 48 hours and a fresh inbound DM within that window.
- Exact DM commands include `STOP` or `הסר` to opt out, `START` or `הרשמה` to opt back in and `HUMAN` or `נציג` for human takeover. No automated response goes out for a command. Manual mode remains until resumed. Newly queued sends are checked before dispatch. A request already in flight cannot be recalled.
- **Activity** reports inbound events, unmatched or blocked reasons, provider acceptance and failures. An unknown result requires manual reconciliation in the native inbox. Automatic delivery stops for stale events older than one hour. Recovery runs every five minutes for queued work, with periodic token refresh. It does not resend an uncertain request.
- **Disconnect** pauses that channel's rules and deletes the account token. The developer registration stays in Vault for the next login. To delete it, use **Developer settings → Remove developer settings** after disconnecting. Also revoke consent in the provider UI. Application events expire after 30 days. Inactive threads expire after 31 days except for opt-out records. Use the inbox erase action for a verified deletion request. It removes the associated local preferences too. Backups and the social platforms have independent retention policies.

## Deployment checks

Vercel builds from GitHub with `vercel.json`. The backend uses hosted Edge Function secrets supplied by Supabase. The function handles verification internally because public OAuth-related operations and signed provider notifications share a gateway. Only the production browser origin is enabled. Supabase Auth and allowlist checks protect operator operations. The service validates webhook HMACs on the original body. Cron authenticates against a separate secret stored in Vault.

Deploy database changes before compatible Edge Function updates. Use the repository's pinned CLI and check `supabase --help` and the target project before hosted operations. The function directory includes its own Deno import map. Compare the migration history against the actual project by migration name before a CLI push if SQL was previously applied through the connector.

For smoke testing, check that an anonymous POST to the workspace route returns 401, an unconfigured or unsigned webhook is rejected and no channels or rules are enabled automatically. A production delivery test requires real consent and review. Always distinguish a verified callback from an actual received event.

## Reviewing missed requests

Open **Recovery** to filter captured interactions by text, contact, media ID or reason. **Load posts** lists recent Instagram media after connection. Select one and choose **Scan comments** to read one page. Check the reported scan counts. A partial result or unreadable comment is not proof that all requests were handled. The search works across the latest 500 captured events, including imports.

**Review** shows the source, recorded outcome and possible action. Verify native inbox activity and any previous service's replies. Record your decision and an internal note or go to the existing conversation. No scan, filter or decision sends a message. Only the normal inbox can send a manual reply inside an eligible DM window. Historical comment sending and bulk catch-up are intentionally unavailable.

### Production database notes

The hosted project uses a non-exposed `mychats` schema. Client roles have no schema access or RLS policies. The Edge Function uses a server-only database connection after validating the request. Supabase's advisor flags the intentionally absent client policies as informational. It also warns about the `pg_net` extension registered in `public`. The installed version is non-relocatable. Leave `net`, `vault` and `mychats` out of the Data API schema list. Review extension placement on a maintenance deployment before granting any broader database access.
