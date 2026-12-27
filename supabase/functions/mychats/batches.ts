// Catch-up: read every comment on a post, find who already got a reply, then answer the rest
// on the owner's confirm. Scanning and checking run in short steps the one-minute cron resumes.
import { choose, day, matches, publicOnly, type Rule } from './engine.ts'
import {
  AccessRevoked,
  Problem,
  Rejected,
  Throttled,
  Transient,
  chatPage,
  commentPage,
  media as recentMedia,
  olderMessage,
  type Tokens,
} from './providers.ts'
import {
  claimTurn,
  finishBatches,
  firstMessage,
  markRevoked,
  readSecret,
  sql,
  type DB,
} from './store.ts'

// Meta allows a private reply within 7 days of a comment. Leave time for the queue to reach it.
export const PRIVATE_AGE = 7 * day - 3 * 3600000
const STEP_MS = 45000
// Chats read per call. A page that fails (too slow, too much data) is tried once more at the
// smaller size. Instagram allows 2 of these calls a second per account.
const CHATS = 25
const FEWER_CHATS = 5
// A page that keeps failing is tried again each minute, this many times, before the check stops.
const PAGE_TRIES = 30
// The list is read again from the top for what moved meanwhile, at most this many times.
const ROUNDS = 5
const LOOKUP_GAP = +(Deno.env.get('MYCHATS_LOOKUP_GAP') ?? 500)
const SAMPLE = 50
export const OPEN = ['waiting', 'scanning', 'checking', 'ready', 'sending', 'paused']
// Posts of one run read at the same time. The rest wait their turn.
const AT_ONCE = 3
const RUN_POSTS = 50

export type Options = {
  rule_id: string | null
  custom_reply: string | null
  since: string | null
  public_enabled: boolean
  public_texts: string[]
  // Catch up on everything: each comment gets the automation the live engine would pick for it.
  live?: boolean
  // A post no live automation answers: the automation the owner is setting up for it. Sending
  // saves it, and turns it on when `answer` is set.
  draft?: Rule | null
  answer?: boolean
  // The post's live automation, turned off once these replies are queued.
  stop?: { id: string; revision: string }
  // The owner says another app answers people who comment again.
  elsewhere?: boolean
  // The live automations whose messages the result showed for this post, with their versions:
  // sending through any other is refused. Left out (older open tabs): no such check.
  only?: { id: string; revision: string }[]
  // What the result showed, and when: sending never reaches more of the people there were then.
  expect?: { send: number; public: number; at: string }
  // The automation the "comment again" texts are about: only its people are asked to.
  main?: string
}
// Saves a post's new automation while its catch-up is sent (index.ts owns automations).
export type SaveDraft = (tx: DB, draft: Rule, on: boolean) => Promise<string>
export type Group =
  'send' | 'public' | 'answered' | 'publicly' | 'out' | 'nomatch' | 'late' | 'repeat' | 'before'
type Row = {
  id: string
  created: Date
  thread: string
  label: string
  body: string
  occurred: Date
  answered: string | null
  mychats: boolean
  // They have a public reply on this post: a DM may still go out, another public one not.
  shown: boolean
  stopped: boolean
  paused: boolean
}
type RuleRow = Rule & { id: string; revision: string }
// `rule` null: the owner's own reply.
type Decision = { row: Row; group: Group; note: string; rule: RuleRow | null }
// The automation that answers a comment (null: the owner's own reply), or undefined when none
// would. `owner` is the automation a skipped comment is counted under in stats.
type Pick = ((row: Row) => RuleRow | null | undefined) & { owner?: (row: Row) => RuleRow | null }

async function instagram(db: DB) {
  const [link] =
    await db`select account,token_secret from mychats.channels where channel='instagram' and token_secret is not null and issue is null and (expires is null or expires>now())`
  if (!link) throw new Problem('Connect Instagram to read posts and comments.')
  return link as { account: string; token_secret: string }
}

export async function startBatch(post: string, actor: string) {
  const link = await instagram(sql)
  const tokens = await readSecret<Tokens>(sql, link.token_secret)
  let total = 0
  try {
    const owned = await recentMedia(link.account, tokens)
    const item = owned.find((item: { id: string }) => item.id === post)
    if (!item) throw new Problem('Choose a recent post from this account.')
    total = item.comments
  } catch (error) {
    await markRevoked(link.token_secret, error)
    throw error
  }
  try {
    const [batch] =
      await sql`insert into mychats.batches(media,created_by,total) values(${post},${actor},${total}) returning id`
    return batch.id as string
  } catch (error) {
    if ((error as { code?: string }).code === '23505')
      throw new Problem('A catch-up for this post is already open.', 409)
    throw error
  }
}

