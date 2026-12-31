import test from 'node:test'
import assert from 'node:assert/strict'
import {
  flowOf,
  problem,
  replay,
  stepsOf,
  startersFor,
  STARTERS,
  NUDGE_TEXT,
  REMIND_TEXT,
  type Act,
  type Flow,
} from '../app/Steps.tsx'

const flow: Flow = {
  open: true,
  gate: true,
  openText: 'Tap below',
  openButton: 'Send it',
  followText: 'Follow us',
  followButton: 'I followed',
  again: 'Not yet',
  links: [{ label: 'Guide', url: 'https://example.com' }],
  multi: false,
  more: [],
  last: 0,
  remind: { on: false, after: 60, text: REMIND_TEXT },
  nudge: { on: false, after: 60, text: NUDGE_TEXT },
}

test('editor steps: what each channel saves, and what the server would refuse', () => {
  const ig = stepsOf(flow, 'instagram')!
  assert.ok(ig.gate && ig.open)
  // Only Instagram can check follows; TikTok has no buttons. Links stay.
  assert.equal(stepsOf(flow, 'facebook')!.gate, null)
  assert.ok(stepsOf(flow, 'facebook')!.open)
  assert.deepEqual(stepsOf(flow, 'tiktok'), {
    open: null,
    gate: null,
    final: { links: flow.links, nudge: null },
  })
  // A saved automation reads back to the same steps.
  assert.deepEqual(stepsOf(flowOf(ig), 'instagram'), ig)
  assert.equal(stepsOf(flowOf(null), 'instagram'), null)

  assert.equal(problem(ig, 'Here'), '')
  // Blank texts and labels.
  assert.ok(problem(stepsOf({ ...flow, followText: '   ' }, 'instagram'), 'Here'))
  assert.ok(problem(stepsOf({ ...flow, openButton: ' ' }, 'instagram'), 'Here'))
  assert.ok(problem(stepsOf({ ...flow, links: [{ label: 'x', url: '' }] }, 'instagram'), 'Here'))
  // 520 Hebrew letters: under 640 characters, over Instagram's 1,000 bytes.
  const hebrew = 'ש'.repeat(520)
  assert.ok(problem(stepsOf({ ...flow, again: hebrew }, 'instagram'), 'Here'))
  assert.ok(problem(stepsOf({ ...flow, followText: hebrew }, 'instagram'), 'Here'))
  assert.ok(problem(stepsOf({ ...flow, openButton: 'x'.repeat(21) }, 'instagram'), 'Here'))
  // The server refuses a link with a space; and the reason is shown, not just a dead button.
  assert.equal(
    problem(
      stepsOf({ ...flow, links: [{ label: 'x', url: 'https://a.com/x y' }] }, 'instagram'),
      'Here',
    ),
    'Each link button needs a full https:// link.',
  )
  assert.equal(
    problem(stepsOf({ ...flow, followText: ' ' }, 'instagram'), 'Here'),
    'Write every message before saving.',
  )
  // An opening that only passes 1,000 bytes once "Reply … to get it" is added.
  assert.ok(problem(stepsOf({ ...flow, openText: 'ש'.repeat(495) }, 'instagram'), 'Here'))
})

const on = {
  ...flow,
  remind: { on: true, after: 180, text: 'Still there?' },
  nudge: { on: true, after: 30, text: 'Your link 👇' },
}
test('follow-ups: what each channel saves', () => {
  const ig = stepsOf(on, 'instagram')!
  assert.deepEqual(ig.gate!.remind, { text: 'Still there?', after: 180 })
  assert.deepEqual(ig.final.nudge, { text: 'Your link 👇', after: 30 })
  // Read back the same, switches and all.
  assert.deepEqual(stepsOf(flowOf(ig), 'instagram'), ig)
  // Facebook: no follow check, so no reminder; the nudge stays.
  const fb = stepsOf(on, 'facebook')!
  assert.equal(fb.gate, null)
  assert.deepEqual(fb.final.nudge, { text: 'Your link 👇', after: 30 })
  // TikTok: nobody taps, so nothing more can be sent.
  assert.equal(stepsOf(on, 'tiktok')!.final.nudge, null)
  // No opening: no nudge. No links: no nudge.
  assert.equal(stepsOf({ ...on, open: false, gate: false }, 'instagram')!.final.nudge, null)
  assert.equal(stepsOf({ ...on, links: [] }, 'instagram')!.final.nudge, null)
  // Switched off: saved as off, and the text is kept in the editor.
  const off = stepsOf({ ...on, remind: { ...on.remind, on: false } }, 'instagram')!
  assert.equal(off.gate!.remind, null)
  // An automation saved before follow-ups opens with both off and the default texts.
  const old = flowOf({ open: { text: 'a', button: 'b' }, gate: null, final: { links: [] } })
  assert.deepEqual(old.remind, { on: false, after: 60, text: REMIND_TEXT })
  assert.deepEqual(old.nudge, { on: false, after: 60, text: NUDGE_TEXT })
})

