import test from 'node:test'
import assert from 'node:assert/strict'
import { flowOf, overLimit, stepsOf, type Flow } from '../app/Steps.tsx'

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

  assert.equal(overLimit(ig, 'Here'), false)
  // Blank texts and labels.
  assert.ok(overLimit(stepsOf({ ...flow, followText: '   ' }, 'instagram'), 'Here'))
  assert.ok(overLimit(stepsOf({ ...flow, openButton: ' ' }, 'instagram'), 'Here'))
  assert.ok(overLimit(stepsOf({ ...flow, links: [{ label: 'x', url: '' }] }, 'instagram'), 'Here'))
  // 520 Hebrew letters: under 640 characters, over Instagram's 1,000 bytes.
  const hebrew = 'ש'.repeat(520)
  assert.ok(overLimit(stepsOf({ ...flow, again: hebrew }, 'instagram'), 'Here'))
  assert.ok(overLimit(stepsOf({ ...flow, followText: hebrew }, 'instagram'), 'Here'))
  assert.ok(overLimit(stepsOf({ ...flow, openButton: 'x'.repeat(21) }, 'instagram'), 'Here'))
})
