import postgres from 'postgres'
import { track } from './links.ts'
import {
  choicesOf,
  choose,
  chooseOther,
  command,
  day,
  finalOf,
  hasChoice,
  nudgeOf,
  openingOf,
  remindOf,
  plainText,
  isQuestion,
  publicOnly,
  publicReplyOf,
  parseTap,
  sameWords,
  tapPayload,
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
  follows,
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
  // The database takes 60 in all, and a spike runs many workers. Tests set 1: their in-process database runs every connection in one session.
  max: +(Deno.env.get('DB_CONNECTIONS') ?? 2),
  idle_timeout: 10,
  // At its default of 100 waiting queries the client loses track of a transaction that starts
  // right then, and later writes land inside it (tests/pile-up.mjs).
  max_pipeline: 1e6,
  // Nothing here waits inside a transaction for long: the database ends one left open.
  connection: { idle_in_transaction_session_timeout: 10000 },
  connect_timeout: 7,
  onnotice: () => {},
})
// In a spike the database can be out of connections for a moment. It refused before running
// anything, so waiting and asking again is safe; giving up would lose a webhook or a receipt.
export async function patiently<T>(run: () => PromiseLike<T>): Promise<T> {
  for (let tries = 0; ; tries++)
    try {
      return await run()
    } catch (e) {
      if ((e as { code?: string })?.code !== '53300' || tries >= 9) throw e
      await new Promise((done) => setTimeout(done, 200 + Math.random() * 600))
    }
}
// The same database, asked patiently: for everything between taking a message and recording what
// became of it. Await each query; it does not build fragments.
const steady = Object.assign(
  (strings: TemplateStringsArray, ...values: never[]) => patiently(() => sql(strings, ...values)),
  { begin: (run: (tx: DB) => Promise<unknown>) => patiently(() => sql.begin(run)), json: sql.json },
) as unknown as typeof sql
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
        await tx`select account,label from mychats.channels where channel=${ev.channel} and token_secret is not null and account=${ev.account} for share`
      if (!link || ev.time > Date.now() + 60000 || ev.time < Date.now() - 7 * day) continue
      const live = async () => {
        const rules =
          (await tx`select * from mychats.rules where enabled and channel=${ev.channel} and account=${ev.account} and updated<=${new Date(ev.time)}`) as unknown as Rule[]
        return ev.parent ? rules.filter((r) => r.mode !== 'any') : rules
      }
      // Replies under a comment are people talking: no answer and no trace. Only someone a
      // catch-up asked to comment again, answering under their own comment with the keyword, counts.
      if (ev.parent) {
        const [asked] = await tx`select 1 from mychats.events e join mychats.threads t on t.id=e.thread
          where t.channel=${ev.channel} and t.account=${ev.account} and t.person=${ev.person}
            and e.kind='comment' and e.external=${ev.parent} and e.batch is not null
            and e.action='public' and e.status in ('accepted','unknown') limit 1`
        if (!asked || !choose(await live(), ev)) continue
      }
      const [thread] =
        await tx`insert into mychats.threads as t(channel,account,person,label,destination)
     values(${ev.channel},${ev.account},${ev.person},${ev.label},${ev.destination})
     on conflict(channel,account,person) do update set label=case when excluded.label=excluded.person then t.label else excluded.label end returning *`
      const [prev] =
        await tx`select id,status from mychats.events where thread=${thread.id} and kind=${ev.kind} and external=${ev.external}`
      if (prev?.status === 'held' && Date.now() - ev.time <= lateAfter && choose(await live(), ev)) {
        // Still waiting in a catch-up nobody confirmed, recent enough and with an automation:
        // answer it live. Any other late duplicate stays with the catch-up.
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
      const rules = await live()
      const caught = choose(rules, ev)
      // None of the keywords: a public reply for the other comments, except under a question.
      const other = caught || ev.parent ? undefined : chooseOther(rules, ev)
      const question = !!other && isQuestion(ev.body)
      const match = caught ?? (question ? undefined : other)
      // The owner is chatting with them: a word they type is part of that chat. A comment or a
      // tapped button still gets its answer.
      const chatting = ev.kind === 'dm' && ev.time < +(thread.quiet_until ?? 0)
      let reason =
        held ??
        (!ev.body
          ? 'Non-text message'
          : !match
            ? 'No matching rule'
            : chatting
              ? 'You were chatting'
              : null)
      // Only a public reply, no DM. After one, a comment that asks for a DM still gets it.
      const only = !!match && (!caught || publicOnly(match))
      if (!reason && !dm) {
        const [already] =
          await tx`select id from mychats.events where thread=${thread.id} and kind='comment' and media=${ev.media} and reply is not null and (action='private' or ${only}::boolean) and status in ('queued','sending','accepted','unknown') limit 1`
        if (already) reason = 'Already replied on this media'
      }
      if (reason === 'No matching rule' && ev.kind === 'comment') {
        // The post is being caught up right now: this comment joins, or it would be missed again.
        const [open] = await tx`select id,status from mychats.batches where media=${ev.media}
          and status in ('waiting','scanning','checking','ready') for share`
        if (open) {
          await tx`insert into mychats.events(thread,external,kind,media,body,occurred,status,batch,answered)
            values(${thread.id},${ev.external},'comment',${ev.media},${ev.body},${new Date(ev.time)},'held',${open.id},
              ${open.status === 'ready' ? 'none' : null})`
          continue
        }
      }
      if (question && reason === 'No matching rule') reason = 'A question, left for you'
      if (only) {
        // One that gets no public reply needs nothing from the owner: it stays out of review.
        await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,action,status,reason,outcome,review_note)
          values(${thread.id},${ev.external},${ev.kind},${ev.media},${ev.body},${new Date(ev.time)},${match.id!},${match.revision ?? null},
            ${reason ? null : publicReplyOf(match, Math.random(), caught ? match.public_replies : match.other_replies)},${caught ? null : 'other'},'public',${reason ? 'skipped' : 'queued'},${reason},
            ${reason ? 'resolved' : 'open'},${reason ? 'Public reply: ' + reason : null})`
        continue
      }
      const send = reason ? null : firstMessage(match)
      await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,message,status,reason)
    values(${thread.id},${ev.external},${ev.kind},${ev.media},${ev.body},${new Date(ev.time)},${match?.id ?? null},${match?.revision ?? null},${send?.message.text ?? null},${send?.step ?? null},${send?.message.buttons ? tx.json(send.message) : null},${reason ? 'skipped' : 'queued'},${reason})`
      if (send?.step === 'open') await startFlow(tx, thread.id, match.id!)
      // Reply publicly too: only next to a DM that is going out, so never on a repeat comment.
      let out = send && !dm ? publicReplyOf(match) : null
      // One public reply per person and post: an earlier comment of theirs may have one.
      if (out) {
        const [shown] =
          await tx`select 1 from mychats.events where thread=${thread.id} and media=${ev.media}
            and action='public' and status in ('queued','sending','accepted','unknown') limit 1`
        if (shown) out = null
      }
      if (out)
        await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status,action)
          values(${thread.id},${ev.external},'public',${ev.media},'',${new Date(ev.time)},${match.id!},${match.revision ?? null},${out},'queued','public')
          on conflict do nothing`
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
    on conflict(thread,rule_id) do update set stage='opened',taps=0,choice=0,started=clock_timestamp(),updated=now()`
  // A follow check still waiting from before belongs to the old steps: it would only hold
  // up the first tap on the new opening.
  await db`update mychats.events set status='skipped',reason='Steps started over',outcome='resolved',
    review_note='Tap: Steps started over',finished=now()
    where thread=${thread} and rule_id=${rule} and status='queued' and step in ('gate','follow','again')`
}
// Instagram can be slow to show a new follow, so this tap on "I followed" gets the link anyway:
// a real follower is never left without it.
export const GATE_TAPS = 3
// A tap is checked at once, so a follower gets the link right away. Instagram can take a
// moment to show a new follow: "not yet" after "I followed" is checked again this much later.
export const GATE_WAIT = 5000
export const RECHECK = 'Checking the follow again'
type Reply =
  { step: 'final'; message: Message; choice: number } | { step: 'gate'; due: Date } | { reason: string }
