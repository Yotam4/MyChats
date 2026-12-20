import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { explain, type Rule } from '../supabase/functions/mychats/engine.ts'

// Realistic comments run through the real matcher. `CORPUS_TABLE=1` prints every verdict.
const base: Rule = {
  channel: 'instagram',
  trigger: 'comment',
  media: '',
  name: 'corpus',
  priority: 50,
  mode: 'phrase',
  keywords: [],
  exclusions: [],
  reply: 'x',
}
const rules: Record<string, Rule> = {
  guide: { ...base, keywords: ['מדריך', 'guide'] },
  guideEndings: { ...base, keywords: ['מדריך', 'guide'], endings: true },
  spring: { ...base, keywords: ['מעיין'], endings: true },
  link: { ...base, keywords: ['לינק', 'קישור', 'link'], exclusions: ['מחיר', 'price'] },
  fire: { ...base, keywords: ['🔥'] },
  thumb: { ...base, keywords: ['👍'] },
  exact: { ...base, mode: 'exact', keywords: ['כן'] },
  any: { ...base, mode: 'any', exclusions: ['ספאם', 'spam'] },
  family: { ...base, keywords: ['👨'] },
  short: { ...base, keywords: ['רק'] },
  flag: { ...base, keywords: ['🇮🇱'] },
  // Real comments from the owner's account: the app's name, spelled with one י or two.
  app: { ...base, keywords: ['אל המעיין'] },
  pretty: { ...base, keywords: ['יפה'], endings: true },
  queen: { ...base, keywords: ['מלכה'], endings: true },
}
const rows: { rule: string; text: string; expect: boolean }[] = JSON.parse(
  readFileSync('tests/fixtures/comments.json', 'utf8'),
)
test('Realistic comment corpus matches as an operator expects', () => {
  assert.ok(rows.length >= 100)
  const table = rows.map((row) => {
    const v = explain(rules[row.rule], row.text)
    return {
      rule: row.rule,
      text: row.text,
      expect: row.expect,
      got: v.matched,
      via: v.via ?? v.excludedBy ?? '',
    }
  })
  if (process.env.CORPUS_TABLE) console.table(table)
  const wrong = table.filter((r) => r.expect !== r.got)
  assert.deepEqual(wrong, [])
})
