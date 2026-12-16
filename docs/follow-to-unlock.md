# Instagram follow-to-unlock review

In **Automations → New automation**, select an Instagram comment trigger. Choose a post or Reel, enter keywords and switch on **Require a follow** (שליחה לעוקבים בלבד). Choose Hebrew or English for the prompts. Write the final text or link in **Message after verification**. Select the three simulated follow states in the preview. Saving a rule always leaves it off.

The switch starts off for new and existing rules. With it off, eligible comments still receive the configured reply directly. Changing channel or trigger clears the gate. The Inbox badge is a separate read-only feature. Its displayed value never authorizes delivery.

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

## Review and controlled proof

The review is based on the read-only badge revision `bc9ee64`. The branch-specific rule in `vercel.json` disables Git deployments for `review/instagram-follow-to-unlock` only. Run `npm run verify` locally. The tests use a disposable database, signed synthetic webhooks, mocked Unified Login and intercepted API requests. Only the fixture sets the review flags. No production changes are part of this review.

The SQL migration `20261216160000_instagram_follow_unlock.sql` adds private rule and outbox fields. If approved, apply it before the matching function and UI. Keep both server settings below unset during ordinary review. No additional Meta permissions, subscriptions or Page tokens are assumed.

1. **Live account proof.** After separate authorization, confirm the exact intended professional account remains connected after reload through Unified Login. Confirm messaging access. With automated replies off, have two consenting testers, one known follower and one known non-follower, send separate new DMs. Check that the read-only badge returns explicit true and false respectively. A comment alone must remain unknown. Stop if either result is missing or wrong.
2. **Typed control.** In an independently approved, isolated pilot with only a designated test post and testers, pin `MYCHATS_FOLLOW_UNLOCK_ACCOUNT` to the verified account privately. Leave `MYCHATS_FOLLOW_OPENING_BUTTON` unset. Check one invitation per comment and no promised content before opt-in. Have each tester type the exact current code. Verify the follower receives the final message once. For the non-follower, opening the profile URL must do nothing. After following, a new typed check or real recheck reply must obtain fresh true before delivery. Repeated taps must not deliver twice.
3. **First mobile button proof.** Use a separate eligible test post and fresh interaction. Only in an authorized pilot, set `MYCHATS_FOLLOW_OPENING_BUTTON` to `true`. Verify Meta accepts Quick Replies specifically on the first private reply to a comment, the app displays the button, and tapping it produces a signed inbound `messages` event with the expected payload, sender and recipient. Confirm the follow-up is eligible under Meta's window. Success with typed replies or later buttons does not establish this. If unsupported, keep the opening button off. Never send a second invitation to compensate for uncertain delivery.
4. **Finish the pilot.** Pause the test automation and remove the pilot settings. Record only outcomes, times and counts, without credentials, identifiers, webhook bodies or message text. Keep general activation locked pending review.

## References

- [Manychat's comment automation](https://help.manychat.com/en/articles/17742050-quick-automation-grow-followers-from-comments) describes the opening DM, opt-in, follow request and final message.
- [Meta Quick Replies](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/quick-replies) documents the message payload and desktop limitation. [Private replies](https://developers.facebook.com/documentation/instagram-platform/private-replies) have separate constraints.
- [User Profile API](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/user-profile) shows a Page-token example. [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) uses a business integration system-user token. The field's availability on the exact grant remains a live test.
