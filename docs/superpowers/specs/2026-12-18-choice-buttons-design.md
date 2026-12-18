# Choice buttons (Part 2b-4)

Approved by the owner on 2026-12-18, with the mock in `docs/mocks/choice-buttons.html`.

## What the person sees

- The opening message carries 1–3 buttons; Instagram's button template allows 3.
- Each button gets its own reply text and its own link buttons, up to 3.
- **Follow first** is asked once, whichever button they tap. After "I followed" they get the reply for the button they chose. A tap on another choice while the check is waiting changes which reply waits: the newest tap wins. Once they follow, any other choice goes out at once.
- **Repeats:** each choice is sent once per run of the steps. The same button again stays quiet ("Link already sent"). A new comment starts over.
- **Reminder:** shared, unchanged.
- **Nudge:** one shared text. It carries the link buttons of the last reply they got.
- **Typed replies:** with buttons refused, each title reads "Reply "…" to get it". Typing any choice's title counts as tapping it. After the steps, typing a reply they already got is an ordinary DM, so the other automations answer it.
- **A tap during a follow check:** a check that hasn't read the choice yet answers the newest tap. Once it has read it (it is out with Instagram, or its link is being sent), the newer tap waits. If the link goes out, the newer choice follows it at once. If Instagram's answer leaves it unknown whether the link went out, the newer choice waits for their next tap; its tap reads as answered in Activity. A check that is sent again keeps the link it chose.

## Editor

- A "Give them a choice" switch sits under the opening message. Off (the default) is today's editor: one button, one reply.
- On: the opening message becomes one card, with the text on top and its buttons as rows inside it. A dashed "+ Add button" row adds more, up to 3. A trash icon shows on hover or focus, and always on touch screens.
- Each extra button gets a "When they tap [title]" card with its reply and links.
- Switching it off keeps what was written; switching it back on brings it back.
- Button titles must differ in their words, so a typed reply names one choice. Emoji don't count, the same as when a typed reply is read.

## Data

- `Steps.open.more?: { button, reply, links }[]` holds up to 2 extra choices. Choice 0 stays `open.button` + `rule.reply` + `final.links`, so every existing automation is unchanged. Each extra choice has an id from 1 to 9, and `open.last` stores the highest id used, so a removed choice's id is never given to a new one. Otherwise an old button in someone's inbox could send a different reply. Ids are reused only after 9, or after the opening message is switched off and saved: `last` lives in `open`, so it is lost then. Old opening buttons stop working anyway while the opening is off.
- **Tap payloads:**
  - choice 0 stays `mc:open:<rule>`, so buttons already sent keep working;
  - choice n is `mc:open:<rule>:<id>`;
  - "I followed" stays `mc:followed:<rule>`.
- `flows.choice smallint not null default 0` records the choice that waits on the follow check.
- `events.choice smallint` records which choice a final message or a nudge carries. Null means 0.
- "Link already sent" is per choice: a final event with the same choice since the steps started.

## Scale

- **Data size:** at most 3 choices per automation. Each tap adds one indexed flow lookup, as today.
- **Link-sent check:** it reads the person's own events by `(thread, rule_id)`, which is already indexed. No new index.
- **Migration:** two nullable or defaulted columns, with no rewrite of existing rows.

## Tests

- **Engine:** payloads, parse, opening buttons, final and nudge per choice.
- **Store**, through PGlite (Instagram's API faked):
  - B tapped before A while gated;
  - "I followed" sends B;
  - A goes out at once;
  - A again stays quiet;
  - old payloads still work;
  - a typed title;
  - the nudge carries B's links;
  - a removed choice.
- **Editor e2e:** the switch, add/remove, save, and a preview tap.
