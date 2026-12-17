# Instagram Messaging API + ManyChat behavior: research (fetched 2026-12-17)

Tags: verified = quoted from a primary source fetched today; attributed = a secondary source (search snippet, community); inferred; unverified.

## 1. Private replies

- **Answer:** You get one private reply per comment, sent within 7 days of the comment. On Live it only works during the broadcast. After that you can send nothing more until the user responds, and then only within 24h of that response. Meta's docs show only `message.text`. Templates and quick replies are neither documented nor forbidden.
- **Quotes:** "Only one message can be sent to the commenter" · "The message must be sent within 7 days of the comment was made on the post or reel" · "Follow-up messages can only be sent if the recipient responds, and must be sent within 24 hours of the response" · "the message parameter should contain the text you wish to send" · "This reply appears in the person's Inbox, if the person follows the Instagram professional account, or to the Request folder, if they do not."
- **URL:** https://developers.facebook.com/documentation/instagram-platform/private-replies (Updated Jun 30, 2026). Same rules for Messenger-platform IG: https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/private-replies
- **Permissions:** Unified/FB Login needs `instagram_basic`, `instagram_manage_comments`, "To send private replies, your app also needs instagram_manage_messages". IG Login needs `instagram_business_basic`, `instagram_business_manage_comments`.
- **Confidence:** High on the limits (verified). On templates and quick replies in a private reply, the docs say nothing (unverified; test it live).

## 2. Postback buttons

- **Answer:** Taps arrive on the `messaging_postbacks` field as `messaging[].postback{mid,title,payload}`. A button template allows 1–3 buttons, each `postback` or `web_url`, and the text can be up to 640 chars. A URL button opens the in-app browser, and the docs describe no webhook for it. A postback CTA tap opens the standard window, which is 24h for most actions.
- **Quotes:** "The buttons can open web pages in the in-app browser or send the recipient's selection to you via the messaging_postback webhook notification." · "The postback button sends a messaging_postbacks event to your webhook with the string set in the payload property." · Standard window is opened by: "A person sends a message to your Page or Instagram Professional account" and "A person clicks a call-to-action button like Get Started within a conversation". "For most user actions, it lasts 24 hours."
- **Quick replies:** These come in as a `messages` event carrying `message.quick_reply.payload`. They are limited to 13, with titles of 20 chars or fewer, and they don't work on desktop.
- **URLs:** https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api/button-template/ · https://developers.facebook.com/docs/instagram-platform/webhooks/examples/ · https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages (section "Standard messaging window") · https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/quick-replies
- **Confidence:** High on postbacks. That a postback opens the window is inferred from "call-to-action button like Get Started"; IG postback buttons aren't named explicitly. That a URL tap produces no webhook rests on silence in the docs (medium).

## 3. Follow status

- **Answer:** Call `GET /{IGSID}?fields=...,is_user_follow_business,is_business_follow_user`. This works on both hosts:
  - graph.instagram.com needs `instagram_business_basic` + `instagram_business_manage_messages`.
  - graph.facebook.com needs `instagram_basic`, `instagram_manage_messages`, `pages_manage_metadata`, `pages_read_engagement`, `pages_show_list`, plus a Page token with MODERATE.
  - The user has to have consented first.
- **Quote:** "User consent is set only when an Instagram user sends a message to your app user, or clicks an icebreaker or persistent menu. If an Instagram user comments on a post or comment but has not sent a message to your app user… your app will receive an error, User consent is required to access user profile." · "is_user_follow_business boolean: Indicates whether the Instagram user follows your app user"
- **URLs:** https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api/user-profile/ · https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/user-profile
- **Implication (inferred):** A bare commenter can't be follow-checked. The flow has to get a DM reply or a button tap first. Whether a postback tap on a private-reply button counts as consent isn't stated: the docs list only message/icebreaker/persistent menu (unverified). It does in ManyChat practice (attributed, see 6). With Unified Login + system-user token, the docs only show a Page access token for this endpoint (unverified).
- **Confidence:** High (verified), apart from the consent-via-postback question.

## 4. Rate limits

- **Answer:** Per IG professional account:
  - Private replies: **750/hour** on posts/reels, 100/s on Live comments.
  - Send API: 100/s for text, links, reactions and stickers; 10/s for audio/video.
  - Conversations API: 2/s.
  - Non-messaging IG calls: 4800 × impressions per 24h.

  The often-quoted "200 DMs/hour" is **not in Meta's docs**; it appears only on third-party vendor pages. Throttle codes are 4 (app), 17 (user), 32 (Pages), 613 (custom), and 613/1996 (inconsistent request volume). IG code 4/subcode 2207051 means activity was restricted as spam (documented for publishing). Subcode 2534022 isn't in the pages fetched.