// Lock this person's steps in an automation, so taps that arrive together are answered in turn.
async function lockFlow(db: DB, thread: string, rule: string) {
  await db`insert into mychats.flows(thread,rule_id,stage) values(${thread},${rule},'opened')
    on conflict do nothing`
  const [flow] =
    await db`select * from mychats.flows where thread=${thread} and rule_id=${rule} for update`
  return flow
}
// The link is out, or on its way, since the steps last started: any choice's, or one choice's.
async function linkSent(
  db: DB,
  thread: string,
  rule: string,
  since: Date,
  except?: string,
  choice?: number,
) {
  const [sent] = await db`select 1 from mychats.events where thread=${thread} and rule_id=${rule}
    and step='final' and status in ('queued','sending','accepted','unknown') and created>=${since}
    and (${choice ?? null}::int is null or coalesce(choice,0)=${choice ?? null}::int)
    and id<>coalesce(${except ?? null}::uuid,'00000000-0000-0000-0000-000000000000'::uuid) limit 1`
  return !!sent
}
// What a tap on an automation's button gets. Taps follow the live version of the automation.
// An opening button is one choice: each choice's reply goes once per run of the steps.
async function answerTap(db: DB, thread: string, step: string, rule?: Rule, choice = 0): Promise<Reply> {
  if (!rule?.enabled || !rule.id) return { reason: 'Automation turned off' }
  const flow = await lockFlow(db, thread, rule.id)
  const gate = rule.steps?.gate
  const set = (stage: string, taps = flow.taps, waiting = flow.choice) =>
    db`update mychats.flows set stage=${stage},taps=${taps},choice=${waiting},updated=now() where thread=${thread} and rule_id=${rule.id!}`
  if (step === 'open' ? !rule.steps?.open || !hasChoice(rule, choice) : !gate)
    return { reason: 'Button no longer in this automation' }
  // "I followed" asks for the choice that waits. A link that was skipped or failed does not
  // count: the next tap sends it.
  const want = step === 'open' ? choice : hasChoice(rule, flow.choice) ? flow.choice : 0
  if (await linkSent(db, thread, rule.id, flow.started, undefined, want))
    return { reason: 'Link already sent' }
  const link: Reply = { step: 'final', message: finalOf(rule, want), choice: want }
  // A reminder being sent checks the follow too, and may send the link. A link on its way
  // (a check that found the follow) still counts: the choice tapped meanwhile goes after it.
  const [checking] = await db`select 1 from mychats.events where thread=${thread} and rule_id=${rule.id}
    and (step in ('gate','follow','again') and status in ('queued','sending')
      or kind='followup' and step<>'recheck' and status='sending' and created>=${flow.started}
      or step='final' and status='sending' and created>=${flow.started}) limit 1`
  if (step === 'open') {
    // Without a follow step, or once a link went out after the check (they follow): at once.
    if (!gate || flow.stage === 'done') return link
    // Their first tap on the opening message is checked now.
    if (flow.stage === 'opened') {
      if (checking) return { reason: 'Already checking' }
      await set('gating', flow.taps, choice)
      return { step: 'gate', due: new Date() }
    }
    // A later tap on it counts like "I followed", and its choice is the one that waits.
    if (flow.stage === 'gating' && choice !== flow.choice) await set('gating', flow.taps, choice)
  }
  // A tap while the last one is still being checked is not counted.
  if (checking) return { reason: 'Already checking' }
  await set('gating', flow.taps + 1, step === 'open' ? choice : flow.choice)
  return { step: 'gate', due: new Date() }
}
// Taps that are answered by design with nothing.
export const QUIET_TAPS = new Set(['Link already sent', 'Already checking'])
async function queueTap(
  db: DB,
  thread: string,
  ev: Inbound,
  kind: 'tap' | 'dm',
  rule: Rule | undefined,
  out: Reply,
) {
  const final = 'message' in out
  const queued = 'step' in out
  // A tap that is meant to get no answer needs nothing from the owner. Any other
  // unanswered tap waits in review.
  const quiet = !queued && QUIET_TAPS.has(out.reason)
  await db`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,message,status,reason,next_attempt,outcome,review_note,choice)
    values(${thread},${ev.external},${kind},'',${ev.body},${new Date(ev.time)},${rule?.id ?? null},${rule?.revision ?? null},
      ${final ? out.message.text : null},${queued ? out.step : null},${final && out.message.buttons ? db.json(out.message) : null},
      ${queued ? 'queued' : 'skipped'},${queued ? null : out.reason},${'due' in out ? out.due : null},${quiet ? 'resolved' : 'open'},
      ${quiet ? 'Tap: ' + out.reason : null},${final && out.choice ? out.choice : null})`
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
      : await answerTap(db, thread, button.step, rule as Rule | undefined, button.choice)
  await queueTap(db, thread, ev, 'tap', rule as Rule | undefined, out)
}
// A DM that spells out the button this person is waiting on counts as tapping it: only
// after their opening message went out, and within the 7 days a private reply allows.
// With choices, any opening button can still be typed once the link went out.
async function typedTap(db: DB, ev: Inbound, thread: string) {
  const waiting =
    await db`select r.*, f.stage as flow_stage, f.started as flow_started from mychats.flows f join mychats.rules r on r.id=f.rule_id
    where f.thread=${thread} and r.enabled and r.steps is not null
      and (f.stage in ('opened','gating')
        or f.stage='done' and jsonb_array_length(coalesce(r.steps->'open'->'more','[]'::jsonb)) > 0)
      and f.started > now() - interval '7 days'
      and exists(select 1 from mychats.events o where o.thread=f.thread and o.rule_id=f.rule_id
        and o.step='open' and o.status='accepted' and o.claimed>=f.started)
    order by f.updated desc limit 5`
  for (const row of waiting as unknown as (Rule & { flow_stage: string; flow_started: Date })[]) {
    // The buttons they can still be typing: the opening's before their first tap, then
    // "I followed". With choices, the opening's other buttons too.
    const multi = !!row.steps?.open?.more?.length
    const opening = choicesOf(row).map((c) => ({ step: 'open', title: c.button, choice: c.id }))
    const buttons = row.flow_stage === 'opened' || multi ? opening : []
    if (row.flow_stage === 'gating' && row.steps?.gate)
      buttons.unshift({ step: 'followed', title: row.steps.gate.button, choice: 0 })
    const hit = buttons.find((b) => b.title && sameWords(ev.body, b.title))
    if (!hit) continue
    // After the steps, a reply they already got leaves the DM to the other automations.
    if (
      row.flow_stage === 'done' &&
      (await linkSent(db, thread, row.id!, row.flow_started, undefined, hit.choice))
    )
      continue
    await queueTap(db, thread, ev, 'dm', row, await answerTap(db, thread, hit.step, row, hit.choice))
    return true
  }
  return false
}
// How long after the owner's last reply a chat stays theirs (ManyChat waits 30).
const CHAT = '5 minutes'
// `seen` is the last thing the owner had on screen: a message that arrived since still waits.
export async function manual(threadId: string, reply: string, requestId: string, seen?: string) {
  await sql.begin(async (tx) => {
    const [thread] =
      await tx`select t.* from mychats.threads t join mychats.channels c using(channel,account) where t.id=${threadId} and c.token_secret is not null for update of t`
    if (!thread || thread.stopped || !windowOpen(thread.channel, +thread.last_dm))
      throw new Problem('No open reply window for this contact.')
    await tx`update mychats.threads set quiet_until=now()+${CHAT}::interval,
      handled=greatest(handled,least(now(),${seen ?? null}::text::timestamptz)),updated=now() where id=${thread.id}`
    await tx`insert into mychats.events(thread,external,kind,body,occurred,reply,status) values(${thread.id},${requestId},'manual','',now(),${reply},'queued') on conflict do nothing`
  })
}
export const LIVE_BUDGET = 740
export const CATCH_UP_BUDGET = 700
// Public replies under comments (live and catch-up share it). Meta documents no separate cap for
// them, so this matches its 750 private replies an hour; a throttle from Meta still pauses sending.
export const PUBLIC_BUDGET = 750
// Messages in an open conversation (taps, DMs): Meta's Send API allows 100 a second, so
// this cap only guards against runaway loops. It never takes from the private-reply budget.
export const DM_BUDGET = 30000
// One worker sends to this many people at once, and stops after its share: a worker has 2
// seconds of processor time in all. The next one is woken right away (mychats.wake).
export const AT_ONCE = 20
export const SHARE = 60
// Catch-up keeps its calm pace: one at a time, and this many a run (one run a minute).
export const CATCH_UP_SHARE = 20
// A person's messages go out one after another. A send that takes longer than this belongs to
// a stopped worker (the sweep will mark it) and no longer holds the next one.
const ONE_BY_ONE = '45 seconds'
// Meta's limit for a private reply to a comment.
const PRIVATE_REPLY_LIMIT = 7 * day - 60000
const BACKOFF = [1, 5, 15].map((m) => m * 60000)
const MAX_ATTEMPTS = 3
// A live public reply (next to a DM, or on its own) that does not go out needs no review.
const quietPublic = (event: Record<string, any>) =>
  event.kind === 'public' || (event.action === 'public' && !event.batch)
