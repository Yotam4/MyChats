import postgres from 'postgres'
import { choose, command, day, windowOpen, type Channel, type Inbound, type Rule } from './engine.ts'
import {
  AccessRevoked,
  Problem,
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
      const dm = ev.kind === 'dm'
      const cmd = dm ? command(ev.body) : undefined
      const late = dm && thread.last_dm && ev.time < +thread.last_dm
      const stopped = cmd === 'stop' || (thread.stopped && (cmd !== 'start' || late))
      const paused = cmd === 'human' || thread.paused
      const last = dm && !late ? new Date(ev.time) : thread.last_dm
      await tx`update mychats.threads set last_dm=${last},destination=${late ? thread.destination : ev.destination},paused=${paused},stopped=${stopped},updated=now() where id=${thread.id}`
      const rules =
        await tx`select * from mychats.rules where enabled and channel=${ev.channel} and account=${ev.account} and updated<=${new Date(ev.time)}`
      const match = choose(rules as unknown as Rule[], ev)
      let reason = stopped
        ? 'Opted out'
        : paused
          ? 'Human takeover'
          : cmd
            ? 'Preferences updated'
            : late
              ? 'Older message'
              : Date.now() - ev.time > lateAfter
                ? 'Delayed event'
                : !ev.body
                  ? 'Non-text message'
                  : !match
                    ? 'No matching rule'
                    : null
      if (!reason && !dm) {
        const [already] =
          await tx`select id from mychats.events where thread=${thread.id} and kind='comment' and media=${ev.media} and reply is not null and action='private' and status in ('queued','sending','accepted','unknown') limit 1`
        if (already) reason = 'Already replied on this media'
      }
      await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status,reason)
    values(${thread.id},${ev.external},${ev.kind},${ev.media},${ev.body},${new Date(ev.time)},${match?.id ?? null},${match?.revision ?? null},${reason ? null : match.reply},${reason ? 'skipped' : 'queued'},${reason})`
    }
  })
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
        select t.channel, count(*) filter (where s.action='private')::int as n,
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
    return { event, thread, token, ref: link.token_secret }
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
async function send20() {
  const lateAfter = await replyWindow(sql)
  for (let i = 0; i < 20; i++) {
    const task = await claim(lateAfter)
    if (task === null) return
    if (!task) continue
    const { event, thread, token } = task
    try {
      const receipt =
        event.action === 'public'
          ? await publicReply(thread.account, token, event.external, event.reply)
          : await send(
              thread.channel,
              token,
              thread.account,
              thread.destination,
              event.kind === 'comment' ? event.external : null,
              event.reply,
            )
      await sql`update mychats.events set status='accepted',reason=null,provider_id=${receipt},finished=now() where id=${event.id}`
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
