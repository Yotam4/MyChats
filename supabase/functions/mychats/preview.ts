import type { Comment, Evidence, Page, PageRequest } from './history.ts'
import { z } from 'zod'
import { readPosts, MediaError } from './catalogue.ts'
import { parseJson } from './engine.ts'
import { graphFor, media, Problem, AccessRevoked, type Tokens } from './providers.ts'
import { readSecret, sql } from './store.ts'

const id = z.string().regex(/^\d{1,40}$/)
const cursor = z.object({ root: id.or(z.literal('')), after: z.string().max(4096), proof: z.string() })
const subject = z.object({ id, person: id.nullable() })
const request = z
  .object({
    account: id,
    media: id,
    cursor: cursor.optional(),
    evidence: z.array(subject).min(1).max(100).optional(),
  })
  .strict()
// One aggregate per requested comment, across ALL retained attempts. Manual DMs
// and other replies on this post cannot establish fulfillment of this comment.
async function evidence(account: string, post: string, subjects: NonNullable<PageRequest['evidence']>) {
  return await sql<{ id: string; state: Evidence }[]>`
    select s.id, case
      when bool_or(e.kind='comment' and e.media=${post} and e.external=s.id
        and e.status='accepted' and e.provider_id is not null) then 'replied'
      when s.person is null or bool_or(e.id is not null) then 'unknown'
      else 'none' end as state
    from jsonb_to_recordset(${JSON.stringify(subjects)}::text::jsonb) s(id text,person text)
    left join mychats.threads t on t.channel='instagram' and t.account=${account} and t.person=s.person
    left join mychats.events e on e.thread=t.id
      and (e.kind<>'comment' or e.media=${post})
      and (e.status in ('accepted','unknown','sending','queued') or e.outcome='resolved')
    group by s.id,s.person`
}

function graphId(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value)
  return id.safeParse(value).data ?? null
}

// Stateless page capabilities bind subsequent reads to an owned post, the
// connection generation and a specific edge. Never forward Graph paging URLs.
export async function preview(body: unknown): Promise<Page> {
  try {
    return await readPage(body)
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') return { issue: 'timeout' }
    if (error instanceof MediaError)
      return { issue: error.issue === 'missing' ? 'ownership' : error.issue }
    if (error instanceof AccessRevoked) return { issue: 'permission' }
    if (error instanceof TypeError || error instanceof SyntaxError) return { issue: 'unavailable' }
    throw error
  }
}

async function readPage(body: unknown): Promise<Page> {
  const { account, media: post, cursor: step, evidence: subjects }: PageRequest = request.parse(body)
  const [link] = await sql`select generation,token_secret from mychats.channels
    where channel='instagram' and account=${account} and token_secret is not null
      and issue is null and (expires is null or expires>now())`
  if (!link) return { issue: 'permission' }
  const bytes = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    bytes.encode(link.generation),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  async function seal(root: string, after: string) {
    const mac = await crypto.subtle.sign(
      'HMAC',
      key,
      bytes.encode(JSON.stringify([account, post, root, after])),
    )
    return { root, after, proof: btoa(String.fromCharCode(...new Uint8Array(mac))) }
  }
  if (step && (await seal(step.root, step.after)).proof !== step.proof) return { issue: 'cursor' }
  if (subjects) {
    if (step?.after !== 'local' || step.root) return { issue: 'cursor' }
    return { dm: await evidence(account, post, subjects) }
  }
  if (step?.after === 'local') return { issue: 'cursor' }
  const token = await readSecret<Tokens>(sql, link.token_secret)
  if (!step) {
    const [known] = await sql`select 1 from mychats.post_refs where account=${account} and media=${post}`
    if (known) await readPosts(account, token, post)
    else {
      const posts = await media(account, token, true)
      const selected = posts.find((item: { id: string }) => item.id === post)
      if (!selected) throw new Problem('Choose an owned post in MyChats first.')
      if (!selected.owned) return { issue: 'ownership' }
    }
  }
  const root = step?.root ?? ''
  const fields = root
    ? 'id,from,parent_id'
    : 'id,from,text,timestamp,hidden,parent_id,replies.limit(50){id,from,parent_id}'
  const params = new URLSearchParams({ fields, limit: '50' })
  if (step) params.set('after', step.after)
  const edge = root ? root + '/replies' : post + '/comments'
  const url = graphFor('instagram', token, account) + edge + '?' + params
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8500),
    headers: { Authorization: 'Bearer ' + token.access },
  })
  if (res.status === 429) return { issue: 'limited' }
  if ([401, 403].includes(res.status)) return { issue: 'permission' }
  const data = parseJson(await res.text())
  if ([4, 17, 32, 613].includes(data?.error?.code)) return { issue: 'limited' }
  if ([10, 190, 200].includes(data?.error?.code)) return { issue: 'permission' }
  if (!res.ok || data?.error || !Array.isArray(data?.data)) return { issue: 'unavailable' }

  let replyRows = 0
  // Graph usually flattens a thread. Inspect any embedded descendants as
  // evidence for their root only. Never silently skip a truncated subtree.
  function publicState(page: any, parent: string, depth = 0): Evidence {
    if (depth > 12 || (depth && page?.paging?.next)) throw Error()
    if (page?.error || !Array.isArray(page?.data)) return 'unknown'
    let state: Evidence = 'none'
    for (const r of page.data) {
      replyRows++
      const author = graphId(r?.from?.id)
      const child = graphId(r?.id)
      const nested = r?.replies && child ? publicState(r.replies, child, depth + 1) : undefined
      const linked = r?.parent_id == null || graphId(r.parent_id) === parent
      if (linked && (author === account || nested === 'replied')) state = 'replied'
      else if (
        state !== 'replied' &&
        (!linked || !author || (r?.replies && !child) || nested === 'unknown')
      )
        state = 'unknown'
    }
    return state
  }
  async function next(page: any, parent: string) {
    if (page?.paging == null) return undefined
    if (typeof page.paging !== 'object' || Array.isArray(page.paging)) throw Error()
    if (page.paging.next == null) return undefined
    const after = page.paging.cursors?.after
    // A visible comment page can be empty even with a valid continuation.
    // Retain the existing checks for embedded replies and reply continuations.
    if (
      typeof after !== 'string' ||
      !after.trim() ||
      after.length > 4096 ||
      (parent && !page.data?.length)
    )
      throw Error()
    const hints = new URL(page.paging.next).searchParams.getAll('after')
    if (hints.length > 1 || (hints.length === 1 && hints[0] !== after)) throw Error()
    return seal(parent, after)
  }
  try {
    const continuation = await next(data, root)
    if (root) return { public: publicState(data, root), replyRows, next: continuation }
    const comments: Comment[] = []
    for (const row of data.data) {
      const key = graphId(row.id)
      if (row.replies?.error || !key || row.parent_id != null) return { issue: 'unavailable' }
      comments.push({
        id: key,
        person: graphId(row.from?.id),
        at: String(row.timestamp ?? ''),
        text: String(row.text ?? '').slice(0, 160),
        hidden: row.hidden === true,
        public: publicState(row.replies, key),
        more: await next(row.replies, key),
      })
    }
    return { comments, replyRows, next: continuation, local: step ? undefined : await seal('', 'local') }
  } catch {
    return { issue: 'cursor' }
  }
}
