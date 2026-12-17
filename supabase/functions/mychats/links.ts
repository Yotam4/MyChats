// Link buttons go through our own redirect, so we can tell who opened the link.
import type { Message } from './engine.ts'
import type { DB } from './store.ts'
export const CODE = /^[0-9A-Za-z]{8}$/
// Link-preview crawlers and scanners (Meta's, and those that fire when a link is forwarded):
// they get the redirect, but are not counted as a click.
export const BOT =
  /facebookexternalhit|facebot|meta-externalagent|whatsapp|telegrambot|slackbot|discordbot|twitterbot|linkedinbot|skypeuripreview|googlebot|bingbot|\bbot\b|bot\/|\+https?:\/\/|crawler|spider|preview/i
const ABC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
export function newCode() {
  let out = ''
  while (out.length < 8)
    // 248 = 4 × 62: bytes above it are dropped so every character is equally likely.
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 248 && out.length < 8) out += ABC[b % 62]
  return out
}
// A link as a browser sends it: Hebrew or emoji in a path become %-escapes, an IDN host
// becomes punycode. A Location header can only carry this form. Null if it is not https.
export function asHref(url: string) {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}
// The message as sent: each link button points at our redirect. A retry reuses its codes (and
// takes an edited link); a button whose code could not be stored keeps its own link.
export async function track(db: DB, event: string, m: Message, base: string): Promise<Message> {
  const buttons = m.buttons ?? []
  const wanted = buttons.flatMap((b, idx) => {
    const url = 'url' in b ? asHref(b.url) : null
    return url ? [{ code: newCode(), idx, url }] : []
  })
  if (!wanted.length) return m
  const rows: { code: string; idx: number; url: string }[] = await db`
    with x as (select * from jsonb_to_recordset(${db.json(wanted)}) as x(code text, idx int, url text)),
    put as (
      insert into mychats.links(code,event,idx,url) select code,${event}::uuid,idx,url from x
      on conflict (event,idx) do update set url=excluded.url where links.url<>excluded.url
      returning code,idx,url)
    select code,idx,url from put
    union all
    select l.code,l.idx,l.url from mychats.links l join x on x.idx=l.idx
    where l.event=${event}::uuid and not exists (select 1 from put where put.idx=l.idx)`
  return {
    ...m,
    buttons: buttons.map((b, i) => {
      const row = rows.find((r) => r.idx === i)
      return 'url' in b && row && row.url === asHref(b.url) ? { ...b, url: base + '/l/' + row.code } : b
    }),
  }
}
// Where a code leads. Counts the click unless `count` is false (a bot or a HEAD request).
// One statement: the click is counted and the link returned, in browser form (asHref).
export async function click(db: DB, code: string, count: boolean): Promise<string | null> {
  if (!CODE.test(code)) return null
  const [row] = count
    ? // The first click touches its event, so Activity's next refresh shows "Clicked".
      await db`with l as (
          update mychats.links set clicks=clicks+1,first_click=coalesce(first_click,now())
          where code=${code} returning url,event,first_click=now() as first
        ), touched as (
          update mychats.events set changed=now() where id=(select event from l where first)
        )
        select url from l`
    : await db`select url from mychats.links where code=${code}`
  return (row && asHref(row.url)) || null
}
