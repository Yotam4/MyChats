# Instagram follow-to-unlock review

## Set up a post or Reel

1. Open **Automations → Browse posts**, select the post or Reel and choose **New automation**. You can also pick the post from an Instagram comment rule. Enter the name and keywords.
2. Turn on **Require a follow** (שליחה לעוקבים בלבד). Choose Hebrew or English for the automatic prompts. **Everyone gets the same neutral opening DM first**, including existing followers and previous DM contacts. The conversation waits for their reply. There is no follower lookup before this reply.
3. Write **A** for verified followers and **B** for the request to follow. Use **Link format** in A to share one destination across A and C. With **Text only**, a URL pasted inside the text belongs only to that text.
4. Leave **Reuse message A** and **Reuse request B** checked to repeat those messages after a recheck. Uncheck either to write **C** or **D** independently. Changing prompt language preserves authored text. Translate custom copy yourself.
5. In **Live preview**, test the opening, the first two outcomes, both recheck paths and **Unknown** with a matching comment. The preview shows a sample code and the opening button only when available. It uses the same message renderer as the worker, without reading a real profile or sending anything.
6. **Save rule** pauses the rule, including an edit to a live rule. Reopen it after refresh to verify the text. [Duplicate to another post](post-workspace.md) copies the reuse choices, custom messages and link into a separate paused rule for another post. Activation requires separate approval and account verification.

The follow requirement defaults to off. Ordinary rules keep sending their configured reply directly on eligible events. Turning the gate off or changing the trigger clears B, C, D and the separate link settings. The main reply stays in place.

B and D are limited to one line, 160 characters and 600 UTF-8 bytes each. Keep links, handles and the final messages out of these requests. MyChats checks both requests against A and C and adds the verified profile and recheck instructions. **Reset prompt** restores B in the selected language. **Use map example** fills the A message and button label. In Hebrew these are “הנה המפה של אל המעיין! 🗺️” and “לפתיחת המפה”. Supply your approved HTTPS destination.

## Choose how to share the destination

When the gate is on, use **Link format** (אופן הצגת הקישור) below the final message. Enter the destination once. Check **Follows** to preview the result. The preview never visits the website.

| Format | Final DM after a verified follow |
| --- | --- |
| Text only · טקסט בלבד | Default for existing messages. Preserves any text and inline links already written. |
| Plain URL · קישור גלוי | Adds the HTTPS URL on a new line in the same text DM. Choose this for a mixed mobile and desktop audience. |
| Website button · כפתור לאתר | One Instagram Button Template with the message above a labeled `web_url` button, for example **Open the map** or **לפתיחת המפה**. Mobile review only. |

Meta documents a 640-character template body limit. MyChats also limits the message to 1,000 UTF-8 bytes, including the newline and URL in plain mode. For this review, labels are limited to 20 characters on one line and destinations to 2,048 characters with HTTPS and no credentials. Disabling the gate or switching triggers clears the separate link fields. The operator's message text stays intact.

Meta documents that the Button Template is unavailable on Instagram web. MyChats does not guess the recipient's device. Website taps open the destination and never count as inbound consent, follow verification or a new reply window. The opening and recheck Quick Replies have separate typed alternatives. A website button cannot replace either action.

## Conversation and eligibility

| Input and evidence | What happens |
| --- | --- |
| Eligible matching comment | One private invitation addressed to the comment ID. Identical text, typed code and any button title across the current campaign. No profile read, request to follow or destination. |
| Previous DM, Inbox badge, prior follow check, app authorization, profile or website visit | None of these advances the flow. No reminders. |
| Accepted invitation plus an eligible signed inbound reply | Read `is_user_follow_business` on this sender’s Instagram-scoped ID using the same account and current grant. |
| Fresh true before a follow request, even after unknown | **A** once. No follow request. |
| First verified false | **B** with the @ela.maayan profile URL, **I followed, recheck** (עקבתי, בדקו שוב) and a typed alternative. Wait for the recipient. |
| Requested recheck after B or D, fresh true | **C** once. Use A by default, or the custom text with the same structured destination. |
| Requested recheck after B or D, fresh false | **D** with a new code and profile link. Reuse B by default, or use the separate request. Following may take time to register. |
| Missing, null, malformed or wrong-sender answer, profile permission denial, timeout or 429 | Unknown. If sending remains eligible, offer **Check again** (בדקו שוב) with a new code. No assertion, profile URL or destination. An earlier accepted B still counts after unknown. |
| Revoked token, generation change, rule edit, pause, opt-out, human takeover or expired window | Withhold the response. A revoked grant requires reconnecting. Revalidate after the lookup. |

