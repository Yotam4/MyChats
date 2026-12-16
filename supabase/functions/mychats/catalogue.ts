import { z } from 'zod'
import { parseJson, matches, type Rule } from './engine.ts'
import { graphFor, imageUrl, instagramHandle, Problem, type Tokens } from './providers.ts'
import { readSecret, sql } from './store.ts'

const id = z.string().regex(/^[1-9]\d{0,39}$/)
const cursor = z.object({ after: z.string().min(1).max(4096), proof: z.string().max(64) }).strict()
const request = z
  .object({
    cursor: cursor.optional(),
    ref: z.string().uuid().optional(),
    media: id.optional(),
    remember: z.boolean().optional(),
  })
  .strict()
type Issue = 'permission' | 'missing' | 'limited' | 'cursor' | 'unavailable'
export class MediaError extends Error {
  constructor(
    readonly issue: Issue,
    readonly wait = 0,
  ) {
    super(issue)
  }
}
function permalink(s: unknown) {
  if (typeof s !== 'string') return
  const u = URL.parse(s)
  if (
    u &&
    ['https://www.instagram.com', 'https://instagram.com'].includes(u.origin) &&
    !u.username &&
    !u.password &&
    /^\/(p|reels?|tv)\/[\w-]+\/?$/.test(u.pathname)
  )
    return u.origin + u.pathname
}
export async function readPosts(account: string, token: Tokens, post?: string, after?: string) {
  const q = new URLSearchParams({
    fields:
      'id,caption,timestamp,media_product_type,media_type,media_url,thumbnail_url,owner,comments_count,permalink',
  })
  if (!post) q.set('limit', '50')
  if (after) q.set('after', after)
  const url = graphFor('instagram', token, account) + (post || account + '/media') + '?' + q
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token.access },
    redirect: 'error',
    signal: AbortSignal.timeout(8500),
  })
  if (res.status === 429)
    throw new MediaError(
      'limited',
      Math.min(86400, Math.max(1, Number(res.headers.get('retry-after')) || 60)),
    )
  if ([401, 403].includes(res.status)) throw new MediaError('permission')
  if (res.status === 404) throw new MediaError('missing')
  const data = parseJson(await res.text()),
    code = data?.error?.code
  if ([4, 17, 32, 613, 80001].includes(code)) throw new MediaError('limited', 60)
  if ([10, 190, 200].includes(code)) throw new MediaError('permission')
  if (code === 100 && post) throw new MediaError('missing')
  if (!res.ok || data?.error || (!post && !Array.isArray(data?.data)))
    throw new MediaError('unavailable')
  const rows = post ? [data] : data.data
  const items = []
  const seen = new Set<string>()
  let excluded = 0
  for (const row of rows) {
    const key = String(row?.id)
    if (!id.safeParse(key).success || (post && key !== post) || String(row?.owner?.id) !== account) {
      excluded++
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    const caption = typeof row.caption === 'string' ? row.caption : ''
    const video = row.media_type === 'VIDEO'
    items.push({
      id: key,
      caption: post ? caption : [...caption].slice(0, 160).join(''),
      date: row.timestamp ?? '',
      type:
        row.media_product_type === 'REELS'
          ? 'Reel'
          : row.media_product_type === 'FEED'
            ? 'Post'
            : video
              ? 'Video'
              : row.media_type === 'IMAGE'
                ? 'Photo'
                : row.media_type === 'CAROUSEL_ALBUM'
                  ? 'Carousel'
                  : '',
      thumbnail: imageUrl(video ? row.thumbnail_url : row.media_url),
      ...(post && {
        url: permalink(row.permalink),
        owned: true,
        headline: Number.isSafeInteger(row.comments_count) ? row.comments_count : null,
      }),
    })
  }
  if (post && !items.length) throw new MediaError('missing')
  const next = !post && data.paging?.next ? data.paging.cursors?.after : null
  if (
    !post &&
    data.paging?.next &&
    (typeof next !== 'string' || !next.trim() || next.length > 4096 || after === next || !rows.length)
  )
    throw new MediaError('cursor')
  return { items, excluded, next }
}
async function connection() {
  const [link] =
    await sql`select account,generation,token_secret from mychats.channels where channel='instagram' and label=${'@' + instagramHandle} and instagram_login='unified' and token_secret is not null and account is not null and issue is null and expires>now()`
  if (!link) throw new MediaError('permission')
  return link
}
export async function ownedPost(media: string) {
  const link = await connection()
  const token = await readSecret<Tokens>(sql, link.token_secret)
  if (token.unified?.account !== link.account) throw new MediaError('permission')
  const { items } = await readPosts(link.account, token, media)
  if ((await connection()).generation !== link.generation) throw new MediaError('permission')
  return { item: items[0], generation: link.generation }
}
export async function catalogue(body: unknown) {
  const { cursor: step, ref, media, remember } = request.parse(body)
  if ((ref && media) || (step && (ref || media)) || (remember && !media))
    throw new Problem('Invalid post request.')
  try {
    const link = await connection(),
      account = link.account
    const utf = new TextEncoder()
    const key = await crypto.subtle.importKey(
      'raw',
      utf.encode(link.generation),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    async function seal(after: string) {
      const mac = await crypto.subtle.sign(
        'HMAC',
        key,
        utf.encode(JSON.stringify(['posts', account, after])),
      )
      return { after, proof: btoa(String.fromCharCode(...new Uint8Array(mac))) }
    }
    if (step && (await seal(step.after)).proof !== step.proof) throw new MediaError('cursor')
    const post = ref
      ? (await sql`select media from mychats.post_refs where id=${ref} and account=${account}`)[0]?.media
      : media
    if (ref && !post) throw new MediaError('missing')
    const token = await readSecret<Tokens>(sql, link.token_secret)
    if (token.unified?.account !== account) throw new MediaError('permission')
    const { items, next, excluded } = await readPosts(account, token, post, step?.after)
    if ((await connection()).generation !== link.generation) throw new MediaError('permission')
    let reference = ref
    if (remember) {
      await sql`insert into mychats.post_refs(account,media) values(${account},${post}) on conflict do nothing`
      reference = (
        await sql`select id from mychats.post_refs where account=${account} and media=${post}`
      )[0].id
    }
    const counts =
      await sql`select media,count(*)::int as total,count(*) filter(where enabled)::int as live from mychats.rules
 where channel='instagram' and account=${account} and trigger='comment' and media in ${sql(['', ...items.map((i) => i.id)])} group by media`
    return {
      ref: reference,
      items: items.map((i) => ({ ...i, stats: counts.find((c) => c.media === i.id) })),
      all: counts.find((c) => c.media === ''),
      excluded,
      next: next ? await seal(next) : null,
    }
  } catch (e) {
    if (e instanceof MediaError) return { issue: e.issue, wait: e.wait }
    if (e instanceof Error && ['TypeError', 'SyntaxError', 'TimeoutError'].includes(e.name))
      return { issue: 'unavailable', wait: 3 }
    throw e
  }
}

export async function conflicts(
  rule: Pick<Rule, 'id' | 'media' | 'trigger' | 'channel' | 'keywords' | 'exclusions' | 'mode'>,
) {
  if (rule.channel !== 'instagram' || rule.trigger !== 'comment') return { items: [] }
  const candidates =
    await sql`select r.id,r.name,r.keywords,r.exclusions,r.mode,r.media,r.enabled from mychats.rules r join mychats.channels c using(channel,account)
 where r.channel='instagram' and r.trigger='comment' and r.id is distinct from ${rule.id ?? null}::uuid
 and (r.media='' or ${rule.media}='' or r.media=${rule.media}) order by r.enabled desc,r.priority desc,r.id limit 201`
  const hits = candidates
    .slice(0, 200)
    .filter((other) =>
      [...rule.keywords, ...other.keywords].some(
        (k) => matches(rule as Rule, k) && matches(other as Rule, k),
      ),
    )
  return {
    items: hits.slice(0, 4).map(({ id, name, media, enabled }) => ({ id, name, media, enabled })),
    count: hits.length,
    partial: candidates.length > 200,
  }
}
