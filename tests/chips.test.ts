import test from 'node:test'
import assert from 'node:assert/strict'
import { alsoCatches, dedupe, splitWords } from '../app/Chips'
import type { Rule } from '../supabase/functions/mychats/engine'

const rule: Rule = {
  name: '',
  mode: 'phrase',
  channel: 'instagram',
  trigger: 'comment',
  priority: 50,
  keywords: [],
  exclusions: [],
  media: '',
  reply: '',
  endings: true,
}

test('commas, the Arabic comma and new lines split into chips', () => {
  assert.deepEqual(splitWords(' link, קישור،מפה\n , '), ['link', 'קישור', 'מפה'])
})

test('a word saved twice loads once, as the matcher reads it', () => {
  assert.deepEqual(dedupe(['Link', 'link ', 'קישור', 'LINK']), ['Link', 'קישור'])
})

test('also catches: only words the matcher really catches', () => {
  // Spelling, prefixes and forms of a word ending in ה.
  assert.deepEqual(alsoCatches(rule, 'יפה'), ['היפה', 'ליפה', 'יפים', 'יפות'])
  // Two ו/י read as one; final letters take their regular form.
  assert.ok(alsoCatches(rule, 'מעיין').includes('מעין'))
  assert.ok(alsoCatches(rule, 'מלך').includes('מלכים'))
  // A bare word gets its plain plural, not guessed endings.
  assert.ok(!alsoCatches(rule, 'קורס').includes('קורסה'))
  assert.deepEqual(alsoCatches(rule, 'link'), ['links'])
  // bus → "bu" is no word the matcher catches, so it is not shown.
  assert.ok(!alsoCatches(rule, 'bus').includes('bu'))
  // Without word forms: no plurals.
  assert.ok(!alsoCatches({ ...rule, endings: false }, 'link').length)
  for (const kw of ['יפה', 'מעיין', 'מלך', 'קורס', 'link', 'אל המעיין', 'party'])
    for (const w of alsoCatches(rule, kw)) assert.ok(w !== kw && w.length > 0)
})