// Catch up on everything: a catch-up for each chosen post, read a few at a time. Posts that
// already have an open catch-up keep it and are left out of the run.
export async function startRun(posts: string[], actor: string) {
  const chosen = [...new Set(posts)]
  if (!chosen.length) throw new Problem('Choose at least one post.')
  if (chosen.length > RUN_POSTS) throw new Problem('Choose up to ' + RUN_POSTS + ' posts.')
  const link = await instagram(sql)
  const tokens = await readSecret<Tokens>(sql, link.token_secret)
  let owned: { id: string; comments: number; full: string; date: string }[]
  try {
    owned = await recentMedia(link.account, tokens)
  } catch (error) {
    await markRevoked(link.token_secret, error)
    throw error
  }
  const found = new Map(owned.map((item) => [item.id, item]))
  if (chosen.some((id) => !found.has(id))) throw new Problem('Choose recent posts from this account.')
  const input = chosen.map((media, place) => {
    const item = found.get(media)!
    return { media, place, total: item.comments, caption: item.full ?? '', posted: item.date || null }
  })
  return await sql.begin(async (tx) => {
    // A post is in one open catch-up at most (one_open_batch), so two taps of Check open one.
    const [{ run }] = await tx`select gen_random_uuid() as run`
    const added = await tx`
      insert into mychats.batches(media,created_by,total,status,run,created,caption,posted)
      select x.media,${actor},x.total,'waiting',${run},now()+x.place*interval '1 microsecond',x.caption,x.posted
        from jsonb_to_recordset(${JSON.stringify(input)}::text::jsonb)
          as x(media text,place int,total int,caption text,posted timestamptz)
      on conflict (media) where status in ('waiting','scanning','checking','ready','sending','paused') do nothing
      returning media`
    if (!added.length) throw new Problem('Every chosen post already has a catch-up open.', 409)
    const kept = new Set(added.map((r) => r.media as string))
    return { run: run as string, busy: chosen.filter((id) => !kept.has(id)) }
  })
}