- **Quotes:** "Your app can make 750 calls per hour per Instagram professional account for private replies to comments on Instagram posts and reels" · "Your app can make 2 calls per second per Instagram professional account." · Backoff: "When the limit has been reached, stop making API calls. Continuing to make calls will continue to increase your call count…" · "Spread out queries evenly to avoid traffic spikes." Watch `X-App-Usage` / `X-Business-Use-Case` (`estimated_time_to_regain_access`).
- **URLs:** https://developers.facebook.com/docs/graph-api/overview/rate-limiting/ · https://developers.facebook.com/docs/instagram-platform/overview/ (Rate Limiting) · https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes
- **Confidence:** High on the numbers and codes. The 200/hr figure is attributed to vendors, not Meta.

## 5. Public comment replies

- **Answer:** `POST /{ig-comment-id}/replies?message=` works on top-level comments only. It won't reply to hidden comments or to Live comments (use a private reply there). Permissions are `instagram_basic`, `instagram_manage_comments`, `pages_show_list`, `page_read_engagement` (FB host). The IG Login host uses `instagram_business_manage_comments`. No per-endpoint limit is documented beyond the IG BUC 4800×impressions/24h.
- **Quote:** "You can only reply to top-level comments; replies to a reply will be added to the top-level comment. You cannot reply to hidden comments."
- **URL:** https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies.md
- **ManyChat rotation guidance:** Not found; the help center blocked automated fetches (403/Cloudflare). Unverified.
- **Confidence:** High on the API. ManyChat rotation is unverified.

## 6. ManyChat behavior (help center unreachable: Cloudflare 403; search snippets only = attributed)

- **Follow gate:** The Quick Automation "can check whether a commenter already follows your account. If they don't, an additional DM will prompt them to follow you before the link is sent." Source: help.manychat.com/hc/en-us/articles/20310878273692 (snippet). Community threads report re-prompt loops after a user follows. One suggested fix is a delay before the recheck plus a fallback after 2 failed checks (community.manychat.com/…/ask-for-follow-before-link-sending-not-working-9634).
- **Keyword matching:** The comment trigger offers a keyword list, exclude words, or "any comment" on the selected post. The Live trigger offers contains / exact / begins-with, case-insensitive. Keyword order sets precedence, and one automation fires per comment. Community reports note that "contains" catches substrings ("abhi" matches "hi"). Sources: help.manychat.com/hc/en-us/articles/14281275933724, /14281316989724.
- **Editing live:** The ManyChat troubleshooting article (14281479971996) says to use "Set Live" in Flow Builder, and errors block publishing. The claim that edits stay as a draft while the last published version keeps serving comes from a third-party InstantDM guide, plus a community note that the button becomes "Update".
- **Confidence:** Low–medium (attributed).

## 7. Webhook fields for `/{ig-id}/subscribed_apps`

- **Answer:** Subscribe to `comments`, `live_comments`, `messages`, `messaging_postbacks`, `messaging_referral`, `messaging_seen`, `message_reactions`, `mentions`, plus `messaging_optins`/`message_echoes`/`standby`/`messaging_handover` on IG Login. Story mentions and story replies come in on **`messages`**: `attachments[].type=story_mention` and `reply_to.story`. There is no separate field for them. Quick-reply taps also arrive on `messages`. On IG Login, `mentions` is "Included in the comments webhook notification".
  - Unified Login: `POST graph.facebook.com/v27.0/<IG_ID>/subscribed_apps?subscribed_fields=…` with the system-user token.
  - IG Login: graph.instagram.com, same path.
  - FB Login: the Page's `/subscribed_apps`.
- **Quotes:** "a story reply or mention. Only story mentions will trigger a webhook… Story Replies webhook currently doesn't support GIF or sticker." · "Instagram User access tokens and graph.instagram.com don't work with the Instagram API with Unified Login."
- **URLs:** https://developers.facebook.com/documentation/instagram-platform/webhooks/fields.md · …/webhooks/setup.md · https://developers.facebook.com/documentation/business-messaging/instagram-messaging/webhooks.md
- **Confidence:** High.

## Still unverified

1. Whether a private reply (`recipient.comment_id`) accepts button/generic templates or quick replies. This is undocumented; test live.
2. Whether a postback tap on a private-reply button grants User Profile consent (needed for `is_user_follow_business`).
3. Whether the User Profile API works with a Unified Login system-user token (docs show a Page token).
4. The meaning of subcode 2534022, and any official "200/hour" figure (Meta's docs say 750/hour).
5. Whether a web_url button tap generates any webhook (the docs are silent).
6. All ManyChat claims (help center blocked automated fetch): follow-gate mechanics, public-reply variant rotation, draft vs Set Live semantics.
