// Link buttons go through our own redirect, so we can tell who opened the link.
import type { Message } from './engine.ts'
import type { DB } from './store.ts'
export const CODE = /^[0-9A-Za-z]{8}$/
// Link-preview crawlers: they get the redirect, but are not counted as a click.
export const BOT = /facebookexternalhit|facebot|meta-externalagent/i
const ABC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
export function newCode() {
  let out = ''
  while (out.length < 8)
    // 248 = 4 × 62: bytes above it are dropped so every character is equally likely.
    for (const b of crypto.getRandomValues(new Uint8Array(16)))
      if (b < 248 && out.length < 8) out += ABC[b % 62]
  return out
}
// The message as sent: each link button points at our redirect. A retry reuses its codes;
// a button whose code could not be stored keeps its own link.
export async function track(db: DB, event: string, m: Message, base: string): Promise<Message> {
  const buttons = m.buttons ?? []
  if (!buttons.some((b) => 'url' in b)) return m
  for (const [i, b] of buttons.entries())
    if ('url' in b)
      await db`insert into mychats.links(code,event,idx,url) values(${newCode()},${event}::uuid,${i}::int,${b.url})
        on conflict do nothing`
  const rows: { code: string; idx: number; url: string }[] =
    await db`select code,idx,url from mychats.links where event=${event}::uuid`
  return {
    ...m,
    buttons: buttons.map((b, i) => {
      const row = rows.find((r) => r.idx === i)
      return 'url' in b && row && row.url === b.url ? { ...b, url: base + '/l/' + row.code } : b
    }),
  }
}
// Where a code leads. Counts the click unless `count` is false (a bot or a HEAD request).
export async function click(db: DB, code: string, count: boolean): Promise<string | null> {
  if (!CODE.test(code)) return null
  const [row] = count
    ? await db`update mychats.links set clicks=clicks+1,first_click=coalesce(first_click,now())
        where code=${code} returning url`
    : await db`select url from mychats.links where code=${code}`
  return row?.url ?? null
}