// Let waiting posts start while fewer than AT_ONCE are reading, across every run.
async function promote() {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('mychats.promote'))`
    // Rows locked in id order, as pause, resume, cancel and send lock them.
    await tx`select id from mychats.batches where status='waiting' order by id for update`
    await tx`
      update mychats.batches set status='scanning' where status='waiting' and id in (
        select id from mychats.batches where status='waiting' order by created,id
        limit greatest(0, ${AT_ONCE}::int - (select count(*) from mychats.batches
          where run is not null and status in ('scanning','checking'))))`
  })
}

// Graph codes that mean the app may not read conversations at all.
const PERMISSION = new Set(['3', '10', '200', '230'])
const refused = (error: unknown) => error instanceof Rejected && PERMISSION.has(error.code)
const retryable = (error: unknown) =>
  error instanceof Throttled || error instanceof Transient || !(error instanceof Problem)
// One worker at a time per batch, for at most one step.
async function lease(id: string) {
  return await sql.begin(async (tx) => {
    // DM histories are read for one post at a time, so the pace holds for the whole account.
    await tx`select pg_advisory_xact_lock(hashtextextended('mychats.lease', 0))`
    const [batch] = await tx`update mychats.batches b set lease=now()+interval '90 seconds'
      where id=${id} and status in ('scanning','checking') and (lease is null or lease<now())
        and (status='scanning' or not exists(select 1 from mychats.batches o
          where o.id<>b.id and o.status='checking' and o.lease>now()))
      returning *, lease::text as lease_key`
    return batch
  })
}
async function fail(id: string, issue: string) {
  await sql.begin(async (tx) => {
    // Only a batch still reading can fail: never undo a cancel.
    const [failed] = await tx`update mychats.batches set status='failed',issue=${issue},finished=now()
      where id=${id} and status in ('scanning','checking') returning id`
    if (failed)
      await tx`update mychats.events set status='skipped',reason='Catch-up stopped',outcome='resolved',
        review_note='Catch-up: stopped' where batch=${id} and status='held'`
  })
}

export async function step(id: string, deadline = Date.now() + STEP_MS) {
  const batch = await lease(id)
  if (!batch) return
  const current = batch as unknown as {
    id: string
    media: string
    cursor: string | null
    status: string
    dm_check: string
  }
  try {
    const link = await instagram(sql).catch(() => null)
    if (!link) return await fail(id, 'Instagram is not connected.')
    const tokens = await readSecret<Tokens>(sql, link.token_secret)
    try {
      if (current.status === 'scanning') await scan(current, link.account, tokens, deadline)
      else await check(current, link.account, tokens, deadline)
    } catch (error) {
      await markRevoked(link.token_secret, error)
      // Rate limits and outages: the next minute picks it up again.
      if (retryable(error)) return
      await fail(id, (error as Problem).message)
    }
  } finally {
    // Release only our own lease.
    await sql`update mychats.batches set lease=null where id=${id} and lease::text=${batch.lease_key}`
  }
}

async function scan(
  batch: { id: string; media: string; cursor: string | null },
  account: string,
  tokens: Tokens,
  deadline: number,
) {
  let after = batch.cursor ?? undefined
  while (Date.now() < deadline) {
    const page = await commentPage(account, tokens, batch.media, after)
    const rows = page.items.flatMap((item) => {
      const person = item.from?.id && String(item.from.id)
      const occurred = Date.parse(String(item.timestamp ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'))
      if (!person || person === account || !item.id || !Number.isFinite(occurred)) return []
      const publicly = (item.replies?.data ?? []).some((r) => String(r.from?.id) === account)
      return [
        {
          person,
          label: item.from?.username || person,
          external: String(item.id),
          body: String(item.text ?? '').slice(0, 10000),
          occurred: new Date(occurred).toISOString(),
          answered: publicly ? 'public' : null,
        },
      ]
    })
    const stopped = await sql.begin(async (tx) => {
      // One thread per person. Before the batch, in the order a live comment locks them.
      const people = await tx`
        insert into mychats.threads as t(channel,account,person,label,destination,updated)
          select distinct on(person) 'instagram',${account},person,label,person,occurred
            from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
              as x(person text,label text,external text,occurred timestamptz)
            order by person,occurred desc,external
          on conflict(channel,account,person) do update set updated=greatest(t.updated,excluded.updated)
          returning id,person`
      // The owner may have cancelled while this page was read: lock the batch and check.
      const [current] = await tx`select status from mychats.batches where id=${batch.id} for update`
      if (current?.status !== 'scanning') return true
      // Comments seen before (e.g. skipped while sending was down)
      // join this catch-up; anything already answered or in flight stays as it is.
      await tx`
        with input as (
          select * from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
            as x(person text,label text,external text,body text,occurred timestamptz,answered text)
        ), people as (
          select * from jsonb_to_recordset(${JSON.stringify(people)}::text::jsonb) as p(id uuid,person text)
        )
        insert into mychats.events as e(thread,external,kind,media,body,occurred,status,batch,answered)
          select p.id,i.external,'comment',${batch.media},i.body,i.occurred,'held',${batch.id},i.answered
          from input i join people p using(person)
        on conflict(thread,kind,external) do update
          set status='held',batch=${batch.id},answered=excluded.answered,reason=null,reply=null,
            action='private',outcome='open',review_note=null
          where e.status in ('skipped','held') and (e.batch is null or e.batch=${batch.id} or e.batch not in
            (select id from mychats.batches where status = any(${OPEN})))`
      await tx`update mychats.batches set scanned=scanned+${page.items.length},cursor=${page.after ?? null}
        where id=${batch.id}`
      if (!page.after)
        await tx`update mychats.batches set status='checking',people=(
            select count(distinct thread) from mychats.events
            where batch=${batch.id} and status='held' and answered is null)
          where id=${batch.id}`
      return false
    })
    if (stopped || !page.after) return
    after = page.after
  }
}

// Where the check is in the account's chat list, kept in the batch's `cursor` between steps.
type Walk = {
  // When this read from the top began, and how far back it goes.
  began: number
  until: number
  after?: string
  round: number
  fails: number
  // The list ended before the oldest comment (Instagram leaves out old message requests): some
  // DMs may be missing from it, and the review says so.
  cut: boolean
}
// Who got a DM after their comment: reads the account's chats, newest first, back to the oldest
// comment. A chat moves to the top with every message, so when the end is reached the chats that
// moved since the start are read again, or someone answered meanwhile would look missed.
async function check(
  batch: { id: string; dm_check: string; cursor: string | null },
  account: string,
  tokens: Tokens,
  deadline: number,
) {
  const [{ first }] = await sql`select min(occurred) as first from mychats.events
    where batch=${batch.id} and status='held' and answered is distinct from 'public'`
  // Nothing to look for, or Instagram will not show DMs at all: the rest relies on MyChats and
  // public replies only, and the review says so.
  if (!first || batch.dm_check !== 'ok') return await settle(batch.id, [], null)
  const oldest = +new Date(first)
  const top = (until: number, round: number): Walk => ({
    began: Date.now(),
    until,
    round,
    fails: 0,
    cut: false,
  })
  // Only for this step: a short outage must not slow down the rest of the check.
  let small = false
  let walk: Walk = batch.cursor?.startsWith('{') ? JSON.parse(batch.cursor) : top(oldest, 0)
  const paced = async <T>(run: () => Promise<T>) => {
    const began = Date.now()
    try {
      return await run()
    } finally {
      const early = began + LOOKUP_GAP - Date.now()
      if (early > 0) await new Promise((done) => setTimeout(done, early))
    }
  }
  while (Date.now() < deadline) {
    try {
      const read = (size: number) => paced(() => chatPage(account, tokens, size, walk.after))
      const page = small
        ? await read(FEWER_CHATS)
        : await read(CHATS).catch((error) => {
            if (error instanceof Throttled || error instanceof AccessRevoked || refused(error))
              throw error
            small = true
            return read(FEWER_CHATS)
          })
      // There were chats a moment ago: an empty answer now is a glitch, not proof nothing moved.
      if (walk.round && !walk.after && !page.chats.length) throw new Transient()
      let unread = 0
      const long = page.chats.filter((c) => c.older)
      if (long.length) {
        const ours = await sql`select distinct t.person from mychats.events e
          join mychats.threads t on t.id=e.thread where e.batch=${batch.id} and e.status='held'
          and e.answered is distinct from 'public' and t.account=${account} and t.person = any(${long.map((c) => c.person)})`
        for (const chat of long.filter((c) => ours.some((o) => o.person === c.person)))
          try {
            chat.last = await paced(() => olderMessage(account, tokens, chat.older!, oldest))
          } catch (error) {
            if (error instanceof Throttled || error instanceof AccessRevoked) throw error
            // This one person's history can't be read: they count as missed, and the review says so.
            if (!walk.round) unread++
          }
      }
      const fromTop = !walk.after
      const reached = page.oldest !== null && page.oldest < walk.until
      let next: Walk | null = { ...walk, after: page.after, fails: 0 }
      if (reached || !page.after)
        // One page from the top leaves nothing that could have moved out of sight. The minute
        // allows for Instagram's clock being a little off ours.
        next = fromTop || walk.round >= ROUNDS ? null : top(walk.began - 60000, walk.round + 1)
      const cut = walk.cut || (!walk.round && !page.after && !reached)
      if (next) next.cut = cut
      const seen = walk.round || cut ? null : page.oldest
      if (!(await settle(batch.id, page.chats, next, { seen, unread, cut })) || !next) return
      walk = next
    } catch (error) {
      if (refused(error)) {
        await sql`update mychats.batches set dm_check='unavailable' where id=${batch.id}`
        return await settle(batch.id, [], null)
      }
      if (error instanceof Throttled || error instanceof AccessRevoked) throw error
      if (++walk.fails >= PAGE_TRIES)
        return await fail(batch.id, 'Instagram didn’t return your chats. Check this post again later.')
      await sql`update mychats.batches set cursor=${JSON.stringify(walk)}
        where id=${batch.id} and status='checking'`
      return
    }
  }
}
// Records one page of chats. `next` null: the last one, so everyone left got no DM. Before that,
// only comments newer than every chat still to come (`seen`) are known to have none. A public
// reply stays 'public': they are never written to again, whether a DM followed it or not.
async function settle(
  id: string,
  chats: { person: string; last: number | null }[],
  next: Walk | null,
  page: { seen: number | null; unread: number; cut: boolean } = { seen: null, unread: 0, cut: false },
) {
  const sent = chats.flatMap((c) =>
    c.last === null ? [] : [{ person: c.person, last: new Date(c.last).toISOString() }],
  )
  return await sql.begin(async (tx) => {
    // The owner may have cancelled while this page was read: lock the batch and check.
    const [current] = await tx`select status from mychats.batches where id=${id} for update`
    if (current?.status !== 'checking') return false
    if (sent.length)
      await tx`update mychats.events e set answered='dm'
        from mychats.threads t, jsonb_to_recordset(${JSON.stringify(sent)}::text::jsonb)
          as x(person text,last timestamptz)
        where e.batch=${id} and e.status='held' and t.id=e.thread and t.person=x.person
          and e.occurred<=x.last and (e.answered is null or e.answered='none')`
    const seen = page.seen === null ? null : new Date(page.seen).toISOString()
    await tx`update mychats.events set answered='none' where batch=${id} and status='held'
      and answered is null and (${!next} or occurred>${seen}::timestamptz)`
    await tx`update mychats.batches set cursor=${next && JSON.stringify(next)},
        status=case when ${!next} then 'ready' else status end,
        unreadable=unreadable+${page.unread},
        dm_check=case when ${!next && page.cut} then 'unavailable' else dm_check end,
        checked=greatest(0,people-(select count(distinct thread) from mychats.events
          where batch=${id} and status='held' and answered is null))
      where id=${id}`
    return true
  })
}

// Steps every batch that is still reading, sharing one time limit fairly so a long post
// never holds up the others. Called by the one-minute worker.
export async function advance(deadline = Date.now() + STEP_MS) {
  await promote()
  const open = await sql`select id from mychats.batches where status in ('scanning','checking')
    and (lease is null or lease<now()) order by created,id`
  for (const [i, { id }] of open.entries()) {
    const left = deadline - Date.now()
    if (left <= 0) break
    await step(id, Date.now() + left / (open.length - i))
  }
  await finishBatches()
}

async function rows(db: DB, id: string) {
  return (await db`
    select e.id,e.created,e.thread,t.label,e.body,e.occurred,e.answered,t.stopped,t.paused,
      exists(select 1 from mychats.events o where o.thread=e.thread and o.id<>e.id and o.reply is not null
        and o.status in ('queued','sending','accepted','unknown')
        -- A public reply on its own is no DM: live, they would still get one.
        and not (o.kind='comment' and o.action='public' and o.batch is null)
        and ((o.kind in ('comment','public') and o.media=e.media)
          or (o.kind not in ('comment','public') and o.created>e.occurred))
        -- "Comment again" answers what came before it, not the comment they then wrote.
        and not (o.action='public' and o.batch is not null and e.occurred>coalesce(o.claimed,o.created))) as mychats,
      exists(select 1 from mychats.events o where o.thread=e.thread and o.id<>e.id and o.media=e.media
        and o.action='public' and o.status in ('queued','sending','accepted','unknown')
        and not (o.batch is not null and e.occurred>coalesce(o.claimed,o.created))) as shown
    from mychats.events e join mychats.threads t on t.id=e.thread
    where e.batch=${id} and e.status='held'
    order by e.occurred desc, e.id`) as unknown as Row[]
}
async function ruleFor(db: DB, options: Options) {
  const [rule] = await db`select * from mychats.rules where id=${options.rule_id}`
  if (!rule) throw new Problem('Choose an automation or write a reply.')
  return rule as unknown as RuleRow
}
const CHANGED = 'Something changed since you looked. Check the result again, then send.'
async function ownRule(db: DB, options: Options) {
  const rule = options.draft ? (options.draft as RuleRow) : await ruleFor(db, options)
  if (publicOnly(rule)) throw new Problem('This automation sends no DM. Choose another one.')
  // People tap the opening message's button: an automation that is off would ignore them.
  if (rule.steps?.open && !rule.enabled && !options.draft)
    throw new Problem('Turn this automation on first: people will tap its button.')
  return rule
}
// Which automation answers a comment, or undefined when none would.
async function chooser(db: DB, media: string, options: Options): Promise<Pick> {
  if (options.custom_reply) return () => null
  if (options.live) {
    // The same pick as a live comment: a rule for this post first, then one for any post.
    const rules = (await db`select * from mychats.rules where enabled and channel='instagram'
      and trigger='comment' and (media='' or media=${media})`) as unknown as RuleRow[]
    const engine: Pick = (row) => {
      const rule = choose(rules, {
        channel: 'instagram',
        account: '',
        person: '',
        destination: '',
        label: '',
        kind: 'comment',
        external: '',
        media,
        body: row.body,
        time: 0,
      }) as RuleRow | undefined
      // A catch-up sends the DMs people missed: a comment that gets no DM live gets none here.
      return rule && !publicOnly(rule) ? rule : undefined
    }
    // The post's own automation, being set up now, goes first.
    if (!options.draft && !options.rule_id) return engine
    const own = await ownRule(db, options)
    const pick: Pick = (row) => (matches(own, row.body) ? own : engine(row))
    pick.owner = () => own
    return pick
  }
  const rule = await ownRule(db, options)
  const pick: Pick = (row) => (matches(rule, row.body) ? rule : undefined)
  pick.owner = () => rule
  return pick
}
// The same decision for preview and confirm. One reply per person: their newest comment.
function decide(
  all: Row[],
  pick: Pick,
  options: Options,
  skip: Set<string> = new Set(),
  now = Date.now(),
): Decision[] {
  // One shown as getting a DM, with nobody too old, keeps it a little past our own limit: Meta
  // allows it for 3 h more, and the owner saw no public reply to send instead.
  const seen = options.expect && !options.expect.public ? Date.parse(options.expect.at) : null
  const tooOld = (at: number) =>
    now - at > PRIVATE_AGE &&
    !(seen !== null && seen - at <= PRIVATE_AGE && now - at <= PRIVATE_AGE + 1800000)
  const main = options.rule_id ?? options.draft?.id ?? options.main
  const since = options.since ? Date.parse(options.since) : null
  const taken = new Set<string>()
  const publicly = new Set(all.filter((r) => r.answered === 'public').map((r) => r.thread))
  return all.map((row) => {
    const at = +new Date(row.occurred)
    let rule: RuleRow | null = null
    const group = ((): [Group, string] => {
      if (since !== null && at < since) return ['before', 'Before the start time']
      if (row.mychats) return ['answered', 'Already got a reply from MyChats']
      if (row.answered === 'dm') return ['answered', 'Already got a DM from you']
      if (row.answered === 'public') return ['publicly', 'Already answered under the comment']
      // Answered publicly under another of their comments: answered on this post.
      if (publicly.has(row.thread)) return ['publicly', 'Already answered under another comment']
      if (row.stopped) return ['out', 'Opted out']
      if (row.paused) return ['out', 'With a person']
      const chosen = pick(row)
      if (chosen === undefined) return ['nomatch', 'No matching words']
      rule = chosen
      // This automation's DM reaches them on another post of the run: another one may here.
      if (chosen && skip.has(row.thread + ':' + chosen.id))
        return ['repeat', 'Gets this DM on another post']
      if (taken.has(row.thread)) return ['repeat', 'Replied to their newer comment']
      // The "comment again" reply names the main automation's word, not theirs.
      if (tooOld(at) && main && chosen && chosen.id !== main)
        return ['late', 'Older than 7 days, asked for something else']
      taken.add(row.thread)
      if (tooOld(at) && row.shown) return ['publicly', 'Already answered under another comment']
      if (tooOld(at))
        return options.public_enabled
          ? ['public', 'Public reply']
          : ['public', 'Older than 7 days, public reply is off']
      return ['send', 'Private reply']
    })()
    // A comment that gets no reply still counts under the automation that covers it.
    return { row, group: group[0], note: group[1], rule: rule ?? pick.owner?.(row) ?? pick(row) ?? null }
  })
}
// Across a run's posts, one person gets each automation's DM once: for their newest comment.
// Returns, per post, the person + automation pairs it gave up.
function once(plans: Decision[][]) {
  const key = (d: Decision) => d.row.thread + ':' + (d.rule?.id ?? '')
  const moved = plans.map(() => new Set<string>())
  const newest = new Map<string, Decision>()
  for (const d of plans.flat()) {
    if (d.group !== 'send') continue
    const best = newest.get(key(d))
    if (!best || +new Date(d.row.occurred) > +new Date(best.row.occurred)) newest.set(key(d), d)
  }
  plans.forEach((plan, i) => {
    for (const d of plan)
      if (d.group === 'send' && newest.get(key(d)) !== d) {
        d.group = 'repeat'
        d.note = 'Gets this DM on another post'
        moved[i].add(key(d))
      }
  })
  return moved
}
async function planOf(db: DB, id: string, options: Options, lock = false) {
  const [batch] = lock
    ? await db`select * from mychats.batches where id=${id} for update`
    : await db`select * from mychats.batches where id=${id}`
  if (!batch) throw new Problem('Catch-up not found. Refresh the workspace.', 404)
  const pick = await chooser(db, batch.media, options)
  const all = await rows(db, id)
  return { batch, all, pick, decisions: decide(all, pick, options) }
}
function summary(decisions: Decision[]) {
  const groups: Record<string, { count: number; sample: unknown[] }> = {}
  for (const d of decisions) {
    const g = (groups[d.group] ??= { count: 0, sample: [] })
    g.count++
    if (g.sample.length < SAMPLE)
      g.sample.push({
        label: d.row.label,
        body: d.row.body.slice(0, 200),
        occurred: d.row.occurred,
        note: d.note,
      })
  }
  return groups
}

// The automations a plan answers with, the one with most people first.
function used(decisions: Decision[]) {
  const all = new Map<string, { id: string; revision: string; send: number }>()
  for (const { group, rule } of decisions) {
    if (!rule || (group !== 'send' && group !== 'public')) continue
    const r = all.get(rule.id) ?? { id: rule.id, revision: rule.revision, send: 0 }
    if (group === 'send') r.send++
    all.set(rule.id, r)
  }
  return [...all.values()].sort((a, b) => b.send - a.send)
}
// The same decisions as people, one place each: missed (gets a DM or a public reply), already
// answered, or didn't ask for it.
function people(decisions: Decision[]) {
  const best = new Map<string, number>()
  const rank = (g: Group) =>
    g === 'send' || g === 'public'
      ? 2
      : g === 'answered' || g === 'publicly' || g === 'repeat'
        ? 1
        : g === 'late'
          ? 0.5
          : 0
  for (const d of decisions) best.set(d.row.thread, Math.max(best.get(d.row.thread) ?? 0, rank(d.group)))
  const all = [...best.values()]
  return {
    missed: all.filter((x) => x === 2).length,
    answered: all.filter((x) => x === 1).length,
    other: all.filter((x) => x === 0).length,
  }
}

function single(batch: Record<string, any>) {
  if (batch.run)
    throw new Problem('This post is part of a catch-up on everything. Refresh the workspace.', 409)
}
export async function preview(id: string, options: Options) {
  const { batch, decisions } = await planOf(sql, id, options)
  single(batch)
  return { status: batch.status, groups: summary(decisions) }
}

export async function confirm(id: string, options: Options, actor: string) {
  return await confirming(() =>
    sql.begin(async (tx) => {
      checkTexts(options)
      const { batch, decisions } = await planOf(tx, id, options, true)
      single(batch)
      return await apply(tx, batch, options, decisions, actor)
    }),
  )
}
async function confirming<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (error) {
    // A live reply to the same person landed while confirming.
    if ((error as { code?: string }).code === '23505')
      throw new Problem('New replies arrived while confirming. Try again.', 409)
    throw error
  }
}
function checkTexts(options: Options) {
  if (options.public_enabled && !options.public_texts.length)
    throw new Problem('Write the public reply, or turn it off.')
}
// Queues the replies a plan decided and skips the rest, each with its own automation.
async function apply(
  tx: DB,
  batch: { id: string; status: string },
  options: Options,
  decisions: Decision[],
  actor: string,
) {
  const id = batch.id
  if (batch.status !== 'ready')
    throw new Problem('This catch-up is not ready to send. Refresh the workspace.', 409)
  let turn = 0
  const plan = decisions.map(({ row, group, note, rule }) => {
    const base = { id: row.id, rule_id: rule?.id ?? null, revision: rule?.revision ?? null }
    if (group === 'send') {
      // An automation with steps sends its opening message (with its button) first.
      const first = rule ? firstMessage(rule) : null
      return {
        ...base,
        status: 'queued',
        action: 'private',
        reply: options.custom_reply ?? first!.message.text,
        step: first?.step ?? null,
        message: first?.message.buttons ? first.message : null,
        reason: null,
      }
    }
    if (group === 'public' && options.public_enabled)
      return {
        ...base,
        status: 'queued',
        action: 'public',
        reply: options.public_texts[turn++ % options.public_texts.length],
        step: null,
        message: null,
        reason: null,
      }
    return {
      ...base,
      status: 'skipped',
      action: 'private',
      reply: null,
      step: null,
      message: null,
      reason: note,
    }
  })
  await tx`
    update mychats.events e set status=p.status,action=p.action,reply=p.reply,reason=p.reason,
      step=p.step,message=p.message,lane=1,attempts=0,next_attempt=null,rule_id=p.rule_id,revision=p.revision,
      outcome=case when p.status='skipped' then 'resolved' else 'open' end,
      review_note=case when p.status='skipped' then 'Catch-up: ' || p.reason end,
      reviewer=case when p.status='skipped' then ${actor}::uuid end,
      reviewed_at=case when p.status='skipped' then now() end
    from jsonb_to_recordset(${JSON.stringify(plan)}::text::jsonb)
      as p(id uuid,status text,action text,reply text,reason text,step text,message jsonb,rule_id uuid,revision uuid)
    where e.id=p.id and e.batch=${id} and e.status='held'`
  // Each person who gets an opening message starts that automation's steps over.
  await tx`insert into mychats.flows(thread,rule_id,stage,started)
    select distinct thread,rule_id,'opened',clock_timestamp() from mychats.events
    where batch=${id} and status='queued' and action='private' and step='open'
    on conflict(thread,rule_id) do update set stage='opened',taps=0,started=clock_timestamp(),updated=now()`
  await tx`update mychats.batches set status='sending',rule_id=${options.rule_id},
    custom_reply=${options.custom_reply},since=${options.since},public_enabled=${options.public_enabled},
    public_texts=${options.public_texts},elsewhere=${options.elsewhere ?? false} where id=${id}`
  const queued = plan.filter((p) => p.status === 'queued')
  if (!queued.length) await tx`update mychats.batches set status='done',finished=now() where id=${id}`
  return {
    private: queued.filter((p) => p.action === 'private').length,
    public: queued.filter((p) => p.action === 'public').length,
    skipped: plan.length - queued.length,
  }
}

async function runBatches(db: DB, run: string, lock = false) {
  const list = lock
    ? await db`select id,media,status from mychats.batches where run=${run} order by id for update`
    : await db`select id,media,status from mychats.batches where run=${run} order by id`
  return list as unknown as { id: string; media: string; status: string }[]
}
type Item = { id: string; options: Options }
// A post answers with its own new automation (a draft, or `rule_id` once saved), then like the live
// engine. A draft without an id yet still counts as this post's own (see `once`).
const withRules = ({ id, options }: Item): Options => ({
  ...options,
  live: true,
  draft: options.draft ? { ...options.draft, id: options.draft.id ?? id } : null,
})
// Every chosen post's plan, with each person's DM from an automation counted once.
async function planRun(db: DB, run: string, items: Item[], lock = false) {
  const all = await runBatches(db, run, lock)
  if (items.some((item) => !all.some((b) => b.id === item.id)))
    throw new Problem('Refresh the workspace.', 409)
  const plans = []
  const plain = items.map(withRules)
  for (const [i, item] of items.entries()) plans.push(await planOf(db, item.id, plain[i]))
  // A post that gave someone's DM away decides again, so their other comment there can get
  // another automation's DM. Each pass only adds pairs, so this ends.
  const skips = plans.map(() => new Set<string>())
  for (let pass = 0; pass < 10; pass++) {
    const moved = once(plans.map((p) => p.decisions))
    if (moved.every((m) => !m.size)) break
    plans.forEach((p, i) => {
      if (!moved[i].size) return
      for (const k of moved[i]) skips[i].add(k)
      p.decisions = decide(p.all, p.pick, plain[i], skips[i])
    })
  }
  return { all, plans }
}
// One review for the whole run.
// Kept posts are planned together, as the send will be; each dropped one on its own.
export async function previewRun(run: string, items: Item[], dropped: string[] = []) {
  const kept = items.filter((i) => !dropped.includes(i.id))
  const previews: Record<
    string,
    {
      status: string
      groups: ReturnType<typeof summary>
      people: ReturnType<typeof people>
      // The automations that answer here, and how many get each one's DM.
      rules: { id: string; revision: string; send: number }[]
    }
  > = {}
  // A little early: a comment saved just now may not be visible yet.
  const [{ at }] = await sql`select now()-interval '2 seconds' as at`
  let newest = +at
  const show = (plans: { batch: Record<string, any>; decisions: Decision[] }[]) => {
    for (const { batch, decisions } of plans) {
      // Everyone shown was there, however fast the check was. A Date drops the microseconds.
      for (const { row } of decisions) newest = Math.max(newest, +new Date(row.created) + 1)
      previews[batch.id] = {
        status: batch.status,
        groups: summary(decisions),
        people: people(decisions),
        rules: used(decisions),
      }
    }
  }
  if (kept.length) show((await planRun(sql, run, kept)).plans)
  for (const item of items.filter((i) => dropped.includes(i.id)))
    show((await planRun(sql, run, [item])).plans)
  return { previews, at: new Date(newest) }
}
// Sends every chosen post in one go and cancels the posts the owner dropped. Each post's
// groups are decided again now: a comment that turned 7 days old while the review waited
// gets the public reply (if on) instead of a DM.
export async function confirmRun(
  run: string,
  items: Item[],
  dropped: string[],
  actor: string,
  saveDraft?: SaveDraft,
) {
  if (!items.length) throw new Problem('Keep at least one post, or cancel the catch-up.')
  if (items.some((i) => dropped.includes(i.id))) throw new Problem('A post is both kept and dropped.')
  return await confirming(() =>
    sql.begin(async (tx) => {
      for (const item of items) checkTexts(item.options)
      // Claims lock events, then automations: take their turn before changing an automation.
      if (items.some((i) => i.options.draft || i.options.stop)) await claimTurn(tx)
      // Locked in one order, the same as pause, resume and cancel.
      const mine = new Map((await runBatches(tx, run, true)).map((b) => [b.id, b.media]))
      const ready: Item[] = []
      for (const { id, options } of items) {
        const { draft, answer, ...rest } = options
        if (options.stop) await stoppable(tx, options.stop, mine.get(id))
        if (draft && draft.media !== mine.get(id)) throw new Problem('Refresh the workspace.', 409)
        ready.push({
          id,
          options: { ...rest, answer, ...(draft && { rule_id: await saveDraft!(tx, draft, !!answer) }) },
        })
      }
      // Comments that joined after the owner looked are new ones: answered with the rest when new
      // comments are, or left for the next check.
      for (const { id, options } of ready)
        if (options.expect && !options.answer)
          await tx`update mychats.events set batch=null,answered=null,status='skipped',reason='No matching rule'
            where batch=${id} and status='held' and created>${options.expect.at}`
      // Every automation shown is still the one that was shown.
      // (A post's own new automation was just saved, so it has a new version.)
      const shown = new Map(
        ready.flatMap((i) =>
          (i.options.only ?? [])
            .filter((o) => o.id !== i.options.rule_id)
            .map((o): [string, string] => [o.id, o.revision]),
        ),
      )
      if (shown.size) {
        const now =
          await tx`select id,revision from mychats.rules where enabled and id = any(${[...shown.keys()]}::uuid[])`
        if (now.filter((r) => shown.get(r.id) === r.revision).length < shown.size)
          throw new Problem(CHANGED, 409)
      }
      const { all, plans } = await planRun(tx, run, ready, true)
      const named = new Set([...items.map((i) => i.id), ...dropped])
      // Every open post is either sent or dropped on purpose: never one the owner didn't see.
      if (all.some((b) => OPEN.includes(b.status) && !named.has(b.id)))
        throw new Problem('The catch-up changed. Refresh and review it again.', 409)
      const totals = { private: 0, public: 0, skipped: 0 }
      for (const [i, { batch, decisions }] of plans.entries()) {
        const { options } = ready[i]
        // Fewer is fine (someone was answered meanwhile), and a DM may have become a public reply.
        const seen = options.expect
        const then = decisions.filter((d) => !seen || +new Date(d.row.created) <= Date.parse(seen.at))
        const count = (g: Group) => then.filter((d) => d.group === g).length
        if (
          seen &&
          (count('send') > seen.send || count('send') + count('public') > seen.send + seen.public)
        )
          throw new Problem(CHANGED, 409)
        if (
          options.only &&
          used(decisions).some(
            (r) =>
              r.id !== options.rule_id &&
              !options.only!.some((o) => o.id === r.id && o.revision === r.revision),
          )
        )
          throw new Problem(CHANGED, 409)
        if (options.public_enabled && !options.elsewhere)
          await answersAgain(tx, batch.media, options, decisions)
        const result = await apply(tx, batch, options, decisions, actor)
        totals.private += result.private
        totals.public += result.public
        totals.skipped += result.skipped
      }
      // Last: the plans above still needed them. What is queued goes out all the same: Recovery
      // told the owner those people are answered.
      const stops = items.flatMap((i) => (i.options.stop ? [i.options.stop.id] : []))
      if (stops.length)
        await tx`update mychats.rules set enabled=false,finishing=true,updated=now(),revision=gen_random_uuid()
          where id = any(${stops}::uuid[])`
      const gone = all.filter((b) => dropped.includes(b.id) && OPEN.includes(b.status)).map((b) => b.id)
      if (gone.length) await cancelIn(tx, gone)
      return totals
    }),
  )
}
// Only this post's own automation, as the owner saw it, and never one whose button people still tap.
async function stoppable(tx: DB, stop: { id: string; revision: string }, media?: string) {
  const [rule] = await tx`select media,steps from mychats.rules where id=${stop.id}
    and revision=${stop.revision} and enabled and channel='instagram' and trigger='comment'
    for no key update`
  if (!rule || !media || rule.media !== media) throw new Problem(CHANGED, 409)
  if (rule.steps?.open)
    throw new Problem('People still need to tap this automation’s button, so it has to stay on.')
}
// A public reply asks people to comment again, because their comment is too old for a DM. That is
// only true while a live automation would answer that new comment with a DM.
async function answersAgain(db: DB, media: string, options: Options, decisions: Decision[]) {
  const old = decisions.filter((d) => d.group === 'public')
  if (!old.length) return
  const live = await chooser(db, media, {
    ...options,
    rule_id: null,
    custom_reply: null,
    live: true,
  })
  if (options.stop || old.some((d) => !live(d.row)))
    throw new Problem(
      'Turn on “Answer new comments” first. Without it, people who comment again get no DM.',
    )
}
async function cancelIn(tx: DB, ids: string[]) {
  await tx`update mychats.batches set status='cancelled',finished=now() where id = any(${ids}::uuid[])`
  await tx`update mychats.events set status='skipped',reason='Catch-up cancelled',outcome='resolved',
    review_note='Catch-up: cancelled' where batch = any(${ids}::uuid[]) and status in ('held','queued')`
}
// Pause, resume or cancel every post of a run that can be.
export async function controlRun(run: string, to: 'pause' | 'resume' | 'cancel') {
  const from = to === 'pause' ? ['sending'] : to === 'resume' ? ['paused'] : OPEN
  return await sql.begin(async (tx) => {
    const ids = (await runBatches(tx, run, true)).filter((b) => from.includes(b.status)).map((b) => b.id)
    if (!ids.length) throw new Problem('Nothing changed. Refresh and try again.', 409)
    if (to === 'cancel') return await cancelIn(tx, ids)
    await tx`update mychats.batches set status=${to === 'pause' ? 'paused' : 'sending'} where id = any(${ids}::uuid[])`
  })
}

export async function control(id: string, to: 'pause' | 'resume' | 'cancel') {
  const from = to === 'pause' ? ['sending'] : to === 'resume' ? ['paused'] : OPEN
  const status = to === 'pause' ? 'paused' : to === 'resume' ? 'sending' : 'cancelled'
  return await sql.begin(async (tx) => {
    const [batch] = await tx`update mychats.batches set status=${status},
      finished=case when ${status}::text='cancelled' then now() end
      where id=${id} and run is null and status = any(${from}::text[]) returning id`
    if (!batch) throw new Problem('Nothing changed. Refresh and try again.', 409)
    if (status === 'cancelled')
      await tx`update mychats.events set status='skipped',reason='Catch-up cancelled',outcome='resolved',
        review_note='Catch-up: cancelled' where batch=${id} and status in ('held','queued')`
  })
}
