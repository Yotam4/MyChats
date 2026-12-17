import test from 'node:test'
import assert from 'node:assert/strict'
import { flowOf, problem, stepsOf, type Flow } from '../app/Steps.tsx'

const flow: Flow = {
  open: true,
  gate: true,
  openText: 'Tap below',
  openButton: 'Send it',
  followText: 'Follow us',
  followButton: 'I followed',
  again: 'Not yet',
  links: [{ label: 'Guide', url: 'https://example.com' }],
}

test('editor steps: what each channel saves, and what the server would refuse', () => {
  const ig = stepsOf(flow, 'instagram')!
  assert.ok(ig.gate && ig.open)
  // Only Instagram can check follows; TikTok has no buttons. Links stay.
  assert.equal(stepsOf(flow, 'facebook')!.gate, null)
  assert.ok(stepsOf(flow, 'facebook')!.open)
  assert.deepEqual(stepsOf(flow, 'tiktok'), { open: null, gate: null, final: { links: flow.links } })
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
