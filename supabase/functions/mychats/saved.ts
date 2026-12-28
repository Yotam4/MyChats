// Saved replies: texts the owner keeps to use again. Picking one copies its text.
import { Problem } from './providers.ts'
import type { Rule } from './engine.ts'
import type { DB } from './store.ts'

export const SAVED_MAX = 200
// Saved ones, latest used first, then what the automations already say and isn't saved yet.
export async function savedList(db: DB) {
  const saved = await db`select id,body from mychats.saved_replies order by used desc,id`
  const rules =
    await db`select reply,public_replies,other_replies,steps from mychats.rules order by updated desc,id`
  const have = new Set(saved.map((s) => s.body))
  const texts = (rules as unknown as Rule[]).flatMap((r) => [
    ...(r.public_replies ?? []),
    ...(r.other_replies ?? []),
    r.reply,
    ...(r.steps?.open?.more ?? []).map((c) => c.reply),
  ])
  const suggested = [...new Set(texts.map((t) => t.trim()))].filter((t) => t && !have.has(t))
  return { saved, suggested: suggested.slice(0, 30) }
}
export async function savedAdd(db: DB, bodies: string[]) {
  const [{ n }] = await db`select count(*)::int as n from mychats.saved_replies
    where body <> all(${bodies})`
  if (n + new Set(bodies).size > SAVED_MAX)
    throw new Problem('You can keep up to ' + SAVED_MAX + ' saved replies. Delete one first.')
  // The first one written ends up on top.
  for (const body of [...bodies].reverse())
    await db`insert into mychats.saved_replies(body) values(${body})
      on conflict (body) do update set used=clock_timestamp()`
}
export async function savedEdit(db: DB, id: string, body: string) {
  const [twin] = await db`select 1 from mychats.saved_replies where body=${body} and id<>${id}`
  if (twin) throw new Problem('You already saved a reply with this text.')
  const done = await db`update mychats.saved_replies set body=${body} where id=${id}`
  if (!done.count) throw new Problem('This saved reply was deleted. Close the list and open it again.')
}