The first text response must match the invitation, for example `YES A27B50E1` or `כן A27B50E1`. The eight visible hexadecimal characters are a campaign reference scoped to the rule revision and connection generation. They are never a credential. The signed sender must have their own unconsumed accepted prompt in the current thread. The hidden Quick Reply payload is unique per prompt and must match in full. A button title alone, a link, a generic postback, a malformed button and an unrelated keyword cannot advance a prompt. Desktop users can type the exact current phrase. Rechecks use a new `CHECK` or `בדיקה` code each time. A code for another campaign cannot select the most recent conversation by accident.

This review allows four checks in a rolling minute, up to eight per conversation and campaign revision, including the initial check. The fourth rapid negative or unknown answer asks the recipient to wait a minute. Earlier retries are skipped without consuming that code. The last eligible true still releases the message once. An eighth negative or unknown ends with a neutral limit notice and no further control. There is no timer or automated retry. These limits are MyChats choices.

## Delivery boundaries

The existing private outbox stores the steps. The handler verifies webhook signatures, account and recipient. A pending prompt must have a provider receipt and belong to the same workspace connection generation, conversation, enabled rule and revision. Only prompts accepted in the past 24 hours are eligible. Pending prompts are resolved by their individual codes, never by whichever automation ran last.

The thread lock and unique indexes allow one successor per prompt, one opener and one unlock per thread and rule revision within the existing event retention period. The worker checks scope, pauses, opt-outs, credentials and the reply window again after the profile call. The app's stricter one-hour dispatch limit still applies. An ambiguous delivery is recorded for manual review without automatic replay. This prevents duplicate send attempts after a timeout. A provider receipt cannot guarantee delivery to the recipient.

Only a fresh true may attach the website button. The worker sends one request to `graph.facebook.com/v27.0/{account}/messages` with the saved Unified Login grant and the sender's Instagram-scoped ID. The body contains a single `message.attachment.payload` with `template_type: "button"`, text and one `web_url` entry. The Inbox records the attempted label, destination and status even if the rule later changes. A rejection is marked failed. A timeout or missing receipt is marked unknown. Neither case triggers another send, a different host, a different token or a plain URL fallback. Check the provider inbox before any manual action.

## Review and controlled proof

The four editable outcomes build on review revision `22ba229`. The branch-specific rule in `vercel.json` disables Git deployments for `review/instagram-follow-to-unlock` only. The tests use a disposable database, signed synthetic webhooks, mocked Unified Login and intercepted API requests. Only the fixture sets the review flags. No production changes are part of this review.

The operator can test every path locally with `npm run verify`. The run for this change passed 45 unit and integration tests, 43 Chromium tests, the Deno check and the TypeScript and Vite build. It compared identical opening text across three recipients with different histories, checked zero profile reads before consent and exercised both languages, two campaigns, distinct rechecks, limits, revoked access, ambiguous receipts, edits, duplication, recovery and deep links. The database and provider responses were synthetic.

