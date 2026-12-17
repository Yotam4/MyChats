import postgres from 'postgres'
import {
  choose,
  command,
  day,
  finalOf,
  openingOf,
  parseTap,
  sameWords,
  windowOpen,
  type Channel,
  type Inbound,
  type Message,
  type Rule,
} from './engine.ts'
import {
  AccessRevoked,
  Problem,
  Rejected,
  Throttled,
  Transient,
  publicReply,
  send,
  renew,
  type Tokens,
  type Config,
} from './providers.ts'

export type DB = postgres.Sql | postgres.TransactionSql
export const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, {
  prepare: false,
  max: 3,
  idle_timeout: 10,
  connect_timeout: 7,
  onnotice: () => {},
})
export async function readSecret<T>(db: DB, id: string): Promise<T> {
  const [row] = await db`select decrypted_secret from vault.decrypted_secrets where id=${id}`
  if (!row) throw new Problem('Configure the channel first.')
  return JSON.parse(row.decrypted_secret)
}
export async function saveSecret(db: DB, value: unknown, old?: string) {
  const [row] = await db`select vault.create_secret(${JSON.stringify(value)}) as id`
  if (old) await db`delete from vault.secrets where id=${old}`
  return row.id
}
export async function markRevoked(ref: string, err: unknown) {
  if (err instanceof AccessRevoked) {
    await sql`update mychats.channels set issue=${err.message} where token_secret=${ref}`
  }
}
export async function renewToken(channel: Channel) {
  await sql.begin(async (tx) => {
    const [link] = await tx`select * from mychats.channels where channel=${channel} for update`
    if (
      link.instagram_login === 'unified' ||
      !link.token_secret ||
      !link.expires ||
      +link.expires > Date.now() + 8 * 3600000
    )
      return
    const cfg = await readSecret<Config>(tx, link.app_secret)
    const token = await readSecret<Tokens>(tx, link.token_secret)
    const grant = await renew(channel, cfg, token)
    if ('account' in grant && grant.account !== link.account)
      throw new Problem('Account changed. Reconnect.')
    const ref = await saveSecret(tx, grant.tokens, link.token_secret)
    await tx`update mychats.channels set token_secret=${ref},expires=${grant.expires},issue=null where channel=${channel}`
  })
}
// How late an automated reply may still go out (operator setting, 1 h – 7 d).
export async function replyWindow(db: DB): Promise<number> {
  const [row] =
    await db`select extract(epoch from reply_window)::float8 * 1000 as ms from mychats.settings`
  return row ? +row.ms : 24 * 3600000
}
export async function ingest(events: Inbound[]) {
  await sql.begin(async (tx) => {
    const lateAfter = await replyWindow(tx)
    for (const ev of events) {
      const [link] =
        await tx`select account from mychats.channels where channel=${ev.channel} and token_secret is not null and account=${ev.account} for share`
      if (!link || ev.time > Date.now() + 60000 || ev.time < Date.now() - 7 * day) continue
      const [thread] =
        await tx`insert into mychats.threads as t(channel,account,person,label,destination)
     values(${ev.channel},${ev.account},${ev.person},${ev.label},${ev.destination})
     on conflict(channel,account,person) do update set label=case when excluded.label=excluded.person then t.label else excluded.label end returning *`
      const [prev] =
        await tx`select id,status from mychats.events where thread=${thread.id} and kind=${ev.kind} and external=${ev.external}`
      if (prev?.status === 'held' && Date.now() - ev.time <= lateAfter) {
        // Still waiting in a catch-up nobody confirmed, and recent enough to answer live:
        // answer it live. A late duplicate of an old comment stays with the catch-up.
        const [taken] =
          await tx`delete from mychats.events where id=${prev.id} and status='held' returning id`
        if (!taken) continue
      } else if (prev) continue
      // A tap is the person writing to us: it opens the reply window like a DM.
      const dm = ev.kind !== 'comment'
      const cmd = ev.kind === 'dm' ? command(ev.body) : undefined
      const late = dm && thread.last_dm && ev.time < +thread.last_dm
      const stopped = cmd === 'stop' || (thread.stopped && (cmd !== 'start' || late))
      const paused = cmd === 'human' || thread.paused
      const last = dm && !late ? new Date(ev.time) : thread.last_dm
      await tx`update mychats.threads set last_dm=${last},destination=${late ? thread.destination : ev.destination},paused=${paused},stopped=${stopped},updated=now() where id=${thread.id}`
      const held = stopped
        ? 'Opted out'
        : paused
          ? 'Human takeover'
          : cmd
            ? 'Preferences updated'
            : late
              ? 'Older message'
              : Date.now() - ev.time > lateAfter
                ? 'Delayed event'
                : null
      if (ev.kind === 'tap') {
        await tap(tx, ev, thread.id, held)
        continue
      }
      // A typed button title counts as the tap.
      if (!held && ev.kind === 'dm' && ev.body && (await typedTap(tx, ev, thread.id))) continue
      const rules =
        await tx`select * from mychats.rules where enabled and channel=${ev.channel} and account=${ev.account} and updated<=${new Date(ev.time)}`
      const match = choose(rules as unknown as Rule[], ev)
      let reason = held ?? (!ev.body ? 'Non-text message' : !match ? 'No matching rule' : null)
      if (!reason && !dm) {
        const [already] =
          await tx`select id from mychats.events where thread=${thread.id} and kind='comment' and media=${ev.media} and reply is not null and action='private' and status in ('queued','sending','accepted','unknown') limit 1`
        if (already) reason = 'Already replied on this media'
      }
      const send = reason ? null : firstMessage(match)
      await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,message,status,reason)
    values(${thread.id},${ev.external},${ev.kind},${ev.media},${ev.body},${new Date(ev.time)},${match?.id ?? null},${match?.revision ?? null},${send?.message.text ?? null},${send?.step ?? null},${send?.message.buttons ? tx.json(send.message) : null},${reason ? 'skipped' : 'queued'},${reason})`
      if (send?.step === 'open') await startFlow(tx, thread.id, match.id!)
    }
  })
}
// The first message an automation sends: its opening, or the final message.
export function firstMessage(rule: Rule) {
  const open = openingOf(rule)
  if (open) return { step: 'open' as const, message: open }
  return { step: rule.steps ? ('final' as const) : null, message: finalOf(rule) }
}
// An opening message (re)starts the person's steps: a new comment starts over.
export async function startFlow(db: DB, thread: string, rule: string) {
  // The real time, not the transaction's start: a tap's link queued while this waited on
  // the lock must count as older than these steps.
  await db`insert into mychats.flows(thread,rule_id,stage,started) values(${thread},${rule},'opened',clock_timestamp())
    on conflict(thread,rule_id) do update set stage='opened',taps=0,started=clock_timestamp(),updated=now()`
}
type Reply = { step: 'final'; message: Message } | { reason: string }
// Lock this person's steps in an automation, so taps that arrive together are answered in turn.
async function lockFlow(db: DB, thread: string, rule: string) {
  await db`insert into mychats.flows(thread,rule_id,stage) values(${thread},${rule},'opened')
    on conflict do nothing`
  const [flow] =
    await db`select * from mychats.flows where thread=${thread} and rule_id=${rule} for update`
  return flow
}
// The link is out, or on its way, since the steps last started.
async function linkSent(db: DB, thread: string, rule: string, since: Date) {
  const [sent] = await db`select 1 from mychats.events where thread=${thread} and rule_id=${rule}
    and step='final' and status in ('queued','sending','accepted','unknown') and created>=${since} limit 1`
  return !!sent
}
// What a tap on an automation's button gets. Taps follow the live version of the automation.
async function answerTap(db: DB, thread: string, step: string, rule?: Rule): Promise<Reply> {
  if (!rule?.enabled || !rule.id) return { reason: 'Automation turned off' }
  const flow = await lockFlow(db, thread, rule.id)
  if (step !== 'open' || !rule.steps?.open) return { reason: 'Button no longer in this automation' }
  // A link that was skipped or failed does not count: the next tap sends it.
  if (await linkSent(db, thread, rule.id, flow.started)) return { reason: 'Link already sent' }
  if (rule.steps.gate) return { reason: 'Follow check not available yet' }
  return { step: 'final', message: finalOf(rule) }
}
// Taps that are answered by design with nothing.
export const QUIET_TAPS = new Set(['Link already sent'])
async function queueTap(
  db: DB,
  thread: string,
  ev: Inbound,
  kind: 'tap' | 'dm',
  rule: Rule | undefined,
  out: Reply | { reason: string },
) {
  const queued = 'step' in out
  // A tap that is meant to get no answer (they already have the link) needs nothing from
  // the owner. Any other unanswered tap waits in review.
  const quiet = !queued && QUIET_TAPS.has(out.reason)
  await db`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,message,status,reason,outcome,review_note)
    values(${thread},${ev.external},${kind},'',${ev.body},${new Date(ev.time)},${rule?.id ?? null},${rule?.revision ?? null},
      ${queued ? out.message.text : null},${queued ? out.step : null},${queued && out.message.buttons ? db.json(out.message) : null},
      ${queued ? 'queued' : 'skipped'},${queued ? null : out.reason},${quiet ? 'resolved' : 'open'},
      ${quiet ? 'Tap: ' + out.reason : null})`
}
async function tap(db: DB, ev: Inbound, thread: string, held: string | null) {
  const button = parseTap(ev.payload)
  const [rule] = button
    ? await db`select * from mychats.rules where id=${button.rule} and channel=${ev.channel} and account=${ev.account}`
    : []
  const out: Reply = held
    ? { reason: held }
    : !button
      ? { reason: 'Not a MyChats button' }
      : await answerTap(db, thread, button.step, rule as Rule | undefined)
  await queueTap(db, thread, ev, 'tap', rule as Rule | undefined, out)
}
// A DM that spells out the button this person is waiting on counts as tapping it: only
// after their opening message went out, and within the 7 days a private reply allows.
async function typedTap(db: DB, ev: Inbound, thread: string) {
  const waiting = await db`select r.* from mychats.flows f join mychats.rules r on r.id=f.rule_id
    where f.thread=${thread} and f.stage='opened' and r.enabled and r.steps is not null
      and f.started > now() - interval '7 days'
      and exists(select 1 from mychats.events o where o.thread=f.thread and o.rule_id=f.rule_id
        and o.step='open' and o.status='accepted' and o.claimed>=f.started)
    order by f.updated desc limit 5`
  const rule = (waiting as unknown as Rule[]).find(
    (r) => r.steps?.open && sameWords(ev.body, r.steps.open.button),
  )
  if (!rule) return false
  await queueTap(db, thread, ev, 'dm', rule, await answerTap(db, thread, 'open', rule))
  return true
}
export async function manual(threadId: string, reply: string, requestId: string) {
  await sql.begin(async (tx) => {
    const [thread] =
      await tx`select t.* from mychats.threads t join mychats.channels c using(channel,account) where t.id=${threadId} and c.token_secret is not null for update of t`
    if (!thread || thread.stopped || !windowOpen(thread.channel, +thread.last_dm))
      throw new Problem('No open reply window for this contact.')
    await tx`update mychats.threads set paused=true,updated=now() where id=${thread.id}`
    await tx`insert into mychats.events(thread,external,kind,body,occurred,reply,status) values(${thread.id},${requestId},'manual','',now(),${reply},'queued') on conflict do nothing`
  })
}
export const LIVE_BUDGET = 740
export const CATCH_UP_BUDGET = 700
// Public replies under old comments: few enough an hour not to look like spam.
export const PUBLIC_BUDGET = 60
// Messages in an open conversation (taps, DMs): Meta's Send API allows 100 a second, so
// this cap only guards against runaway loops. It never takes from the private-reply budget.
export const DM_BUDGET = 6000
// Meta's limit for a private reply to a comment.
const PRIVATE_REPLY_LIMIT = 7 * day - 60000
const BACKOFF = [1, 5, 15].map((m) => m * 60000)
const MAX_ATTEMPTS = 3
async function claim(lateAfter: number) {
  return await sql.begin(async (tx) => {
    // Live replies (lane 0) always go before catch-up (lane 1). A channel near Meta's
    // 750 private replies per hour keeps headroom: catch-up stops at 700, live at 740.
    const [event] = await tx`
      with used as (
        select t.channel, count(*) filter (where s.action='private' and s.kind='comment')::int as n,
          count(*) filter (where s.action='private' and s.kind<>'comment')::int as d,
          count(*) filter (where s.action='public')::int as p
        from mychats.events s
        join mychats.threads t on t.id=s.thread
        where s.claimed > now() - interval '1 hour' and s.status in ('accepted','sending','unknown')
        group by t.channel
      )
      select e.* from mychats.events e
      join mychats.threads t on t.id=e.thread
      join mychats.channels c on c.channel=t.channel
      left join used u on u.channel=t.channel
      left join mychats.batches b on b.id=e.batch
      where e.status='queued'
        and (e.batch is null or b.status='sending')
        and (e.next_attempt is null or e.next_attempt <= now())
        and (c.throttled_until is null or c.throttled_until <= now())
        and case when e.action = 'public' then coalesce(u.p, 0) < ${PUBLIC_BUDGET}::int
          when e.kind <> 'comment' then coalesce(u.d, 0) < ${DM_BUDGET}::int
          else coalesce(u.n, 0) < case when e.lane = 0 then ${LIVE_BUDGET}::int else ${CATCH_UP_BUDGET}::int end end
      -- Live first, then private before public ('private' < 'public'), oldest comment first.
      order by e.lane, e.action, e.occurred, e.id
      for update of e skip locked limit 1`
    if (!event) return null
    const [thread] = await tx`select * from mychats.threads where id=${event.thread} for update`
    const [link] = await tx`select * from mychats.channels where channel=${thread.channel} for share`
    const automatic = event.kind !== 'manual'
    const comment = event.kind === 'comment'
    let reason: string | null = null
    if (
      !link.token_secret ||
      link.account !== thread.account ||
      link.issue ||
      (link.expires && +link.expires < Date.now())
    )
      reason = 'Reconnect channel'
    else if (thread.stopped || (automatic && thread.paused)) reason = 'Contact paused'
    else if (
      // Catch-up was confirmed by the owner: only Meta's own limit applies, none for public replies.
      (event.batch
        ? event.action === 'private' && Date.now() - +event.occurred > PRIVATE_REPLY_LIMIT
        : Date.now() - +event.occurred > lateAfter) ||
      (!comment && !windowOpen(thread.channel, +thread.last_dm))
    )
      reason = 'Reply expired'
    if (automatic && !event.batch && !reason) {
      const [live] =
        await tx`select id from mychats.rules where id=${event.rule_id} and enabled for share`
      if (!live) reason = 'Automation turned off'
    }
    if (!reason && thread.channel === 'tiktok') {
      const [quota] =
        await tx`select count(*) as count from mychats.events where thread=${thread.id} and status in ('accepted','sending','unknown') and claimed>now()-interval '48 hours'`
      if (+quota.count >= 10) reason = 'TikTok reply limit'
    }
    if (reason) {
      await tx`update mychats.events set status='skipped',reason=${reason} where id=${event.id}`
      return false
    }
    const token = await readSecret<Tokens>(tx, link.token_secret)
    await tx`update mychats.events set status='sending',claimed=now() where id=${event.id}`
    return { event, thread, token, ref: link.token_secret, link }
  })
}
// A catch-up is done once nothing of it is waiting or in flight.
export async function finishBatches() {
  // A send that was retrying when its catch-up ended (e.g. cancelled) must not stay queued.
  await sql`update mychats.events e set status='skipped',reason='Catch-up cancelled',outcome='resolved',
    review_note='Catch-up: cancelled'
    from mychats.batches b where b.id=e.batch and e.status='queued'
    and b.status in ('cancelled','done','failed')`
  await sql`update mychats.batches b set status='done',finished=now() where status='sending'
    and not exists(select 1 from mychats.events where batch=b.id and status in ('queued','sending'))`
}
export async function drain() {
  try {
    await send20()
  } finally {
    await finishBatches()
  }
}
// Instagram refused buttons in a private reply in the last week: send text, then try again.
const recently = (at: Date | null) => !!at && Date.now() - +at < 7 * day
// A message without buttons: a tap button becomes "Reply …", links go into the text.
export function plainText(m: Message) {
  const lines = (m.buttons ?? []).map((b) =>
    'url' in b ? b.title + ': ' + b.url : 'Reply "' + b.title + '" to get it',
  )
  return lines.length ? m.text + '\n\n' + lines.join('\n') : m.text
}
async function send20() {
  const lateAfter = await replyWindow(sql)
  for (let i = 0; i < 20; i++) {
    const task = await claim(lateAfter)
    if (task === null) return
    if (!task) continue
    const { event, thread, token, link } = task
    try {
      const privateReply = event.kind === 'comment' && event.action === 'private'
      const message: Message = event.message ?? { text: event.reply }
      const deliver = (m: Message) =>
        send(
          thread.channel,
          token,
          thread.account,
          thread.destination,
          event.kind === 'comment' ? event.external : null,
          m,
        )
      const asText = async (m: Message) => {
        const text = plainText(m)
        const id = await deliver({ text })
        await sql`update mychats.events set reply=${text},message=null where id=${event.id}`
        return id
      }
      let receipt: string
      if (event.action === 'public')
        receipt = await publicReply(thread.account, token, event.external, event.reply)
      else if (privateReply && message.buttons && recently(link.buttons_rejected))
        receipt = await asText(message)
      else
        try {
          receipt = await deliver(message)
        } catch (e) {
          // Instagram may not take buttons in a private reply. Nothing went out: send text.
          if (!(e instanceof Rejected) || !privateReply || !message.buttons) throw e
          receipt = await asText(message)
          // Only a tap button tells us about buttons in private replies: a refused link
          // (one bad URL) falls back for this message alone.
          if (message.buttons.every((b) => !('url' in b)))
            await sql`update mychats.channels set buttons_rejected=now() where channel=${thread.channel}`
        }
      await sql`update mychats.events set status='accepted',reason=null,provider_id=${receipt},finished=now() where id=${event.id}`
      if (event.step === 'final' && event.rule_id)
        // A link from before a new comment does not end the steps that comment started.
        await sql`update mychats.flows set stage='done',updated=now() where thread=${thread.id} and rule_id=${event.rule_id}
          and started<=${event.created}`
      await sql`update mychats.channels set throttle_hits=0 where channel=${thread.channel} and throttle_hits>0`
    } catch (e) {
      await markRevoked(task.ref, e)
      if (e instanceof Throttled) {
        // Meta refused the call: pause the whole channel, then send this reply again.
        await sql.begin(async (tx) => {
          const [link] = await tx`update mychats.channels set throttle_hits=least(throttle_hits+1, 100)
            where channel=${thread.channel} returning throttle_hits`
          const wait = e.wait ?? BACKOFF[Math.min(link.throttle_hits, BACKOFF.length) - 1]
          const until = new Date(Date.now() + wait)
          await tx`update mychats.channels set throttled_until=${until} where channel=${thread.channel}`
          await tx`update mychats.events set status='queued',next_attempt=${until},reason=${e.message} where id=${event.id}`
        })
        continue
      }
      if (e instanceof Transient && event.attempts + 1 < MAX_ATTEMPTS) {
        const until = new Date(Date.now() + BACKOFF[event.attempts])
        await sql`update mychats.events set status='queued',attempts=attempts+1,next_attempt=${until},reason=${e.message} where id=${event.id}`
        continue
      }
      const known = e instanceof Problem
      const reason =
        e instanceof Transient
          ? 'Provider unavailable after ' + MAX_ATTEMPTS + ' tries.'
          : known
            ? e.message
            : 'Check the provider inbox before responding'
      await sql`update mychats.events set finished=now(),attempts=attempts+1,status=${known ? 'failed' : 'unknown'},reason=${reason} where id=${event.id}`
    }
  }
}
export async function recover() {
  const expiring =
    await sql`select channel,generation from mychats.channels where token_secret is not null and instagram_login is distinct from 'unified' and expires<now()+interval '8 hours'`
  for (const { channel, generation } of expiring) {
    try {
      await renewToken(channel)
    } catch {
      await sql`update mychats.channels set issue='Token refresh failed. Reconnect.' where channel=${channel} and generation=${generation}`
    }
  }
  await drain()
}

// An explicitly requested, limited import. Does not enter the matcher, update a DM
// deadline or queue a send. Preserve original times and existing decisions on rescan.
export async function discover(account: string, post: string, items: Record<string, any>[]) {
  const now = Date.now()
  const candidates = items.flatMap((item) => {
    const actor = item.from?.id
    const occurred = Date.parse(item.timestamp)
    if (
      !actor ||
      String(actor) === account ||
      !item.id ||
      !Number.isFinite(occurred) ||
      occurred > now - 3600000 ||
      occurred < now - 30 * day
    )
      return []
    return [
      {
        person: String(actor),
        label: item.from.username || String(actor),
        external: String(item.id),
        body: String(item.text ?? '').slice(0, 10000),
        occurred: new Date(occurred).toISOString(),
      },
    ]
  })
  return await sql.begin(async (tx) => {
    const [current] =
      await tx`select account from mychats.channels where channel='instagram' and account=${account} and token_secret is not null for share`
    if (!current) throw new Problem('Account changed. Refresh the workspace.')
    // One thread upsert per person. A rescan does not change existing decisions
    // or create a new reply window. Use RETURNING to see newly created threads.
    const imported = await tx`
      with input as (
        select * from jsonb_to_recordset(${JSON.stringify(candidates)}::text::jsonb)
          as x(person text,label text,external text,body text,occurred timestamptz)
      ), people as (
        insert into mychats.threads as t(channel,account,person,label,destination,updated)
        select distinct on(person) 'instagram',${account},person,label,person,occurred
          from input order by person,occurred desc,external
        on conflict(channel,account,person) do update set updated=greatest(t.updated,excluded.updated)
        returning id,person
      )
      insert into mychats.events(thread,external,kind,media,body,occurred,status,reason)
        select p.id,i.external,'comment',${post},i.body,i.occurred,'skipped','Imported for review'
        from input i join people p using(person)
      on conflict(thread,kind,external) do nothing returning id`
    return {
      scanned: items.length,
      added: imported.length,
      skipped: items.length - candidates.length,
      known: candidates.length - imported.length,
    }
  })
}