// One claim at a time across all workers, so the hourly limits are exact and two workers never
// pick two messages of one person. Anything else that locks an
// automation and then its queued messages takes this first: a claim locks them the other way.
export const claimTurn = (tx: DB) => tx`select pg_advisory_xact_lock(hashtext('mychats.claim'))`
async function claim(lateAfter: number, catchUp: boolean) {
  return await sql.begin(async (tx) => {
    await claimTurn(tx)
    // Live replies (lane 0) always go before catch-up (lane 1). A channel near Meta's
    // 750 private replies per hour keeps headroom: catch-up stops at 700, live at 740.
    // A public reply whose DM will not go out would say something untrue, and one past the
    // reply window is too late (this claim never picks it while it waits): drop both quietly.
    // Neither can be picked below: a public reply needs its DM accepted, and a late one expires.
    const cutoff = new Date(Date.now() - lateAfter)
    const [event] = await tx`
      with dropped as (
        update mychats.events p set status='skipped',outcome='resolved',finished=now(),
          reason=case when p.occurred < ${cutoff} then 'Reply expired' else 'No DM sent' end,
          review_note=case when p.occurred < ${cutoff} then 'Public reply: Reply expired'
            else 'Public reply: the DM was not sent' end
        where p.kind='public' and p.status='queued' and (p.occurred < ${cutoff}
          or not exists(select 1 from mychats.events d where d.thread=p.thread and d.kind='comment'
            and d.external=p.external and d.status in ('queued','sending','accepted')))
        returning p.id
      ), used as (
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
      where e.status='queued' and e.id not in (select id from dropped)
        and (e.batch is null or b.status='sending')
        and (${catchUp}::boolean or e.lane <> 1)
        and not exists(select 1 from mychats.events o where o.thread=e.thread and o.status='sending'
          and o.claimed > now() - ${ONE_BY_ONE}::interval)
        and (e.next_attempt is null or e.next_attempt <= now())
        and (c.throttled_until is null or c.throttled_until <= now())
        and (e.action <> 'public' or c.public_throttled_until is null or c.public_throttled_until <= now())
        -- A public reply ("we sent you a DM") waits until its DM is accepted.
        and (e.kind <> 'public' or exists(select 1 from mychats.events d where d.thread=e.thread
          and d.kind='comment' and d.external=e.external and d.status='accepted'))
        and case when e.action = 'public' then coalesce(u.p, 0) < ${PUBLIC_BUDGET}::int
          when e.kind <> 'comment' then coalesce(u.d, 0) < ${DM_BUDGET}::int
          else coalesce(u.n, 0) < case when e.lane = 0 then ${LIVE_BUDGET}::int else ${CATCH_UP_BUDGET}::int end end
      -- Live first, then follow-ups (lane 2: they have a deadline), then catch-up; private
      -- before public ('private' < 'public'), a reply to a comment that asked for
      -- nothing after those that did, oldest comment first.
      order by e.lane = 1, e.lane, e.action, e.step is not distinct from 'other', e.occurred, e.id
      -- A person someone else is writing to right now is left out: usually their own new webhook,
      -- whose worker sends next. Waiting here could deadlock with it.
      for update of e, t skip locked limit 1`
    if (!event) return null
    const [thread] = await tx`select * from mychats.threads where id=${event.thread} for update`
    const [link] = await tx`select * from mychats.channels where channel=${thread.channel} for share`
    const automatic = event.kind !== 'manual'
    // A public reply answers a comment: no DM window applies.
    const comment = event.kind === 'comment' || event.kind === 'public'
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
    // A follow-up keeps 5 minutes from the end of the window, for the send itself.
    if (
      event.kind === 'followup' &&
      (!reason || reason === 'Reply expired') &&
      Date.now() - +thread.last_dm > day - FOLLOW_UP_MARGIN
    )
      reason = '24-hour window closed'
    // A recheck is part of answering their tap, so it goes on like the tap would.
    if (
      event.kind === 'followup' &&
      event.step !== 'recheck' &&
      !reason &&
      +(thread.quiet_until ?? 0) > Date.now()
    )
      reason = 'You were chatting'
    // It waited (a limit, a retry), and meanwhile the owner answered this message by hand. Not
    // a typed button title: like a tap it always goes on (only those have steps under way).
    let replaced = false
    // Looked up only for someone the owner answered since: a spike of DMs skips it.
    if (event.kind === 'dm' && !event.batch && !reason && +event.occurred <= +(thread.handled ?? 0)) {
      const [by] = await tx`select 1 from mychats.events e join mychats.threads t on t.id=e.thread
        where e.id=${event.id} and e.occurred <= t.handled
          and exists(select 1 from mychats.events m where m.thread=e.thread and m.kind='manual'
            and m.created > e.created and m.status not in ('failed','skipped'))
          and not (e.step in ('gate','final') and exists(select 1 from mychats.flows f
            where f.thread=e.thread and f.rule_id=e.rule_id))`
      replaced = !!by
      if (replaced) reason = 'You were chatting'
    }
    if (automatic && !event.batch && !reason) {
      const [live] =
        await tx`select trigger,reply,public_replies,other_replies from mychats.rules where id=${event.rule_id}
          and (enabled or finishing) for share`
      // Changed to a public reply only while this DM waited: it sends no DMs any more.
      if (
        !live ||
        (event.action === 'private' && publicOnly(live as unknown as Rule)) ||
        (event.step === 'other' && !live.other_replies.length)
      )
        reason = 'Automation turned off'
    }
    if (!reason && thread.channel === 'tiktok') {
      const [quota] =
        await tx`select count(*) as count from mychats.events where thread=${thread.id} and status in ('accepted','sending','unknown') and claimed>now()-interval '48 hours'`
      if (+quota.count >= 10) reason = 'TikTok reply limit'
    }
    // A catch-up DM that waited until its comment turned 7 days old: they get the "comment again"
    // reply instead, when the owner turned it on, unless they already have a public one there.
    if (reason === 'Reply expired' && event.batch && event.kind === 'comment') {
      const [turned] = await tx`
        update mychats.events e set action='public',reply=b.public_texts[1+floor(random()*cardinality(b.public_texts))::int],
          step=null,message=null,attempts=0,next_attempt=null,reason=null
        from mychats.batches b where e.id=${event.id} and b.id=e.batch and b.public_enabled
          and cardinality(b.public_texts) > 0
          and exists(select 1 from mychats.rules r where r.id=e.rule_id and (r.enabled or b.elsewhere))
          and not exists(select 1 from mychats.events o where o.thread=e.thread and o.media=e.media
            and o.id<>e.id and o.action='public' and o.status in ('queued','sending','accepted','unknown'))
        returning e.id`
      if (turned) return false
    }
    // They commented again before our "comment again" went out, and the DM is on its way.
    if (event.batch && event.action === 'public' && !reason) {
      const [dm] =
        await tx`select 1 from mychats.events where thread=${event.thread} and media=${event.media}
        and id<>${event.id} and kind='comment' and action='private' and reply is not null
        and status in ('queued','sending','accepted','unknown') limit 1`
      if (dm) {
        await tx`update mychats.events set status='skipped',reason='They already got the DM',reply=null,
          outcome='resolved',review_note='Catch-up: they already got the DM',finished=now() where id=${event.id}`
        return false
      }
    }
    if (reason) {
      // A follow-up or public reply that is not sent needs no review: it was only ever a maybe.
      if (event.kind === 'followup' || quietPublic(event) || replaced)
        await tx`update mychats.events set status='skipped',reason=${reason},outcome='resolved',
          review_note=${(replaced ? 'Message: ' : event.kind !== 'followup' ? 'Public reply: ' : 'Follow-up: ') + reason},finished=now() where id=${event.id}`
      else await tx`update mychats.events set status='skipped',reason=${reason} where id=${event.id}`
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
  await steady`update mychats.events e set status='skipped',reason='Catch-up cancelled',outcome='resolved',
    review_note='Catch-up: cancelled'
    from mychats.batches b where b.id=e.batch and e.status='queued'
    and b.status in ('cancelled','done','failed')`
  // Rows locked in id order, as a run's pause, resume, cancel and send lock them.
  await steady.begin(async (tx) => {
    const ids = (
      await tx`select id from mychats.batches b where status='sending'
      and not exists(select 1 from mychats.events where batch=b.id and status in ('queued','sending'))
      order by id for update`
    ).map((r) => r.id)
    if (ids.length)
      await tx`update mychats.batches set status='done',finished=now() where id = any(${ids}::uuid[])
        and status='sending'`
  })
}
// After a tap, a follow check is due in a few seconds: wait for it instead of the next
// one-minute wake-up, so the person gets an answer right away.
// Send what is due, then stay a little while a follow check is due soon or still being made
// by another worker: its second look comes 5 s later, and the next cron run is a minute away.
export async function drainSoon() {
  const until = Date.now() + 15000
  // One share for the whole stay. Once used up, the woken worker goes on with the rest.
  const share = { left: SHARE, calm: CATCH_UP_SHARE }
  do {
    await drain(share)
    if (share.left <= 0) return
    // A check another worker is making now may come back as a second look in 5 s. One stuck
    // for over 30 s belongs to a stopped worker (the sweep will mark it): don't wait on it.
    const [due] = await steady`select min(case when status='sending' then now() + interval '1 second'
        else next_attempt end) as at from mychats.events
      where step='gate' and (status='sending' and claimed > now() - interval '30 seconds'
        or status='queued' and next_attempt <= now() + interval '10 seconds')`
    if (!due?.at) return
    await new Promise((done) =>
      // Due but held back by another message to them: look again shortly, not nonstop.
      setTimeout(done, Math.min(Math.max(+due.at - Date.now(), 400), 6000, until - Date.now())),
    )
  } while (Date.now() < until)
  await drain(share)
}
export async function drain(share = { left: SHARE, calm: CATCH_UP_SHARE }) {
  try {
    // Its share is done and more may wait: the next worker goes on right away.
    if (await sendDue(share)) await steady`select mychats.wake()`
  } finally {
    await finishBatches()
  }
}
// A follow check that is due: the link for a follower, otherwise the follow message again.
// Instagram's answers that mean we may not read follow status (spec §6): the owner is warned.
const FOLLOW_BLOCKED = new Set(['3', '10', '200', '230', 'no_follow_status'])
const refusal = (e: Rejected) => 'Instagram error ' + e.code + (e.subcode ? '/' + e.subcode : '')
type Gated =
  | { step: 'final' | 'follow' | 'again'; message: Message; choice?: number; note?: string }
  | { skip: string }
  | { recheck: true }
async function gateMessage(
  event: Record<string, any>,
  thread: Record<string, any>,
  token: Tokens,
): Promise<Gated> {
  const [rule] = await steady`select * from mychats.rules where id=${event.rule_id}`
  if (!rule) throw new Problem('Automation turned off')
  const r = rule as unknown as Rule
  // It stopped sending DMs meanwhile: there is no link to send.
  if (publicOnly(r)) return { skip: 'Button no longer in this automation' }
  const [flow] =
    await steady`select taps,started,choice from mychats.flows where thread=${thread.id} and rule_id=${r.id!}`
  // A check from before a newer comment belongs to steps that started over.
  if (flow && +flow.started > +event.created) return { skip: 'Steps started over' }
  // The choice they tapped last; one the owner removed since falls back to the first. A check
  // sent again keeps the link it already chose: a choice tapped meanwhile goes after it.
  const wanted = event.choice ?? flow?.choice ?? 0
  const choice = hasChoice(r, wanted) ? wanted : 0
  // A reminder may have sent the link meanwhile.
  if (flow && (await linkSent(steady, thread.id, r.id!, flow.started, event.id, choice)))
    return { skip: 'Link already sent' }
  const gate = r.steps?.gate
  const link = { step: 'final' as const, message: finalOf(r, choice), choice }
  // The owner removed the follow step meanwhile: send the link.
  if (!gate) return link
  const taps = flow?.taps ?? 0
  if (taps >= GATE_TAPS)
    return { ...link, note: 'Follow check: sent on tap ' + taps + ', follow not seen' }
  let following = false
  // Kept with the event, so "Instagram said no" and "Instagram gave an error" can be told apart.
  let note = 'Follow check: Instagram said not following'
  try {
    following = await follows(thread.account, token, thread.person)
    await steady`update mychats.channels set follow_issue=null where channel=${thread.channel} and follow_issue is not null`
  } catch (e) {
    // A read that timed out or met a Meta outage is safe to repeat: check again shortly.
    if (!(e instanceof Problem) || (e instanceof Rejected && e.http >= 500)) throw new Transient()
    // We never send the link on a guess: they get the follow message. Only a permission
    // answer warns the owner; anything else (say, a deleted account) is this person alone.
    if (!(e instanceof Rejected)) throw e
    note = 'Follow check: ' + refusal(e)
    if (FOLLOW_BLOCKED.has(e.code))
      await steady`update mychats.channels set follow_issue=${'Instagram did not show follow status (' + e.code + ')'}
        where channel=${thread.channel}`
  }
  if (following) return link
  const again = taps > 0
  // They said they followed: give Instagram a moment before saying "not yet".
  if (again && event.reason !== RECHECK && !event.attempts) return { recheck: true }
  return {
    step: again ? ('again' as const) : ('follow' as const),
    note,
    message: {
      text: again ? gate.again : gate.text,
      buttons: [{ title: gate.button, payload: tapPayload('followed', r.id!) }],
    },
  }
}
// Instagram refused buttons in a private reply in the last week: send text, then try again.
// Link buttons point here: <function>/l/<code>.
const FUNCTION_URL = Deno.env.get('SUPABASE_URL') + '/functions/v1/mychats'
const bytes = (s: string) => new TextEncoder().encode(s).length
const recently = (at: Date | null) => !!at && Date.now() - +at < 7 * day
const FOLLOW_UP_MARGIN = 5 * 60000
// After a "not yet" the follow is checked again by itself: a minute later, then each time as long
// again as they have waited (at most an hour), for this long.
const RECHECK_FOR = 6 * 3600000
// Up to a quarter longer, so a busy post's rechecks don't all come at once.
const recheckIn = (waited: number) =>
  Math.min(Math.max(waited, 60000), 3600000) * (1 + Math.random() / 4)
type Due =
  | { step: 'remind' | 'nudge' | 'final'; message: Message; choice?: number }
  | { skip: string; note?: string }
  | { wait: number }
// What a follow-up that is due sends, checked now: it may no longer be wanted (spec § 7).
async function followUpMessage(
  event: Record<string, any>,
  thread: Record<string, any>,
  token: Tokens,
): Promise<Due> {
  const kind = String(event.external).split(':')[0]
  const [rule] = await steady`select * from mychats.rules where id=${event.rule_id}`
  const r = rule as unknown as Rule | undefined
  // A nudge carries the links of the reply it follows.
  const message = r && (kind === 'remind' ? remindOf(r) : nudgeOf(r, event.choice ?? 0))
  if (!r || (kind === 'recheck' ? publicOnly(r) : !message)) return { skip: 'Follow-up turned off' }
  const [flow] =
    await steady`select started,choice,updated from mychats.flows where thread=${thread.id} and rule_id=${r.id!}`
  if (!flow || +flow.started > +event.created) return { skip: 'Steps started over' }
  if (kind === 'nudge') {
    // A click on the link message or on an earlier nudge of these steps counts.
    const [clicked] = await steady`select 1 from mychats.links l join mychats.events e on e.id=l.event
      where e.thread=${thread.id} and e.rule_id=${r.id!} and e.created>=${flow.started}
      and l.first_click is not null limit 1`
    return clicked ? { skip: 'Clicked the link' } : { step: 'nudge', message: message! }
  }
  if (await linkSent(steady, thread.id, r.id!, flow.started)) return { skip: 'Already got the link' }
  const [checking] =
    await steady`select 1 from mychats.events where thread=${thread.id} and rule_id=${r.id!}
    and step in ('gate','follow','again') and status in ('queued','sending') limit 1`
  if (checking) return { skip: 'Already checking' }
  // They may have followed without tapping: then the link, not "please follow us".
  let note = 'Instagram said not following'
  try {
    // The owner removed the follow step meanwhile: nothing left to check.
    const following = !r.steps?.gate || (await follows(thread.account, token, thread.person))
    if (r.steps?.gate)
      await steady`update mychats.channels set follow_issue=null where channel=${thread.channel} and follow_issue is not null`
    const choice = hasChoice(r, flow.choice) ? flow.choice : 0
    if (following) return { step: 'final', message: finalOf(r, choice), choice }
  } catch (e) {
    if (kind === 'recheck') {
      // No send follows that would find out the access is gone.
      if (e instanceof AccessRevoked) throw e
      // Meta asked to slow down: rechecks can wait, live replies go on.
      if (e instanceof Throttled) {
        const until = new Date(Date.now() + Math.max(e.wait ?? 0, 15 * 60000))
        await steady`update mychats.events set next_attempt=${until},occurred=${until} where id in (
          select id from mychats.events where status='queued' and step='recheck' and next_attempt<${until}
          order by id for update skip locked)`
        return { wait: +until - Date.now() }
      }
    }
    note = e instanceof Rejected ? refusal(e) : 'no answer from Instagram'
    // Follow status unknown: the reminder goes as planned. A permission answer warns the owner.
    if (e instanceof Rejected && FOLLOW_BLOCKED.has(e.code))
      await steady`update mychats.channels set follow_issue=${'Instagram did not show follow status (' + e.code + ')'}
        where channel=${thread.channel}`
  }
  if (kind === 'recheck') {
    // The steps' last change is their last "not yet".
    const waited = Date.now() - +flow.updated
    return waited < RECHECK_FOR ? { wait: recheckIn(waited) } : { skip: 'Still not following', note }
  }
  return { step: 'remind', message: message! }
}
// After a message is accepted: queue its follow-up, if the automation has one (spec § 6).
// One of each per run of the steps: the external id is unique per thread. A later "not yet"
// starts the wait again, so the reminder never lands right after they acted.
async function queueFollowUp(event: Record<string, any>, step: string | null) {
  const kind = step === 'follow' || step === 'again' ? 'remind' : step === 'final' ? 'nudge' : null
  if (!kind || !event.rule_id) return
  const [row] = await steady`select r.*,f.started as flow_started from mychats.rules r
    join mychats.flows f on f.rule_id=r.id and f.thread=${event.thread}
    where r.id=${event.rule_id} and f.started<=${event.created}`
  if (!row) return
  const r = row as unknown as Rule
  if (step === 'again') {
    const at = new Date(Date.now() + recheckIn(0))
    // One per run of the steps. A later "not yet" starts it again, also after it gave up.
    await steady`insert into mychats.events(thread,external,kind,body,occurred,rule_id,step,status,lane,next_attempt)
      values(${event.thread},${'recheck:' + r.id + ':' + +row.flow_started},'followup','',${at},${r.id!},'recheck','queued',2,${at})
      on conflict (thread,kind,external) do update set status='queued',step='recheck',reason=null,outcome='open',
        review_note=null,reply=null,message=null,choice=null,finished=null,attempts=0,next_attempt=excluded.next_attempt,occurred=excluded.occurred
        where events.status in ('queued','skipped','failed')`
  }
  const after =
    kind === 'remind'
      ? r.steps?.gate?.remind?.after
      : nudgeOf(r, event.choice ?? 0) && r.steps?.final.nudge?.after
  if (!after) return
  // A nudge waits on a click: only a message whose links were tracked can have one.
  if (
    kind === 'nudge' &&
    !(await steady`select 1 from mychats.links where event=${event.id} limit 1`).length
  )
    return
  const due = new Date(Date.now() + after * 60000)
  // One nudge per run of the steps: a later reply moves it, with that reply's links.
  const choice = kind === 'nudge' ? (event.choice ?? null) : null
  await steady`insert into mychats.events(thread,external,kind,body,occurred,rule_id,step,status,lane,next_attempt,choice)
    values(${event.thread},${kind + ':' + r.id + ':' + +row.flow_started},'followup','',${due},${r.id!},${kind},'queued',2,${due},${choice})
    on conflict (thread,kind,external) do update set next_attempt=excluded.next_attempt,occurred=excluded.occurred,
      choice=excluded.choice where events.status='queued'`
}
// A tap on another choice while a follow check (or a reminder) was running was answered
// "Already checking": that choice waits in the steps. The link that just went out shows they
// follow, so the choice they asked for last goes out as well, once.
async function sendWaiting(event: Record<string, any>, thread: string) {
  await steady.begin(async (tx) => {
    const [flow] = await tx`select choice,started from mychats.flows where thread=${thread}
      and rule_id=${event.rule_id} and started<=${event.created} for update`
    if (!flow || flow.choice === (event.choice ?? 0)) return
    const [rule] = await tx`select * from mychats.rules where id=${event.rule_id} and enabled`
    const r = rule as unknown as Rule | undefined
    if (!r || publicOnly(r) || !hasChoice(r, flow.choice)) return
    if (await linkSent(tx, thread, r.id!, flow.started, undefined, flow.choice)) return
    // A check still to run answers the waiting choice itself.
    const [checking] = await tx`select 1 from mychats.events where thread=${thread} and rule_id=${r.id!}
      and step in ('gate','follow','again') and status in ('queued','sending')
      and created>=${flow.started} limit 1`
    if (checking) return
    const message = finalOf(r, flow.choice)
    await tx`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,step,message,status,choice)
      values(${thread},${'waiting:' + event.id},'tap','','',now(),${r.id!},${r.revision ?? null},${message.text},'final',
        ${message.buttons ? tx.json(message) : null},'queued',${flow.choice})
      on conflict do nothing`
  })
}
// Everyone in this worker takes turns to claim, so waiting uses one connection and the others
// stay free to store webhooks. "Nothing due" also answers everyone who asked before that look
// began: a burst of webhooks does not look once each.
let turn: Promise<unknown> = Promise.resolve()
let clock = 0
const nothing = { live: 0, all: 0 }
function nextTask(lateAfter: number, catchUp: boolean) {
  const asked = ++clock
  const task = turn.then(async () => {
    if (nothing.all > asked || (!catchUp && nothing.live > asked)) return null
    const began = ++clock
    const found = await patiently(() => claim(lateAfter, catchUp))
    if (found === null) nothing[catchUp ? 'all' : 'live'] = began
    return found
  })
  turn = task.catch(() => {})
  return task
}
// Send everything that is due, many people at once. True: stopped at its share, more may wait.
async function sendDue(share: { left: number; calm: number }) {
  const lateAfter = await patiently(() => replyWindow(sql))
  let failure: { error: unknown } | null = null
  // A lane stopped for its share: more may wait, even if another lane then found nothing.
  let full = false
  const lanes: Promise<void>[] = []
  let active = 0
  // Only the first lane takes catch-up. Each message found opens a lane to look for another,
  // so a single message costs a single extra look.
  const lane = async (first: boolean) => {
    while (share.left > 0 && !failure) {
      share.left--
      const task = await nextTask(lateAfter, first && share.calm > 0)
      if (task === null) {
        share.left++
        return
      }
      if (!task) continue
      if (task.event.lane === 1) share.calm--
      if (active < AT_ONCE) open(false)
      await deliverOne(task)
    }
    if (share.left <= 0) full = true
  }
  // A lane that fails stops the others from taking more; what they are sending finishes first.
  const open = (first: boolean) => {
    active++
    lanes.push(
      lane(first)
        .catch((error) => {
          failure ??= { error }
        })
        .finally(() => active--)
        .then(() => {}),
    )
  }
  open(true)
  for (let i = 0; i < lanes.length; i++) await lanes[i]
  if (failure) throw (failure as { error: unknown }).error
  return full
}
type Task = Exclude<Awaited<ReturnType<typeof claim>>, null | false>
async function deliverOne(task: Task) {
  const { event, thread, token, link } = task
  try {
    const privateReply = event.kind === 'comment' && event.action === 'private'
    const message: Message = { ...(event.message ?? { text: event.reply }) }
    const deliver = (m: Message) =>
      send(
        thread.channel,
        token,
        thread.account,
        thread.destination,
        event.kind === 'comment' ? event.external : null,
        m,
      )
    // A follow check picks its message now; it is recorded once Instagram took it.
    const gated = event.step === 'gate' ? await gateMessage(event, thread, token) : null
    if (gated && 'recheck' in gated) {
      await steady`update mychats.events set status='queued',reason=${RECHECK},
          next_attempt=now()+${GATE_WAIT}::int*interval '1 millisecond' where id=${event.id}`
      return
    }
    if (gated && 'skip' in gated) {
      await steady`update mychats.events set status='skipped',reason=${gated.skip},outcome='resolved',
          review_note=${'Tap: ' + gated.skip},finished=now() where id=${event.id}`
      return
    }
    // A follow-up checks again now whether it is still wanted, and what it sends.
    const due = event.kind === 'followup' ? await followUpMessage(event, thread, token) : null
    // A tap is being checked: the reminder waits for its answer. A "Not yet" then starts
    // the reminder's wait again (§ 6); the link ends it.
    if (due && 'skip' in due && due.skip === 'Already checking') {
      await steady`update mychats.events set status='queued',next_attempt=now()+${GATE_WAIT + 10000}::int*interval '1 millisecond'
          where id=${event.id}`
      return
    }
    if (due && 'wait' in due) {
      const at = new Date(Date.now() + due.wait)
      await steady`update mychats.events set status='queued',next_attempt=${at},occurred=${at} where id=${event.id}`
      return
    }
    if (due && 'skip' in due) {
      await steady`update mychats.events set status='skipped',reason=${due.skip},outcome='resolved',
          review_note=${'Follow-up: ' + due.skip + (due.note ? ' (' + due.note + ')' : '')},finished=now() where id=${event.id}`
      return
    }
    // They commented again while Instagram was asked: that comment's steps count now.
    if (gated || due) {
      const [stale] = await steady`select 1 from mychats.events e join mychats.flows f
        on f.thread=e.thread and f.rule_id=e.rule_id where e.id=${event.id} and f.started>e.created`
      if (stale) {
        await steady`update mychats.events set status='skipped',reason='Steps started over',outcome='resolved',
            review_note=${(gated ? 'Tap: ' : 'Follow-up: ') + 'Steps started over'},finished=now() where id=${event.id}`
        return
      }
    }
    if (due) {
      Object.assign(message, due.message)
      await steady`update mychats.events set reply=${due.message.text},step=${due.step},
          message=${steady.json(due.message)},choice=${due.step === 'final' ? due.choice || null : (event.choice ?? null)}
          where id=${event.id}`
      if (due.step === 'final') event.choice = due.choice || null
    }
    const step: string | null = gated?.step ?? due?.step ?? event.step
    if (gated) {
      Object.assign(message, gated.message)
      // Recorded before sending: if the send's fate is unknown, a link still counts as sent.
      await steady`update mychats.events set reply=${gated.message.text},step=${gated.step},
          message=${steady.json(gated.message)},choice=${gated.step === 'final' ? (gated.choice ?? 0) : null},
          review_note=${gated.note ?? null} where id=${event.id}`
      // The nudge after it carries this choice's links.
      event.choice = gated.step === 'final' ? (gated.choice ?? 0) : null
    }
    // Link buttons go through our redirect so a click can be counted. If that fails, the
    // link still goes out untracked: sending it matters more than counting it.
    let sent = message
    if (event.action !== 'public')
      try {
        sent = await track(steady, event.id, message, FUNCTION_URL)
      } catch (e) {
        console.error('Link tracking failed', e instanceof Error ? e.name : 'Unknown')
      }
    const asText = async (m: Message) => {
      // Tracked links are longer: past Meta's 1000 bytes, the text carries the owner's own.
      const owner = m !== message && bytes(plainText(m)) > 1000
      const id = await deliver({ text: plainText(owner ? message : m) })
      // The inbox keeps the owner's own links, not the tracked ones that went out.
      await steady`update mychats.events set reply=${plainText(message)},message=null where id=${event.id}`
      // Untracked after all: no codes, so nothing waits on a click that cannot be counted.
      if (owner) await steady`delete from mychats.links where event=${event.id}`
      return id
    }
    const attempt = async (m: Message) => {
      if (privateReply && m.buttons && recently(link.buttons_rejected)) return await asText(m)
      try {
        return await deliver(m)
      } catch (e) {
        // Instagram may not take buttons in a private reply. Nothing went out: send text.
        if (!(e instanceof Rejected) || !privateReply || !m.buttons) throw e
        const id = await asText(m)
        // Only a tap button tells us about buttons in private replies: a refused link
        // (one bad URL) falls back for this message alone.
        if (m.buttons.every((b) => !('url' in b)))
          await steady`update mychats.channels set buttons_rejected=now() where channel=${thread.channel}`
        return id
      }
    }
    let receipt: string
    if (event.action === 'public')
      receipt = await publicReply(thread.account, token, event.external, event.reply).catch((e) => {
        // Instagram's spam block on comments: pause public replies for an hour, and give
        // this one up after a few tries rather than posting into the block forever.
        if (!(e instanceof Rejected && e.code === '368') || event.attempts + 1 >= MAX_ATTEMPTS) throw e
        throw new Throttled(60 * 60000, true)
      })
    else
      try {
        receipt = await attempt(sent)
      } catch (e) {
        // Meta refused the message with our tracked links: nothing went out. Try once more with
        // the owner's own links, untracked (it may have refused for another reason too).
        if (!(e instanceof Rejected) || sent === message) throw e
        console.warn("Refused with tracked links; trying the owner's links", e.code, e.subcode)
        await steady`delete from mychats.links where event=${event.id}`
        receipt = await attempt(message)
      }
    if (gated) {
      await steady`update mychats.flows set stage=${gated.step === 'final' ? 'done' : 'gating'},updated=now()
          where thread=${thread.id} and rule_id=${event.rule_id} and started<=${event.created}`
    }
    await steady`update mychats.events set status='accepted',reason=null,provider_id=${receipt},finished=now() where id=${event.id}`
    if (step === 'final' && event.rule_id)
      // A link from before a new comment does not end the steps that comment started.
      await steady`update mychats.flows set stage='done',updated=now() where thread=${thread.id} and rule_id=${event.rule_id}
          and started<=${event.created}`
    // Another choice tapped while the follow was being checked goes out now too.
    if (step === 'final' && (gated || due))
      await sendWaiting(event, thread.id).catch((e) =>
        console.error('Waiting choice not queued', e instanceof Error ? e.name : 'Unknown'),
      )
    // The message went out: a follow-up that cannot be queued must not put it in review.
    await queueFollowUp(event, step).catch((e) =>
      console.error('Follow-up not queued', e instanceof Error ? e.name : 'Unknown'),
    )
    await steady`update mychats.channels set throttle_hits=0 where channel=${thread.channel} and throttle_hits>0
        and (throttled_until is null or throttled_until <= now())`
  } catch (e) {
    await markRevoked(task.ref, e)
    // A follow check sent again later chooses its message again.
    // Send this again later, in one statement. A follow check chooses its message again,
    // unless the steps started over meanwhile: then it is no longer wanted.
    // A follow check's codes go too: its next run may not send the link.
    const later = async (db: DB, until: Date, reason: string, attempt: number) => {
      if (event.step === 'gate' || event.kind === 'followup')
        await db`delete from mychats.links where event=${event.id}`
      // A follow-up chooses again when it runs, and is dropped if that would be past the window.
      if (event.kind === 'followup')
        return await db`update mychats.events e set step=split_part(e.external,':',1),reply=null,message=null,
              next_attempt=${until},attempts=e.attempts+${attempt}::int,
              status=case when ${until}::timestamptz > t.last_dm + interval '1 day' - interval '5 minutes' then 'skipped' else 'queued' end,
              reason=case when ${until}::timestamptz > t.last_dm + interval '1 day' - interval '5 minutes' then '24-hour window closed' else ${reason}::text end,
              outcome=case when ${until}::timestamptz > t.last_dm + interval '1 day' - interval '5 minutes' then 'resolved' else e.outcome end,
              review_note=case when ${until}::timestamptz > t.last_dm + interval '1 day' - interval '5 minutes' then 'Follow-up: 24-hour window closed' else e.review_note end
              from mychats.threads t where e.id=${event.id} and t.id=e.thread`
      return await (event.step === 'gate'
        ? db`update mychats.events e set step='gate',reply=null,message=null,next_attempt=${until},
              attempts=e.attempts+${attempt}::int,
              status=case when f.started > e.created then 'skipped' else 'queued' end,
              reason=case when f.started > e.created then 'Steps started over' else ${reason}::text end
              from mychats.flows f where e.id=${event.id} and f.thread=e.thread and f.rule_id=e.rule_id`
        : db`update mychats.events set status='queued',attempts=attempts+${attempt}::int,
              next_attempt=${until},reason=${reason} where id=${event.id}`)
    }
    if (e instanceof Throttled) {
      // Meta refused a public reply: pause public replies only, so DMs keep going.
      if (event.action === 'public') {
        const until = new Date(Date.now() + (e.wait ?? BACKOFF.at(-1)!))
        await steady.begin(async (tx) => {
          await tx`update mychats.channels set public_throttled_until=greatest(public_throttled_until,${until}) where channel=${thread.channel}`
          await later(tx, until, e.message, e.counts ? 1 : 0)
        })
        return
      }
      // Meta refused the call: pause the whole channel, then send this reply again.
      await steady.begin(async (tx) => {
        const [link] = await tx`select throttle_hits,throttled_until from mychats.channels
            where channel=${thread.channel} for update`
        // Many go out at once: one pause refuses them all, and counts once.
        const paused = +(link.throttled_until ?? 0) > Date.now()
        const hits = paused ? link.throttle_hits : Math.min(link.throttle_hits + 1, 100)
        const wait = e.wait ?? BACKOFF[Math.max(Math.min(hits, BACKOFF.length), 1) - 1]
        const until = new Date(
          Math.max(paused ? +link.throttled_until : 0, paused && !e.wait ? 0 : Date.now() + wait),
        )
        await tx`update mychats.channels set throttled_until=${until},throttle_hits=${hits} where channel=${thread.channel}`
        await later(tx, until, e.message, 0)
      })
      return
    }
    if (e instanceof Transient && event.attempts + 1 < MAX_ATTEMPTS) {
      const until = new Date(Date.now() + BACKOFF[event.attempts])
      await later(steady, until, e.message, 1)
      return
    }
    const known = e instanceof Problem
    const reason =
      e instanceof Transient
        ? 'Provider unavailable after ' + MAX_ATTEMPTS + ' tries.'
        : known
          ? e.message
          : 'Check the provider inbox before responding'
    // A public reply is never sent by hand: it stays in Activity, not in review.
    const quiet = quietPublic(event)
    await steady`update mychats.events set finished=now(),attempts=attempts+1,status=${known ? 'failed' : 'unknown'},reason=${reason},
        outcome=case when ${quiet} then 'resolved' else outcome end,
        review_note=case when ${quiet} then ${'Public reply: ' + reason} else review_note end where id=${event.id}`
  }
}
// A send stuck mid-way (the worker stopped) must not hold a person's steps forever: a
// follow check that chose no message failed; anything that may have gone out is unknown.
export async function sweepStalled() {
  // A follow recheck still named so has sent nothing: it goes on.
  await sql`update mychats.events set status='queued',next_attempt=now()
    where status='sending' and step='recheck' and claimed < now() - interval '2 minutes'`
  await sql`update mychats.events set finished=now(),
    status=case when step='gate' then 'failed' else 'unknown' end,
    reason=case when step='gate' then 'Follow check stopped before it finished'
      else 'Check the provider inbox before responding' end
    where status='sending' and step is not null and claimed < now() - interval '2 minutes'`
}
export async function recover() {
  await sweepStalled()
  const expiring =
    await sql`select channel,generation from mychats.channels where token_secret is not null and instagram_login is distinct from 'unified' and expires<now()+interval '8 hours'`
  for (const { channel, generation } of expiring) {
    try {
      await renewToken(channel)
    } catch {
      await sql`update mychats.channels set issue='Token refresh failed. Reconnect.' where channel=${channel} and generation=${generation}`
    }
  }
  await drainSoon()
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