test('follow-ups: what the editor refuses before the server does', () => {
  assert.equal(problem(stepsOf(on, 'instagram'), 'Here'), '')
  assert.equal(
    problem(stepsOf({ ...on, remind: { ...on.remind, text: '  ' } }, 'instagram'), 'Here'),
    'Write every message before saving.',
  )
  assert.equal(
    problem(stepsOf({ ...on, nudge: { ...on.nudge, text: '' } }, 'instagram'), 'Here'),
    'Write every message before saving.',
  )
  // 641 characters, and a Hebrew nudge whose link buttons push it past 1,000 bytes.
  assert.ok(
    problem(stepsOf({ ...on, remind: { ...on.remind, text: 'x'.repeat(641) } }, 'instagram'), 'Here'),
  )
  assert.ok(
    problem(stepsOf({ ...on, nudge: { ...on.nudge, text: 'ש'.repeat(490) } }, 'instagram'), 'Here'),
  )
  // A switched-off follow-up is never checked.
  assert.equal(
    problem(stepsOf({ ...on, nudge: { on: false, after: 30, text: '' } }, 'instagram'), 'Here'),
    '',
  )
})

// The preview's chat, replayed from what the person did.
const say = (f: Flow, acts: Act[], channel: 'instagram' | 'facebook' = 'instagram') => {
  const r = replay(f, channel, 'Here', acts)
  return {
    pending: r.pending,
    lines: r.lines.map((l) => (l.kind === 'card' ? 'card:' + l.text : l.kind + ':' + l.text)),
  }
}
const tap = (follows: boolean): Act => ({ t: 'tap', follows })
const skip = (follows: boolean): Act => ({ t: 'skip', follows })
test('preview: each follow-up path, as the server would send it', () => {
  // Opening, follow message, then the reminder waits.
  assert.equal(say(on, [tap(false)]).pending, 'remind')
  // Still not following: the reminder goes, with the "I followed" button.
  assert.deepEqual(say(on, [tap(false), skip(false)]).lines.slice(-2), [
    'later:3 h later',
    'card:Still there?',
  ])
  // Followed meanwhile: the link goes instead, and the nudge waits.
  const swapped = say(on, [tap(false), skip(true)])
  assert.deepEqual(swapped.lines.slice(-3), [
    'later:3 h later',
    'quiet:They follow now, so the link goes instead of the reminder',
    'card:Here',
  ])
  assert.equal(swapped.pending, 'nudge')
  // The reminder goes once a run: after it nothing waits, even after another "not yet".
  assert.equal(say(on, [tap(false), skip(false)]).pending, null)
  assert.equal(say(on, [tap(false), skip(false), tap(false)]).pending, null)
  // Link sent, not clicked: the nudge goes. Clicked: it's skipped.
  assert.deepEqual(say(on, [tap(true), skip(false)]).lines.slice(-2), [
    'later:30 min later',
    'card:Your link 👇',
  ])
  assert.deepEqual(say(on, [tap(true), { t: 'click' }, skip(false)]).lines.slice(-1), [
    'quiet:Nudge skipped: they clicked the link',
  ])
  // Facebook: no follow check, so the opening leads straight to the link and its nudge.
  assert.equal(say(on, [tap(false)], 'facebook').pending, 'nudge')
  // Follow-ups off: nothing ever waits.
  const quiet = { ...on, remind: { ...on.remind, on: false }, nudge: { ...on.nudge, on: false } }
  assert.equal(say(quiet, [tap(false)]).pending, null)
  assert.equal(say(quiet, [tap(true)]).pending, null)
  // The third "I followed" gets the link even when the follow doesn't show, and no reminder waits.
  assert.equal(say(quiet, Array(3).fill(tap(false))).lines.at(-1), 'card:' + on.again)
  const third = say(quiet, Array(4).fill(tap(false)))
  assert.equal(third.pending, null)
  assert.match(third.lines.at(-2)!, /they get the link anyway/)
})

