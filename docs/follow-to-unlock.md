# Instagram follow-to-unlock review

In **Automations → New automation**, select an Instagram comment trigger. Choose a post or Reel, enter keywords and switch on **Require a follow** (שליחה לעוקבים בלבד). Choose Hebrew or English for the prompts. Write the final text or link in **Message after verification**. Select the three simulated follow states in the preview. Saving a rule always leaves it off.

The switch starts off for new and existing rules. With it off, eligible comments still receive the configured reply directly. Changing channel or trigger clears the gate. The Inbox badge is a separate read-only feature. Its displayed value never authorizes delivery.

**Non-follower prompt** edits the first line shown after a verified false. **Reset prompt** restores the selected language's default. Keep it to 160 characters and 600 UTF-8 bytes. MyChats checks for links, handles, line breaks and copies of the final message. Keep sensitive material out of this line. The verified profile, recheck instructions and code come from the system. **Use map example** fills the final body and button label. In Hebrew these are “הנה המפה של אל המעיין! 🗺️” and “לפתיחת המפה”. Supply the authorized HTTPS destination. [Duplicating to another post](post-workspace.md) copies the text and link into a paused draft.

## Choose how to share the destination

When the gate is on, use **Link format** (אופן הצגת הקישור) below the final message. Enter the destination once. Check **Follows** to preview the result. The preview never visits the website.

| Format | Final DM after a verified follow |
| --- | --- |
| Text only · טקסט בלבד | Default for existing messages. Preserves any text and inline links already written. |
| Plain URL · קישור גלוי | Adds the HTTPS URL on a new line in the same text DM. Choose this for a mixed mobile and desktop audience. |
| Website button · כפתור לאתר | One Instagram Button Template with the message above a labeled `web_url` button, for example **Open the map** or **לפתיחת המפה**. Mobile review only. |

Meta documents a 640-character template body limit. MyChats also limits the message to 1,000 UTF-8 bytes, including the newline and URL in plain mode. For this review, labels are limited to 20 characters on one line and destinations to 2,048 characters with HTTPS and no credentials. Disabling the gate or switching triggers clears the separate link fields. The operator's message text stays intact.

Meta documents that the Button Template is unavailable on Instagram web. MyChats does not guess the recipient's device. Website taps open the destination and never count as inbound consent, follow verification or a new reply window. The opening and recheck Quick Replies have separate typed alternatives. A website button cannot replace either action.

## Conversation

1. A qualifying comment can send one private invitation addressed to the comment ID. The invitation contains a short typed response and, when separately allowed, an Instagram Quick Reply. It never includes the promised content. This step does not read the user's profile.
2. The recipient must send a matching reply. The desktop fallback is the exact phrase shown in the invitation, such as `YES A27B50E1` or `כן A27B50E1`. Each accepted prompt has its own random code. A new check replaces the code. Buttons carry the full opaque value in `message.quick_reply.payload`. A button title alone, a Generic Template postback, a link click and an unrelated keyword do not authorize a check.
3. A fresh read of `is_user_follow_business` on the sender's Instagram-scoped ID determines the response.

| Result | Response |
| --- | --- |
| Boolean true | Send the saved message to that sender once. |
| Boolean false | Show the @ela.maayan profile URL and a separate **עקבתי, בדקו שוב** or **I followed, recheck** reply plus a new typed code. |
| Missing, malformed, denied or unavailable | Explain that verification failed. Offer another check. Keep the saved message private. |

The preview uses sample codes. Copying a preview code into Instagram grants no access.

## Delivery boundaries

The existing private outbox stores the steps. The handler verifies webhook signatures, account and recipient. A pending prompt must have a provider receipt and belong to the same workspace connection generation, conversation, enabled rule and revision. Only prompts accepted in the past 24 hours are eligible. Pending prompts are resolved by their individual codes, never by whichever automation ran last.

The thread lock and unique indexes allow one successor per prompt, one opener and one unlock per thread and rule revision within the existing event retention period. The worker checks scope, pauses, opt-outs, credentials and the reply window again after the profile call. The app's stricter one-hour dispatch limit still applies. An ambiguous delivery is recorded for manual review without automatic replay. This prevents duplicate send attempts after a timeout. A provider receipt cannot guarantee delivery to the recipient.

Only a fresh true may attach the website button. The worker sends one request to `graph.facebook.com/v27.0/{account}/messages` with the saved Unified Login grant and the sender's Instagram-scoped ID. The body contains a single `message.attachment.payload` with `template_type: "button"`, text and one `web_url` entry. The Inbox records the attempted label, destination and status even if the rule later changes. A rejection is marked failed. A timeout or missing receipt is marked unknown. Neither case triggers another send, a different host, a different token or a plain URL fallback. Check the provider inbox before any manual action.

## Review and controlled proof

The review is based on the read-only badge revision `bc9ee64`. The branch-specific rule in `vercel.json` disables Git deployments for `review/instagram-follow-to-unlock` only. Run `npm run verify` locally. The tests use a disposable database, signed synthetic webhooks, mocked Unified Login and intercepted API requests. Only the fixture sets the review flags. No production changes are part of this review.

The combined branch requires the full [migration sequence and rollback precautions](post-workspace.md#release-and-rollback). Keep all three server settings below unset during ordinary review. No additional Meta permissions, subscriptions or Page tokens are assumed.

1. **Live account proof.** After separate authorization, confirm the exact intended professional account remains connected after reload through Unified Login. Confirm messaging access. With automated replies off, have two consenting testers, one known follower and one known non-follower, send separate new DMs. Check that the read-only badge returns explicit true and false respectively. A comment alone must remain unknown. Stop if either result is missing or wrong.
2. **Typed control.** In an independently approved, isolated pilot with only a designated test post and testers, pin `MYCHATS_FOLLOW_UNLOCK_ACCOUNT` to the verified account privately. Leave `MYCHATS_FOLLOW_OPENING_BUTTON` unset. Check one invitation per comment and no promised content before opt-in. Have each tester type the exact current code. Verify the follower receives the final message once. For the non-follower, opening the profile URL must do nothing. After following, a new typed check or real recheck reply must obtain fresh true before delivery. Repeated taps must not deliver twice.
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

## References

- [Manychat's comment automation](https://help.manychat.com/en/articles/17742050-quick-automation-grow-followers-from-comments) describes the opening DM, opt-in, follow request and final message.
- [Meta Quick Replies](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/quick-replies) documents the message payload and desktop limitation. [Private replies](https://developers.facebook.com/documentation/instagram-platform/private-replies) have separate constraints.
- [Instagram Messaging changelog](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog/) lists `web_url`. The [Button Template reference](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/button-template/) describes the payload and web limitation. Its Page-token example does not establish compatibility with this account's saved Unified Login grant.
- [User Profile API](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/user-profile) shows a Page-token example. [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) uses a business integration system-user token. The field's availability on the exact grant remains a live test.