The combined branch requires the full [migration sequence and rollback precautions](post-workspace.md#release-and-rollback). Keep all three server settings below unset during ordinary review. No additional Meta permissions, subscriptions or Page tokens are assumed.

1. **Live account proof.** After separate authorization, confirm the exact intended professional account remains connected after reload through Unified Login. Confirm messaging access. With automated replies off, have two consenting testers, one known follower and one known non-follower, send separate new DMs. Check that the read-only badge returns explicit true and false respectively. A comment alone must remain unknown. Stop if either result is missing or wrong.
2. **Typed control.** In an independently approved, isolated pilot with only a designated test post and testers, pin `MYCHATS_FOLLOW_UNLOCK_ACCOUNT` to the verified account privately. Leave `MYCHATS_FOLLOW_OPENING_BUTTON` unset. Compare the exact opening text for a first-time commenter, a previous DM contact and a known follower in the same campaign. Verify zero automatic profile reads before a qualifying reply. Have each tester type the exact current code. Verify the follower receives the final message once. For the non-follower, opening the profile URL must do nothing. Use a recheck before following to verify D. After following, use the latest code or recheck button and require fresh true for C. Repeat with both reuse settings and with custom C and D. Repeated taps must not deliver twice.
3. **First mobile button proof.** Use a separate eligible test post and fresh interaction. Only in an authorized pilot, set `MYCHATS_FOLLOW_OPENING_BUTTON` to `true`. Verify Meta accepts Quick Replies specifically on the first private reply to a comment, the app displays the button, and tapping it produces a signed inbound `messages` event with the expected payload, sender and recipient. Confirm the follow-up is eligible under Meta's window. Success with typed replies or later buttons does not establish this. If unsupported, keep the opening button off. Never send a second invitation to compensate for uncertain delivery.
4. **Finish the pilot.** Pause the test automation and remove the pilot settings. Record only outcomes, times and counts, without credentials, identifiers, webhook bodies or message text. Keep general activation locked pending review.

## Final website button approval checklist

All boxes require separate live authorization. Run each journey on a fresh, eligible test post or Reel with one isolated campaign, one tester interaction per post and an open messaging window. Use a harmless HTTPS destination controlled by the owner.

- [ ] Confirm **Channels → Instagram** shows the same **@ela.maayan** after reload and a fresh operator sign-in. Verify the stored professional account ID, Unified Login assignment, webhook signature, messaging access and fresh true/false results from the two consenting testers above. Stop on any mismatch or missing result.
- [ ] With both button settings unset, run **Plain URL** on Instagram desktop with both testers. Confirm typed opt-in and typed recheck work, no early disclosure, one URL in one text DM after true, and no second send on repeats. Open the same DM on mobile to check legibility and destination.
- [ ] For a separate, approved mobile test, keep the opening button off and allow `MYCHATS_FOLLOW_WEBSITE_BUTTON=true` only with the pinned account. Use the typed opt-in first to isolate template compatibility. For the follower, verify one API acceptance with a receipt, the actual rendered label and body on Instagram mobile and the exact destination after tapping. No new DM or follow check should result from the tap.
- [ ] For the non-follower, confirm the profile URL and separate recheck are the only offer. A profile visit alone must do nothing. Confirm fresh false still withholds the destination. After following, use the current recheck to obtain fresh true and a single working button. Repeat the action and verify no duplicate. An unknown result must withhold the link and label.
- [ ] Check the same conversations on Instagram web and document what is visible. Treat the button as unsupported there. Do not trigger a compensating DM. Test the separate mobile opening Quick Reply as described above. Recheck the Hebrew and English label, destination and Inbox outcome.
- [ ] Confirm the two testers' observed results against the provider receipts. On rejection, timeout, missing receipt or unexpected behavior, stop and review. Pause both pilot campaigns, clear pilot settings and obtain approval before any broader use.

## Evidence and limits

[Manychat’s quick automation](https://help.manychat.com/en/articles/17742050-quick-automation-grow-followers-from-comments) puts the Opening DM and opt-in before the follow check. Its [advanced trigger](https://help.manychat.com/en/articles/17741897-instagram-post-and-reel-comments-trigger) describes an optional condition before a private reply. That example supplies no evidence of a fresh read for first-time commenters under this connection. MyChats always uses the opening first. A comment does not grant profile consent. Meta permits one private reply within seven days for eligible post and Reel comments and requires a response before follow-up within 24 hours. MyChats uses the tighter limits above.

The [Mobbin trigger flow](https://mobbin.com/flows/d553aa32-0b01-48c9-813f-dbb72f03b2aa?tab=screens) and [preview flow](https://mobbin.com/flows/abae47e8-fde6-465f-afc3-acae22a6a109?tab=screens) informed the step cards and adjacent preview. The controls and copy are implemented locally.

- [Meta Quick Replies](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/quick-replies) documents the message payload and desktop limitation. [Private replies](https://developers.facebook.com/documentation/instagram-platform/private-replies) have separate constraints.
- [Instagram Messaging changelog](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog/) lists `web_url`. The [Button Template reference](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/button-template/) describes the payload and web limitation. Its Page-token example does not establish compatibility with this account's saved Unified Login grant.
- [User Profile API](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/user-profile) shows a Page-token example. [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) uses a business integration system-user token. The field's availability on the exact grant remains a live test.