test('editor choices: saved with ids, refused when unclear, replayed like the server', () => {
  const f: Flow = {
    ...flow,
    openButton: 'Trail map',
    multi: true,
    more: [
      {
        id: 2,
        button: ' Gear list ',
        reply: 'What to bring',
        links: [{ label: 'List', url: 'https://e.co/g' }],
      },
      { id: 1, button: 'Parking', reply: 'Park here', links: [] },
    ],
    nudge: { on: true, after: 60, text: 'Still there' },
  }
  const steps = stepsOf(f, 'instagram')!
  assert.deepEqual(
    steps.open!.more!.map((c) => [c.id, c.button]),
    [
      [2, 'Gear list'],
      [1, 'Parking'],
    ],
  )
  assert.deepEqual(stepsOf(flowOf(steps), 'instagram'), steps)
  // Switched off: one button, as before, but the choices wait in the editor.
  const off = stepsOf({ ...f, multi: false }, 'instagram')!
  assert.equal(off.open!.more, undefined)
  assert.equal(problem(steps, 'Here is the map'), '')
  // Two buttons with the same words: a typed reply couldn't tell them apart.
  const same = stepsOf({ ...f, more: [{ ...f.more[0], button: 'trail MAP!' }] }, 'instagram')
  assert.equal(problem(same, 'Here'), 'Give each button different words.')
  // Emoji don't count, the way a typed reply is read: "Yes 👍" and "Yes 👎" are the same words.
  const thumbs = (a: string, b: string) =>
    stepsOf({ ...f, openButton: a, more: [{ ...f.more[0], button: b }] }, 'instagram')
  assert.equal(problem(thumbs('Yes 👍', 'Yes 👎'), 'Here'), 'Give each button different words.')
  // With choices, the follow button can be typed too: it must not share a choice's words.
  assert.equal(
    problem(stepsOf({ ...f, followButton: 'parking' }, 'instagram'), 'Here'),
    'Give each button different words.',
  )
  // Titles of emoji alone can only be tapped, so they never clash.
  assert.equal(problem(thumbs('👍', '👎'), 'Here'), '')
  assert.ok(problem(stepsOf({ ...f, more: [{ ...f.more[0], reply: ' ' }] }, 'instagram'), 'Here'))
  assert.ok(
    problem(
      stepsOf({ ...f, more: [{ ...f.more[0], links: [{ label: 'x', url: 'http://a' }] }] }, 'instagram'),
      'Here',
    ),
  )

  // Gear first (not following): asked to follow; parking meanwhile counts as "I followed" and
  // now waits; they follow and tap: parking. Then the map at once; parking again: nothing.
  const played = replay(f, 'instagram', 'Here is the map', [
    { t: 'tap', follows: false, choice: 2 },
    { t: 'tap', follows: false, choice: 1 },
    { t: 'tap', follows: true },
    { t: 'tap', follows: false, choice: 0 },
    { t: 'tap', follows: false, choice: 1 },
  ])
  const said = played.lines.map((l) => ('text' in l ? l.text : ''))
  assert.deepEqual(said, [
    'Tap below',
    'Gear list',
    'Follow us',
    'Parking',
    'Not yet',
    'I followed',
    'Park here',
    'Trail map',
    'Here is the map',
    'Parking',
    'No reply: they already got this one.',
  ])
  // The nudge waits with the links of the last reply that had links: the map's.
  assert.equal(played.pending, 'nudge')
  const nudged = replay(f, 'instagram', 'Here is the map', [
    { t: 'tap', follows: true, choice: 2 },
    { t: 'tap', follows: true, choice: 1 },
    { t: 'skip', follows: true },
  ])
  const last = nudged.lines.at(-1)!
  assert.ok(last.kind === 'card' && last.links?.[0].label === 'List')
  // Only buttons not yet answered stay live on the opening card.
  const card = nudged.lines[0]
  assert.ok(card.kind === 'card' && card.choices)
  assert.deepEqual(
    card.choices!.map((c) => c.live),
    [true, false, false],
  )
})

test('starter text fills only empty fields when a step is switched on', () => {
  const blank = flowOf(null)
  const filled = startersFor(blank, ['openText', 'openButton', 'followText', 'followButton', 'again'])
  assert.deepEqual(filled, STARTERS)
  // A field of spaces counts as empty; written text stays as it is.
  const some = { ...blank, openText: 'היי, מה נשמע?', followButton: '   ' }
  assert.deepEqual(startersFor(some, ['openText', 'followButton']), {
    followButton: STARTERS.followButton,
  })
  // Starters pass the editor's own checks: no "every button" or "same words" error.
  const on = { ...blank, ...filled, open: true, gate: true }
  assert.equal(problem(stepsOf(on, 'instagram'), 'הנה הקישור'), '')
})
