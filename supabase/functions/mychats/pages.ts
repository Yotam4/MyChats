import { z } from 'zod'
import { sql } from './store.ts'
import { Problem } from './providers.ts'
import { channels } from './engine.ts'

const uuid = z.string().uuid()
const input = z
  .object({
    view: z.enum(['Automations', 'Inbox', 'Activity', 'Recovery', 'Messages', 'Channels']),
    after: z
      .object({
        time: z.string().regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d{1,6})?([+-]\d\d(:\d\d)?|Z)$/),
        id: uuid,
        priority: z.number().int().optional(),
      })
      .optional(),
    channel: z.enum(channels).optional(),
    thread: uuid.optional(),
    media: z
      .string()
      .regex(/^\d{1,40}$/)
      .optional(),
    query: z.string().trim().max(120).default(''),
    state: z.string().max(20).optional(),
  })
  .strict()
const limit = 24
// Keep PostgreSQL microseconds across page boundaries. JS Date rounds them.
function page(rows: Record<string, any>[], field: 'rules' | 'threads' | 'events') {
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  const next =
    rows.length > limit && last ? { time: last.stamp, id: last.id, priority: last.priority } : null
  return { rules: [], threads: [], events: [], [field]: items.map(({ stamp, ...row }) => row), next }
}
export async function browse(body: unknown) {
  const { view, after, query, media, channel, state, thread } = input.parse(body)
  if (view === 'Channels') return page([], 'rules')
  if (view === 'Automations') {
    if (after && after.priority == null) throw new Problem('Invalid cursor.')
    const rows =
      await sql`select r.id,r.name,r.channel,r.trigger,r.media,r.mode,r.priority,r.enabled,r.revision,
   r.follow_gate,r.unlock_title,r.keywords[1:3] as keywords,r.updated::text as stamp,
   (select count(*)::int from mychats.events e where e.rule_id=r.id and e.status='accepted') as accepted
   from mychats.rules r join mychats.channels c on c.channel=r.channel
   where (r.account is null or r.account=c.account)
   ${channel ? sql`and r.channel=${channel}` : sql``}
   ${media ? sql`and r.channel='instagram' and r.trigger='comment' and r.account=c.account and r.media in ('',${media})` : sql``}
   ${query ? sql`and strpos(lower(r.name||' '||array_to_string(r.keywords,' ')),lower(${query}))>0` : sql``}
   ${after ? sql`and (r.priority,r.updated,r.id)<(${after.priority!},${after.time}::text::timestamptz,${after.id}::uuid)` : sql``}
   order by r.priority desc,r.updated desc,r.id desc limit ${limit + 1}`
    return page(rows, 'rules')
  }
  if (view === 'Inbox') {
    const rows =
      await sql`select t.id,t.label,t.channel,t.paused,t.stopped,t.updated,t.last_dm,t.updated::text as stamp,
   (select left(coalesce(nullif(e.body,''),e.reply),100) from mychats.events e where e.thread=t.id order by e.created desc,e.id desc limit 1) as snippet
   from mychats.threads t join mychats.channels c using(channel,account)
   where true ${channel ? sql`and t.channel=${channel}` : sql``}
   ${query ? sql`and strpos(lower(t.label),lower(${query}))>0` : sql``}
   ${after ? sql`and (t.updated,t.id)<(${after.time}::text::timestamptz,${after.id}::uuid)` : sql``}
   order by t.updated desc,t.id desc limit ${limit + 1}`
    return page(rows, 'threads')
  }
  if (view === 'Messages') {
    const id = uuid.parse(thread)
    const people =
      await sql`select t.id,t.label,t.channel,t.paused,t.stopped,t.updated,t.last_dm from mychats.threads t join mychats.channels c using(channel,account) where t.id=${id}`
    if (!people.length) throw new Problem('Conversation unavailable.', 404)
    const rows =
      await sql`select e.id,e.kind,e.thread,e.occurred,e.body,e.reply,e.reason,e.status,e.unlock_button,e.created::text as stamp from mychats.events e
 join mychats.threads t on t.id=e.thread join mychats.channels c using(channel,account)
 where e.thread=${id} ${after ? sql`and (e.created,e.id)<(${after.time}::text::timestamptz,${after.id}::uuid)` : sql``}
 order by e.created desc,e.id desc limit ${limit + 1}`
    return { ...page(rows, 'events'), threads: people }
  }
  const review = view === 'Recovery'
  const rows = await sql`select e.id,e.thread,e.kind,e.occurred,e.reason,e.status,e.rule_id,
   t.label,t.channel,t.last_dm,t.stopped,t.paused,
   ${review ? sql`left(e.body,180) as body,e.media,e.outcome,e.occurred::text as stamp` : sql`e.created::text as stamp,r.name as rule_name`}
 from mychats.events e join mychats.threads t on t.id=e.thread join mychats.channels c using(channel,account)
 ${review ? sql`` : sql`left join mychats.rules r on r.id=e.rule_id`}
 where true
 ${
   review
     ? sql`and e.kind<>'manual' and e.status not in ('queued','sending')
  ${state === 'closed' ? sql`and e.outcome<>'open'` : state === 'all' ? sql`` : sql`and e.outcome='open' and e.status<>'accepted'`}
  ${media ? sql`and t.channel='instagram' and e.kind='comment' and e.media=${media}` : sql``}
  ${query ? sql`and strpos(lower(concat_ws(' ',e.body,e.reason,e.media,t.label)),lower(${query}))>0` : sql``}
  ${after ? sql`and (e.occurred,e.id)<(${after.time}::text::timestamptz,${after.id}::uuid)` : sql``}
  order by e.occurred desc,e.id desc`
     : sql`
  ${state ? sql`and e.status=${state}` : sql``}
  ${after ? sql`and (e.created,e.id)<(${after.time}::text::timestamptz,${after.id}::uuid)` : sql``}
  order by e.created desc,e.id desc`
 } limit ${limit + 1}`
  const contacts = new Map()
  for (const r of rows.slice(0, limit)) {
    contacts.set(r.thread, {
      id: r.thread,
      label: r.label,
      channel: r.channel,
      last_dm: r.last_dm,
      stopped: r.stopped,
      paused: r.paused,
    })
  }
  return {
    ...page(
      rows.map(({ label, channel, last_dm, stopped, paused, ...row }) => row),
      'events',
    ),
    threads: [...contacts.values()],
  }
}
export async function caseDetail(key: unknown) {
  const [row] =
    await sql`select e.id,e.kind,e.thread,e.body,e.reply,e.unlock_button,e.status,e.reason,e.media,e.occurred,e.outcome,e.review_note,
 json_build_object('id',t.id,'label',t.label,'channel',t.channel,'last_dm',t.last_dm,'stopped',t.stopped) as contact,
 exists(select 1 from mychats.events a where a.thread=e.thread and a.id<>e.id and a.reply is not null
 and a.status in ('queued','sending','accepted','unknown') and (a.occurred>=e.occurred or (e.media<>'' and a.media=e.media))) as related
 from mychats.events e join mychats.threads t on t.id=e.thread join mychats.channels c using(channel,account)
 where e.id=${uuid.parse(key)} and e.kind<>'manual' and e.status not in ('queued','sending')`
  if (!row) throw new Problem('Recovery case unavailable or expired.', 404)
  return row
}
