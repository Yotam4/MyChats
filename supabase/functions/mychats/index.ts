import { z } from 'zod'
import {
  channels,
  normalize,
  buttonWords,
  choicesOf,
  verify,
  parseJson,
  parseEvents,
  openingOf,
  publicOnly,
  askedIn,
  finalOf,
  remindOf,
  nudgeOf,
  FOLLOW_UP_DELAYS,
  type Channel,
  type Rule,
  plainText,
} from './engine.ts'
import {
  origin,
  authorize,
  exchange,
  media,
  comments,
  Problem,
  type Config,
  type Tokens,
  FIELDS,
} from './providers.ts'
import {
  sql,
  markRevoked,
  readSecret,
  saveSecret,
  ingest,
  discover,
  manual,
  claimTurn,
  patiently,
  drain,
  drainSoon,
  recover,
  replyWindow,
} from './store.ts'
import {
  advance,
  confirm,
  confirmRun,
  control,
  controlRun,
  preview,
  previewRun,
  startBatch,
  startRun,
  step,
  type SaveDraft,
} from './batches.ts'
import { BOT, click } from './links.ts'
import { detail, overview } from './stats.ts'
import { savedAdd, savedEdit, savedList } from './saved.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }
const base = Deno.env.get('SUPABASE_URL')!
// Supabase runs the function in the region nearest the caller, but every query goes to the
// database's region: from Paris or Virginia (where Meta's webhooks land) to Mumbai, each of a
// reply's ~20 queries crosses continents, ~4 s in all. So requests run next to the database.
const DB_REGION = Deno.env.get('MYCHATS_DB_REGION') ?? 'ap-south-1'
const PINNED = 'forceFunctionRegion'
const hook = (channel: Channel) =>
  base + '/functions/v1/mychats/hooks/' + channel + '?' + PINNED + '=' + DB_REGION
// Hand a request from another region to the database's region, once. Returns its answer,
// null to answer here (no handover, or one that failed for a webhook or link tap, which are safe
// to run twice), or 'unavailable' for an app action that may already have run there.
const HOP = 'x-mychats-hop'
const OURS = 'x-mychats'
async function nearDatabase(req: Request, url: URL, route: string[]) {
  const here = Deno.env.get('SB_REGION')
  if (!here || here === DB_REGION || url.searchParams.has(PINNED) || req.headers.has(HOP)) return null
  // The URL parser has already resolved any dot segments, so this path stays inside mychats.
  const at = route.indexOf('mychats')
  if (at < 0) return null
  // A webhook or link tap is safe to answer here if the handover fails (events are deduped);
  // an app action may already have run there, so it waits longer and is never run twice.
  const safe = route.at(-2) === 'hooks' || req.method === 'GET' || req.method === 'HEAD'
  try {
    const to = new URL(base + '/functions/v1/' + route.slice(at).join('/'))
    url.searchParams.forEach((v, k) => to.searchParams.append(k, v))
    to.searchParams.set(PINNED, DB_REGION)
    const body =
      req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.clone().arrayBuffer()
    const forward = new Headers(req.headers)
    for (const h of ['host', 'accept-encoding', 'connection', 'keep-alive', 'transfer-encoding'])
      forward.delete(h)
    forward.set(HOP, '1')
    const res = await fetch(to, {
      method: req.method,
      headers: forward,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(safe ? 8000 : 30000),
    })
    // A gateway error (region busy or down) is not our answer: treat it as no answer.
    if (res.status >= 500 && !res.headers.has(OURS)) throw Error('Gateway ' + res.status)
    const back = new Headers(res.headers)
    back.delete('content-encoding')
    back.delete('content-length')
    return new Response(res.body, { status: res.status, headers: back })
  } catch {
    return safe ? null : ('unavailable' as const)
  }
}
const uuid = z.string().uuid()
const platform = z.enum(channels)
const maybeText = z
  .string()
  .trim()
  .max(1000)
  .refine((s) => new TextEncoder().encode(s).length <= 1000, 'Max 1,000 bytes')
const text = maybeText.min(1)
const words = z
  .array(
    z
      .string()
      .trim()
      .max(80)
      .refine((s) => !!normalize(s), 'Enter a word or phrase'),
  )
  .max(50)
// Meta's button template: titles up to 20 characters, text up to 640.
const title = z
  .string()
  .trim()
  .min(1)
  .refine((v) => [...v].length <= 20, 'Up to 20 characters')
const message = text.refine((v) => [...v].length <= 640, 'Up to 640 characters')
const followUp = z
  .object({
    text: message,
    after: z
      .number()
      .refine((v) => (FOLLOW_UP_DELAYS as readonly number[]).includes(v), 'Pick a delay from the list'),
  })
  .nullish()
const links = z
  .array(
    z.object({
      label: title,
      url: z
        .string()
        .trim()
        .max(2000)
        .regex(/^https:\/\/[^\s]+$/, 'Use a full https:// link'),
    }),
  )
  .max(3)
// Another opening button, with its own reply and links. Instagram shows 3 buttons at most.
const choice = z.object({
  id: z.number().int().min(1).max(9),
  button: title,
  reply: message,
  links,
})
const steps = z.object({
  open: z
    .object({
      text: message,
      button: title,
      more: z.array(choice).max(2).optional(),
      last: z.number().int().min(0).max(9).optional(),
    })
    .nullable(),
  gate: z.object({ text: message, button: title, again: message, remind: followUp }).nullable(),
  final: z.object({ links, nudge: followUp }),
})
const ruleSchema = z
  .object({
    id: uuid.optional(),
    revision: uuid.optional(),
    name: z.string().trim().min(1).max(80),
    channel: platform,
    trigger: z.enum(['dm', 'comment']),
    media: z.string().regex(/^\d{0,40}$/),
    keywords: words,
    exclusions: words,
    mode: z.enum(['phrase', 'exact', 'any']),
    endings: z.boolean().default(false),
    // Empty only for an automation that replies publicly and sends no DM (parseRule).
    reply: maybeText,
    priority: z.number().int().min(0).max(100),
    steps: steps.nullable().default(null),
    // Characters as the editor counts them (an emoji is one).
    public_replies: z
      .array(text.refine((s) => [...s].length <= 300, 'Public replies: up to 300 characters.'))
      .max(20)
      .default([]),
    other_replies: z
      .array(
        text.refine((s) => [...s].length <= 300, 'Replies to other comments: up to 300 characters.'),
      )
      .max(20)
      .default([]),
  })
  .refine((r) => r.mode === 'any' || r.keywords.length > 0, {
    message: 'Add a keyword or choose any comment',
    path: ['keywords'],
  })
const appSchema = z.object({
  configId: z
    .string()
    .trim()
    .regex(/^\d{1,40}$/)
    .optional(),
  appId: z.string().trim().regex(/^\d+$/),
  secret: z.string().trim().min(10),
  verify: z.string().trim().min(20),
  signingSecret: z.string().trim().default(''),
  pageId: z.string().trim().default(''),
  authUrl: z.string().trim().default(''),
  clientKey: z.string().trim().default(''),
  clientSecret: z.string().trim().default(''),
})
type RuleInput = z.infer<typeof ruleSchema>
function parseRule(value: unknown) {
  const r = ruleSchema.parse(value)
  if ((r.trigger === 'comment' && r.channel !== 'instagram') || (r.trigger === 'dm' && r.media))
    throw new Problem('Invalid trigger for this channel.')
  const s = fieldsOf(r).steps
  if (!r.reply && (s || !publicOnly(r))) throw new Problem('Write every message before saving.')
  if (s) {
    if (s.gate && !s.open) throw new Problem('Asking to follow needs the opening message.')
    if (s.gate && r.channel !== 'instagram')
      throw new Problem('Only Instagram can check who follows you.')
    if (r.channel === 'tiktok' && s.open) throw new Problem('TikTok has no buttons. Send one message.')
    if ([...r.reply].length > 640) throw new Problem('Keep the link message to 640 characters.')
    if (s.final.nudge && (!s.open || ![s.final, ...(s.open.more ?? [])].some((c) => c.links.length)))
      throw new Problem('A nudge needs the opening message and a link button.')
    // A typed reply names one button: the choices need different words (emoji don't count,
    // as for a typed reply; a title of emoji alone can only be tapped).
    // With choices, "I followed" too: while they're asked to follow, any of these may be typed.
    const typed = s.open
      ? [
          ...choicesOf({ ...r, steps: s } as Rule).map((c) => c.button),
          ...(s.open.more?.length && s.gate ? [s.gate.button] : []),
        ]
      : []
    const titles = typed.map(buttonWords).filter(Boolean)
    if (new Set(titles).size < titles.length) throw new Problem('Give each button different words.')
    const ids = (s.open?.more ?? []).map((c) => c.id)
    if (new Set(ids).size < ids.length) throw new Problem('Invalid choices.')
    // Without buttons (TikTok, or Instagram refusing them) the links go into the text.
    const rule = { ...r, id: '00000000-0000-4000-8000-000000000000', steps: s } as Rule
    const open = openingOf(rule)
    const each = choicesOf(rule).flatMap((c) => [finalOf(rule, c.id), nudgeOf(rule, c.id)])
    for (const m of [...each, open, remindOf(rule)].filter((m) => !!m))
      if (new TextEncoder().encode(plainText(m)).length > 1000)
        throw new Problem(
          'Shorten the message or its links: with the links in the text it passes 1,000 bytes.',
        )
  }
  return r
}
// The editable fields of an automation, live or draft.
function fieldsOf(r: RuleInput) {
  const { name, trigger, channel, keywords, exclusions, media, mode, endings, priority, reply } = r
  // Plain steps (no buttons, no links) are the one-message automation: store null.
  const s = r.steps
  // No empty list of more choices: an automation with one button stores as it always did.
  const open =
    s?.open &&
    (s.open.more?.length
      ? s.open
      : { text: s.open.text, button: s.open.button, ...(s.open.last ? { last: s.open.last } : {}) })
  const steps = s && (s.open || s.gate || s.final.links.length) ? { ...s, open: open || null } : null
  // Only a comment has something to reply under.
  const public_replies = r.trigger === 'comment' ? r.public_replies : []
  // The others are the comments without its keywords, next to a DM for those with them.
  const other_replies = r.trigger === 'comment' && r.mode !== 'any' && reply ? r.other_replies : []
  return {
    name,
    trigger,
    channel,
    keywords,
    exclusions,
    media,
    mode,
    endings,
    priority,
    reply,
    steps,
    public_replies,
    other_replies,
  }
}
// Buttons only work once Meta sends us the taps (the messaging_postbacks webhook).
async function canTap(db: typeof sql, channel: Channel, steps: unknown) {
  if (channel === 'tiktok' || !(steps as Rule['steps'])?.open) return
  const [c] = await db`select fields from mychats.channels where channel=${channel}`
  if (
    !String(c?.fields ?? '')
      .split(',')
      .includes('messaging_postbacks')
  )
    throw new Problem(
      'Reconnect ' +
        (channel === 'instagram' ? 'Instagram' : 'Facebook') +
        ' in Channels first, so button taps reach MyChats.',
    )
}
// Rule columns as postgres.js writes them: steps as jsonb.
function columns(db: typeof sql, r: RuleInput) {
  const f = fieldsOf(r)
  return { ...f, steps: f.steps ? db.json(f.steps) : null }
}
// The connected account a live automation may send from, or null.
async function liveAccount(db: typeof sql, channel: Channel): Promise<string | null> {
  const [c] = await db`select account from mychats.channels where channel=${channel}
    and token_secret is not null and (channel='tiktok' or verified_at is not null or received_at is not null)
    and issue is null and (expires is null or expires>now()) for share`
  return c?.account ?? null
}
async function auth(path: string, request: RequestInit) {
  const res = await fetch(base + '/auth/v1/' + path, {
    ...request,
    headers: {
      apikey: Deno.env.get('SUPABASE_ANON_KEY')!,
      'content-type': 'application/json',
      ...request.headers,
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok && data.error_code === 'email_not_confirmed' && path.startsWith('token?'))
    return { confirm: true }
  // Only a refused login or token is a 401: an Auth rate limit or outage must not sign anyone out.
  if (res.status === 429) throw new Problem('Too many requests. Try again later.', 429)
  if (res.status >= 500) throw new Problem('Sign-in service unavailable. Try again shortly.', 503)
  if (!res.ok) throw new Problem('Check your login, email confirmation and workspace access.', 401)
  return data
}
async function allowed(email: string) {
  const rows = await sql`select 1 from mychats.operators where email=${email.toLowerCase()}`
  // Same answer as a wrong password, so the login form never reveals who is an operator.
  if (!rows.length) throw new Problem('Check your login, email confirmation and workspace access.', 401)
}
async function enroll(email: string, code: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  await sql.begin(async (tx) => {
    const [ticket] = await tx`update mychats.runtime set invite_hash=null,invite_until=null
 where invite_hash=${hex} and invite_until>now() and not exists(select 1 from mychats.operators) returning singleton`
    if (!ticket) throw new Problem('This setup code is invalid, expired or already used.', 403)
    await tx`insert into mychats.operators(email) values(${email.toLowerCase()})`
  })
}
async function operator(authorization: string | null, recovery = false) {
  if (!authorization?.startsWith('Bearer ')) throw new Problem('Sign in to continue.', 401)
  const user = await auth('user', { headers: { authorization } })
  if (!user.email_confirmed_at || !user.email || user.is_anonymous)
    throw new Problem('Confirm your email first.', 403)
  // Require both workspace membership and an unrevoked Auth session in one snapshot.
  const claims = JSON.parse(atob(authorization.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
  // A recovery-only session must never open the operator dashboard and vice versa.
  const isRecovery =
    Array.isArray(claims.amr) && claims.amr.some((a: { method: string }) => a.method === 'recovery')
  if (recovery !== isRecovery) throw new Problem('Start a new password reset or sign in again.', 403)
  const [session] = await sql`
    select s.id from mychats.operators o left join auth.sessions s
      on s.id=${uuid.parse(claims.session_id)} and s.user_id=${user.id}
    where o.email=${user.email.toLowerCase()}`
  if (!session) throw new Problem('Check your login, email confirmation and workspace access.', 403)
  if (!session.id) throw new Problem('Sign in again.', 401)
  return { id: session.id, email: user.email }
}
const resetUrl = origin + '/reset-password'
const base64url = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const localLogout = (authorization: string) =>
  fetch(base + '/auth/v1/logout?scope=local', {
    method: 'POST',
    headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY')!, authorization },
  })

// Auth silently substitutes Site URL for an unlisted redirect. Test the same
// PKCE error redirect with an invalid value, never follow it or log its query.
async function checkResetRedirect() {
  const probe = new URL(base + '/auth/v1/verify')
  probe.search = new URLSearchParams({
    redirect_to: resetUrl,
    type: 'recovery',
    token: 'pkce_synthetic-expired-' + crypto.randomUUID(),
  }).toString()
  const response = await fetch(probe, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  const location = response.headers.get('location')
  const target = location && new URL(location)
  if (
    ![302, 303].includes(response.status) ||
    !target ||
    target.origin + target.pathname !== resetUrl ||
    target.username ||
    target.password
  )
    throw new Problem(
      'Password reset is unavailable. Check the production redirect in Supabase Auth.',
      503,
    )
}

async function requestPassword(b: Record<string, unknown>) {
  const email = z.string().trim().email().toLowerCase().parse(b.email)
  const challenge = base64url.parse(b.challenge)
  await checkResetRedirect()
  const [eligible] =
    await sql`select 1 from mychats.operators o join auth.users u on lower(u.email)=o.email
    where o.email=${email} and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until < now())`
  if (eligible) {
    const response = await fetch(base + '/auth/v1/recover?redirect_to=' + encodeURIComponent(resetUrl), {
      method: 'POST',
      headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY')!, 'content-type': 'application/json' },
      body: JSON.stringify({ email, code_challenge: challenge, code_challenge_method: 's256' }),
      redirect: 'error',
    })
    // Keep the public response identical for unlisted and throttled addresses.
    if (!response.ok) console.warn('Password reset email unavailable', response.status)
  }
  return { ok: true }
}

async function finishPassword(b: Record<string, unknown>) {
  const code = uuid.parse(b.code)
  const verifier = base64url.parse(b.verifier)
  const password = z.string().min(12).max(150).parse(b.password)
  const grant = await auth('token?grant_type=pkce', {
    method: 'POST',
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
  }).catch(() => {
    throw new Problem('This reset link is invalid or expired. Request a new one.')
  })
  if (!grant.access_token) throw new Problem('Request a new reset link.')
  // The grant never leaves this request. Require Auth validation, a recovery
  // claim, current operator membership and a live session before updating.
  const authorization = 'Bearer ' + grant.access_token
  try {
    await operator(authorization, true)
    const result = await fetch(base + '/auth/v1/user', {
      method: 'PUT',
      headers: {
        apikey: Deno.env.get('SUPABASE_ANON_KEY')!,
        'content-type': 'application/json',
        authorization,
      },
      body: JSON.stringify({ password }),
      redirect: 'error',
    })
    if (!result.ok)
      throw new Problem(
        'Password update declined. Request a new link and choose a different strong password.',
      )
    return { ok: true }
  } finally {
    // Supabase can also revoke the session during the password change.
    await localLogout(authorization).catch(() => console.warn('Recovery session cleanup failed'))
  }
}

// A person's columns for the Inbox. `asked`: the last thing they wrote that nobody answered (or
// the owner's own reply that did not go out), while a reply is still allowed. `last`: the
// line under their name.
const contact = () => sql`t.id,t.channel,t.label,t.paused,t.stopped,t.last_dm,t.updated,t.handled,
  t.quiet_until,${asked()} as asked,
  (select json_build_object('kind',e.kind,'body',e.body,'reply',e.reply,'status',e.status,'at',e.occurred)
    from mychats.events e where e.thread=t.id and not (e.kind='followup' and e.reply is null)
      and not (e.kind in ('followup','public') and e.status in ('skipped','failed'))
      and not (e.batch is not null and e.status in ('held','skipped'))
    order by e.created desc,e.id desc limit 1) as last`
const canAnswer = () => sql`(not t.stopped and t.last_dm > now() + interval '30 seconds'
  - case t.channel when 'tiktok' then interval '48 hours' else interval '24 hours' end)`
const asked = () => sql`(case when ${canAnswer()} then (select max(e.occurred) from mychats.events e
  where e.thread=t.id and e.kind in ('dm','manual') and e.status in ('skipped','failed')
    and coalesce(e.reason,'') not in ('Preferences updated','Opted out')
    -- A typed button title that needed nothing more.
    and not (e.outcome='resolved' and coalesce(e.review_note,'') like 'Tap:%')
    and e.occurred > coalesce(t.handled,'-infinity')) end)`
// One event as the screens read it.
const item = () => sql`e.id,e.thread,e.kind,e.body,e.reply,e.status,e.reason,e.occurred,e.rule_id,
  e.created,e.media,e.outcome,e.review_note,e.step,e.message,e.action,
  exists(select 1 from mychats.links l where l.event=e.id and l.first_click is not null) as clicked`
async function workspace(email: string, summary: boolean, since?: Date) {
  // Only fetch message bodies on screens that display conversations.
  const [info] = await sql`
    select
      (select json_agg(c order by c.channel) from (
        select channel,app_secret is not null as configured,token_secret is not null as connected,
          label,account,expires,verified_at,received_at,issue,instagram_login,signed_at,
          fields,buttons_rejected,follow_issue from mychats.channels
      ) c) as connections,
      (select json_agg(r order by r.priority desc,r.updated desc,r.id) from (
        select r.* from mychats.rules r
      ) r) as rules,
      (select count(*)::int from mychats.threads t join mychats.channels c using(channel,account)
        where ${asked()} is not null) as waiting`
  const base = {
    email,
    connections: info.connections ?? [],
    rules: info.rules ?? [],
    waiting: info.waiting,
    settings: { reply_window_hours: Math.round((await replyWindow(sql)) / 3600000) },
    batches: await batches(),
  }
  if (summary) return { ...base, threads: [], events: [] }
  // The next poll asks only for what changed after this point. The overlap covers
  // transactions that were still open when this one read; the browser merges by id.
  const [{ cursor }] = await sql`select now() - interval '60 seconds' as cursor`
  if (since) {
    const [delta] = await sql`
      with changed as materialized (
        select ${item()}
        from mychats.events e join mychats.threads t on t.id=e.thread
        join mychats.channels c using(channel,account)
        where e.changed > ${since} and not (e.batch is not null and e.status in ('held','skipped'))
        order by e.changed desc limit ${DELTA_LIMIT}
      )
      select
        (select json_agg(e) from changed e) as events,
        (select json_agg(t) from (
          select ${contact()}
          from mychats.threads t join mychats.channels c using(channel,account)
          where t.updated > ${since} or t.id in (select thread from changed)
          limit ${DELTA_LIMIT}
        ) t) as threads`
    const events = delta.events ?? []
    // Too much changed: tell the browser to reload everything instead.
    return {
      ...base,
      since,
      cursor,
      full: events.length >= DELTA_LIMIT || (delta.threads ?? []).length >= DELTA_LIMIT,
      threads: delta.threads ?? [],
      events,
    }
  }
  // Keep contacts for every event in the review queue, including imported history
  // with an older thread timestamp. Never join across disconnected accounts.
  const [activity] = await sql`
    with recent as materialized (
      select ${item()}
      from mychats.events e join mychats.threads t on t.id=e.thread
      join mychats.channels c using(channel,account)
      -- Catch-up rows waiting for confirm, or skipped by it, live on the catch-up screen.
      where true and not (e.batch is not null and e.status in ('held','skipped'))
      order by e.created desc,e.id desc limit 500
    ), contacts as (
      (select t.id from mychats.threads t join mychats.channels c using(channel,account)
        order by t.updated desc, t.id desc limit 200)
      union select thread from recent
      -- Whoever waits is listed, however many wrote since.
      union (select t.id from mychats.threads t join mychats.channels c using(channel,account)
        where ${asked()} is not null order by t.last_dm desc limit 200)
    )
    select
      (select json_agg(e order by created desc,id desc) from recent e) as events,
      (select json_agg(detail order by detail.updated desc,detail.id desc) from (
        select ${contact()}
        from contacts join mychats.threads t using(id)
      ) detail) as threads`
  return { ...base, cursor, threads: activity.threads ?? [], events: activity.events ?? [] }
}
const DELTA_LIMIT = 500
// Open catch-ups, every post of the 5 latest runs and of any still open or just finished, and the 20 newest single-post ones that ended in the last
// week, with a tally of their replies. An open one is never cut off by the limit.
async function batches() {
  const list = await sql`
    with latest as (select run from mychats.batches where run is not null and created > now() - interval '30 days'
      group by run order by max(created) desc limit 5),
    active as (select distinct run from mychats.batches where run is not null
      and (finished is null or finished > now() - interval '1 day')),
    shown as (
      select id from mychats.batches
        where status in ('waiting','scanning','checking','ready','sending','paused')
          or run in (select run from latest) or run in (select run from active)
      union
      (select id from mychats.batches where finished > now() - interval '7 days' and run is null
        order by created desc limit 20)
    )
    select b.id,b.media,b.run,b.caption,b.posted,b.status,b.total,b.scanned,b.people,b.checked,b.dm_check,
      b.unreadable,b.issue,b.public_enabled,b.public_texts,b.custom_reply,b.rule_id,b.since,b.created,b.finished,
      coalesce((select json_object_agg(k, n) from (
        select case when e.status='skipped' and e.reason='Catch-up cancelled' and e.reply is not null
            then 'cancelled' else e.status end || ':' || e.action as k,
          count(*)::int as n from mychats.events e
        where e.batch=b.id group by 1) x), '{}') as counts,
      -- While it reads: how many people already have an answer, and how many have none.
      case when b.status in ('checking','ready') then (select json_build_object(
          'answered',count(*) filter (where a), 'missed',count(*) filter (where not a and m))
        from (select bool_or(answered in ('dm','public')) is true as a, bool_or(answered='none') is true as m
          from mychats.events where batch=b.id and status='held' group by thread) x) end as found
    from mychats.batches b join shown using(id)
    order by b.created desc`
  // Captions run to 2,200 letters, and this goes out on every refresh.
  return list.map((b) => ({ ...b, caption: b.caption.slice(0, 80), asked: askedIn(b.caption) }))
}
const catchUp = z
  .object({
    rule_id: uuid.nullable(),
    custom_reply: text.nullable(),
    since: z.iso.datetime({ offset: true }).nullable(),
    public_enabled: z.boolean(),
    public_texts: z.array(text.max(300)).max(4),
  })
  .refine((o) => !!o.rule_id !== !!o.custom_reply, 'Choose an automation or write a reply.')
// The automation of one post, written on the Recovery screen.
function postRule(value: unknown) {
  const r = parseRule(value)
  if (r.channel !== 'instagram' || r.trigger !== 'comment' || !r.media)
    throw new Problem('Choose an automation for this post.')
  return r as Rule
}
// Saves it while the catch-up is sent, on when it should answer new comments too.
const saveDraft: SaveDraft = async (tx, draft, on) => {
  const r = draft as RuleInput
  const account = await liveAccount(tx, r.channel)
  if (!account) throw new Problem('Check the Instagram connection first.')
  if (on) await canTap(tx, r.channel, fieldsOf(r).steps)
  // Someone set one up since this result was opened: two would compete for each comment.
  const others = (await tx`select * from mychats.rules where enabled and channel='instagram'
    and trigger='comment' and media=${r.media}`) as unknown as Rule[]
  const other = others.find((o) => !publicOnly(o) || o.mode !== 'any')
  if (other)
    throw new Problem(
      publicOnly(other)
        ? '“' + other.name + '” already answers this post with public replies only. Turn it off first.'
        : 'This post has an automation now. Look at the result again.',
      409,
    )
  const record = { ...columns(tx, r), account, enabled: on, finishing: false }
  const [row] = r.id
    ? await tx`update mychats.rules set ${tx(record)},draft=null,updated=now(),revision=gen_random_uuid()
        where id=${r.id} and revision=${uuid.parse(r.revision)} and not enabled
          and channel='instagram' and trigger='comment' and media=${r.media} returning id`
    : await tx`insert into mychats.rules ${tx(record)} returning id`
  if (!row) throw new Problem('The automation changed. Refresh and try again.', 409)
  return row.id
}
// A run's posts each get the automation the live engine would pick, or the one written for them.
const runItems = z
  .array(
    z.object({
      id: uuid,
      public_enabled: z.boolean(),
      public_texts: z.array(text.max(300)).max(4),
      // The automation the owner is setting up on a post none answers yet.
      draft: z.unknown().optional(),
      answer: z.boolean().default(false),
      // The post's live automation to turn off with this send.
      stop: z.object({ id: uuid, revision: uuid }).optional(),
      // Another app answers people who comment again.
      elsewhere: z.boolean().default(false),
      // The live automations the screen showed, and how many people it said get a message.
      only: z
        .array(z.object({ id: uuid, revision: uuid }))
        .max(100)
        .optional(),
      expect: z
        .object({
          send: z.number().int().min(0),
          public: z.number().int().min(0),
          at: z.iso.datetime({ offset: true }),
        })
        .optional(),
      main: uuid.optional(),
    }),
  )
  .max(50)
  .transform((items) =>
    items.map(({ id, draft, ...rest }) => ({
      id,
      options: {
        rule_id: null,
        custom_reply: null,
        since: null,
        draft: draft ? postRule(draft) : null,
        ...rest,
      },
    })),
  )
function checkInstagramWebhook(login: string | null, verifiedAt: unknown) {
  if (login === 'unified' && !verifiedAt)
    throw new Problem(
      'Verify the Instagram webhook in Meta and select comments and messages. Refresh Channels before continuing.',
      409,
    )
}
const nothingChanged = 'Nothing changed. Refresh and try again.'
async function api(req: Request, action: string, b: Record<string, unknown>) {
  if (action === 'password-request') return requestPassword(b)
  if (action === 'password-reset') return finishPassword(b)
  const redirect = '?redirect_to=' + encodeURIComponent(origin + '/')
  if (action === 'resend') {
    const email = z.string().trim().email().parse(b.email)
    await allowed(email)
    await auth('resend' + redirect, { method: 'POST', body: JSON.stringify({ type: 'signup', email }) })
    return { confirm: true }
  }
  if (action === 'login' || action === 'signup') {
    const info = z
      .object({
        email: z.string().trim().email(),
        password: z
          .string()
          .min(action === 'signup' ? 12 : 8)
          .max(150),
      })
      .parse(b)
    if (action === 'signup' && b.invite)
      await enroll(info.email, z.string().trim().max(100).parse(b.invite))
    await allowed(info.email)
    const data = await auth(action === 'login' ? 'token?grant_type=password' : 'signup' + redirect, {
      method: 'POST',
      body: JSON.stringify(info),
    })
    if (!data.access_token) return { confirm: true }
    if (!data.user?.email_confirmed_at) throw new Problem('Confirm your email before signing in.')
    return { access: data.access_token, refresh: data.refresh_token }
  }
  if (action === 'refresh') {
    // Stay signed in until sign-out: trade the refresh token for a new pair, then run
    // the same operator, session and non-recovery checks as every other request.
    const refresh_token = z.string().min(8).max(500).parse(b.refresh)
    const data = await auth('token?grant_type=refresh_token', {
      method: 'POST',
      body: JSON.stringify({ refresh_token }),
    })
    if (!data.access_token) throw new Problem('Sign in again.', 401)
    await operator('Bearer ' + data.access_token)
    return { access: data.access_token, refresh: data.refresh_token }
  }
  const user = await operator(req.headers.get('authorization'))
  if (action === 'workspace')
    return workspace(
      user.email,
      b.summary === true,
      b.since == null ? undefined : z.coerce.date().parse(b.since),
    )
  if (action === 'thread') {
    // One person's own history: the workspace holds only the newest 500 of everyone.
    // As JSON: a Date would lose the microseconds, and these times come back as "seen".
    const [{ events }] =
      await sql`select json_agg(e) as events from (select ${item()} from mychats.events e
      join mychats.threads t on t.id=e.thread join mychats.channels c using(channel,account)
      where e.thread=${uuid.parse(b.id)} and not (e.batch is not null and e.status in ('held','skipped'))
      order by e.created desc,e.id desc limit 200) e`
    return { events: events ?? [] }
  }
  if (action === 'logout') {
    const result = await localLogout(req.headers.get('authorization')!)
    return { ok: result.ok }
  }
  if (action === 'stats-overview') return { rules: await overview(sql) }
  if (action === 'stats')
    return await detail(sql, uuid.parse(b.id), z.enum(['7', '30', 'all']).parse(b.range))
  if (action === 'saved') return await savedList(sql)
  if (action === 'saved-add') {
    const bodies = z.array(text).min(1).max(20).parse(b.texts)
    await sql.begin((tx) => savedAdd(tx, bodies))
    return await savedList(sql)
  }
  if (action === 'saved-edit') {
    await savedEdit(sql, uuid.parse(b.id), text.parse(b.text))
    return await savedList(sql)
  }
  if (action === 'saved-delete') {
    await sql`delete from mychats.saved_replies where id=${uuid.parse(b.id)}`
    return await savedList(sql)
  }
  if (action === 'saved-used') {
    await sql`update mychats.saved_replies set used=clock_timestamp() where id=${uuid.parse(b.id)}`
    return { ok: true }
  }
  if (action === 'settings') {
    const hours = z.number().int().min(1).max(168).parse(b.reply_window_hours)
    await sql`update mychats.settings set reply_window=make_interval(hours => ${hours})`
    return { ok: true }
  }
  if (action === 'save') {
    const r = parseRule(b.rule)
    return await sql.begin(async (tx) => {
      const [channel] =
        await tx`select account from mychats.channels where channel=${r.channel} for share`
      const record = { ...columns(tx, r), account: channel.account }
      if (!r.id) {
        const [row] =
          await tx`insert into mychats.rules ${tx({ ...record, enabled: false })} returning id,revision`
        return row
      }
      const [row] =
        await tx`select enabled,channel from mychats.rules where id=${r.id} and revision=${uuid.parse(r.revision)} for update`
      if (!row) throw new Problem('Rule changed. Refresh and try again.')
      if (row.enabled && row.channel !== r.channel)
        throw new Problem('Turn the automation off to change its channel.')
      // A live automation keeps running; the edit waits as a draft until published.
      const [saved] = row.enabled
        ? await tx`update mychats.rules set draft=${tx.json(fieldsOf(r))},revision=gen_random_uuid() where id=${r.id} returning id,revision`
        : await tx`update mychats.rules set ${tx(record)},draft=null,updated=now(),revision=gen_random_uuid() where id=${r.id} returning id,revision`
      return saved
    })
  } else if (action === 'publish' || action === 'discard') {
    const id = uuid.parse(b.id)
    await sql.begin(async (tx) => {
      const [row] =
        await tx`select * from mychats.rules where id=${id} and revision=${uuid.parse(b.revision)} and draft is not null for update`
      if (!row) throw new Problem('Rule changed. Refresh and try again.')
      if (action === 'discard') {
        await tx`update mychats.rules set draft=null,revision=gen_random_uuid() where id=${id}`
        return
      }
      let d: RuleInput
      try {
        d = parseRule(row.draft)
      } catch {
        throw new Problem('This draft is out of date. Discard it and edit the automation again.')
      }
      const account = await liveAccount(tx, d.channel)
      if (row.enabled && (!account || (row.account && row.account !== account)))
        throw new Problem('Check the connection and save this rule for the current account first.')
      if (row.enabled) await canTap(tx, d.channel, fieldsOf(d).steps)
      // `updated` marks when the automation went live; publishing keeps it, so a
      // comment made just before the publish still matches the new version.
      await tx`update mychats.rules set ${tx({ ...columns(tx, d), account: account ?? row.account })},draft=null,revision=gen_random_uuid() where id=${id}`
    })
  } else if (action === 'toggle') {
    const active = z.boolean().parse(b.enabled)
    const id = uuid.parse(b.id)
    await sql.begin(async (tx) => {
      await claimTurn(tx)
      const [rule] =
        await tx`select channel,account,steps from mychats.rules where id=${id} and revision=${uuid.parse(b.revision)} for update`
      if (!rule) throw new Problem('Rule changed. Refresh and try again.')
      const account = active ? await liveAccount(tx, rule.channel) : null
      if (active && (!account || (rule.account && rule.account !== account)))
        throw new Problem('Check the connection and save this rule for the current account first.')
      if (active) await canTap(tx, rule.channel, rule.steps)
      await tx`update mychats.rules set enabled=${active},finishing=false,account=coalesce(${account},account),updated=now(),revision=gen_random_uuid() where id=${id}`
      if (!active)
        // A live public reply that was still waiting needs no review: nobody missed a DM.
        await tx`update mychats.events e set status='skipped',reason='Automation turned off',
          outcome=case when q.quiet then 'resolved' else e.outcome end,
          review_note=case when q.quiet then 'Public reply: Automation turned off' else e.review_note end,
          finished=case when q.quiet then now() else e.finished end
          from (select id,action='public' and batch is null as quiet from mychats.events
            where rule_id=${id} and status='queued') q
          where e.id=q.id and e.status='queued'`
    })
  } else if (action === 'delete') {
    const gone =
      await sql`delete from mychats.rules where id=${uuid.parse(b.id)} and revision=${uuid.parse(b.revision)} and not enabled`
    if (!gone.count) throw new Problem(nothingChanged)
  } else if (action === 'pause') {
    const changed =
      await sql`update mychats.threads set paused=${z.boolean().parse(b.paused)},quiet_until=null,updated=now() where id=${uuid.parse(b.id)}`
    if (!changed.count) throw new Problem(nothingChanged)
  } else if (action === 'handled') {
    // "No answer needed", and its undo (the value from before).
    const at = z.iso.datetime({ offset: true }).nullable().parse(b.at)
    const changed = await sql`update mychats.threads set handled=${at}::text::timestamptz,updated=now()
      where id=${uuid.parse(b.id)}`
    if (!changed.count) throw new Problem(nothingChanged)
  } else if (action === 'manual') {
    const seen = z.iso.datetime({ offset: true }).optional().parse(b.seen)
    await manual(uuid.parse(b.id), text.parse(b.reply), uuid.parse(b.request), seen)
    EdgeRuntime.waitUntil(drain())
  } else if (action === 'erase') {
    const gone = await sql`delete from mychats.threads where id=${uuid.parse(b.id)}`
    if (!gone.count) throw new Problem(nothingChanged)
  } else if (action === 'review') {
    const outcome = z.enum(['open', 'resolved', 'dismissed']).parse(b.outcome)
    const note = z.string().trim().max(500).parse(b.note)
    if (outcome !== 'open' && !note) throw new Problem('Add a short reason for this decision.')
    const updated =
      await sql`update mychats.events e set outcome=${outcome},review_note=${note},reviewer=${user.id},reviewed_at=now()
 from mychats.threads t join mychats.channels c using(channel,account)
 where e.thread=t.id and e.id=${uuid.parse(b.id)} and e.kind<>'manual'
 and e.status not in ('queued','sending') returning e.id`
    if (!updated.length) throw new Problem('Case unavailable or still sending. Refresh the workspace.')
  } else if (action === 'batch-start') {
    const id = await startBatch(z.string().regex(/^\d+$/).parse(b.media), user.id)
    EdgeRuntime.waitUntil(step(id))
    return { id }
  } else if (action === 'batch-preview') {
    return await preview(uuid.parse(b.id), catchUp.parse(b.options))
  } else if (action === 'batch-confirm') {
    const result = await confirm(uuid.parse(b.id), catchUp.parse(b.options), user.id)
    EdgeRuntime.waitUntil(drain())
    return result
  } else if (action === 'run-start') {
    const posts = z.array(z.string().regex(/^\d+$/)).max(50).parse(b.posts)
    const result = await startRun(posts, user.id)
    EdgeRuntime.waitUntil(advance())
    return result
  } else if (action === 'run-preview') {
    return await previewRun(
      uuid.parse(b.run),
      runItems.parse(b.items),
      z
        .array(uuid)
        .max(50)
        .parse(b.dropped ?? []),
    )
  } else if (action === 'run-confirm') {
    const result = await confirmRun(
      uuid.parse(b.run),
      runItems.parse(b.items),
      z
        .array(uuid)
        .max(50)
        .parse(b.dropped ?? []),
      user.id,
      saveDraft,
    )
    EdgeRuntime.waitUntil(drain())
    return result
  } else if (action === 'run-pause' || action === 'run-resume' || action === 'run-cancel') {
    const to = action.slice(4) as 'pause' | 'resume' | 'cancel'
    await controlRun(uuid.parse(b.run), to)
    if (to === 'resume') EdgeRuntime.waitUntil(drain())
  } else if (action === 'batch-pause' || action === 'batch-resume' || action === 'batch-cancel') {
    const to = action.slice(6) as 'pause' | 'resume' | 'cancel'
    await control(uuid.parse(b.id), to)
    if (to === 'resume') EdgeRuntime.waitUntil(drain())
  } else if (action === 'discover' || action === 'media') {
    const [link] =
      await sql`select account,token_secret from mychats.channels where channel='instagram' and token_secret is not null and issue is null and (expires is null or expires>now())`
    if (!link) throw new Problem('Connect Instagram to read posts and comments.')
    const tokens = await readSecret<Tokens>(sql, link.token_secret)
    try {
      if (action === 'media') return { items: await media(link.account, tokens) }
      const post = z.string().regex(/^\d+$/).parse(b.media)
      const page = await comments(link.account, tokens, post)
      return { ...(await discover(link.account, post, page.items)), more: page.more }
    } catch (error) {
      await markRevoked(link.token_secret, error)
      throw error
    }
  } else {
    const channel = platform.parse(b.channel)
    if (action === 'configure') {
      const c = appSchema.parse(b.config)
      if (channel === 'instagram') {
        if (!c.configId || c.appId === c.configId)
          throw new Problem('Enter the separate Meta app ID and Unified Login configuration ID.')
        if (c.signingSecret)
          throw new Problem('Unified Login uses the Meta app secret for webhook signatures.')
      } else if (c.configId) throw new Problem('Configuration IDs apply to Instagram only.')
      if (channel === 'facebook' && !/^\d+$/.test(c.pageId))
        throw new Problem('Enter the numeric Facebook Page ID.')
      if (channel === 'tiktok') {
        if (!c.clientKey || !c.clientSecret || !c.authUrl)
          throw new Problem('Complete TikTok authorization settings.')
        authorize(channel, c, 'verify')
      }
      await sql.begin(async (tx) => {
        const [row] = await tx`select * from mychats.channels where channel=${channel} for update`
        if (row.token_secret) throw new Problem('Disconnect first to change credentials.')
        const ref = await saveSecret(tx, c, row.app_secret)
        await tx`update mychats.channels set app_secret=${ref},instagram_login=${channel === 'instagram' ? 'unified' : null},signed_at=null,generation=gen_random_uuid(),issue=null,verified_at=null where channel=${channel}`
      })
    } else if (action === 'forget') {
      await sql.begin(async (tx) => {
        const [row] = await tx`select * from mychats.channels where channel=${channel} for update`
        if (row.token_secret) throw new Problem('Disconnect before removing developer settings.')
        await tx`update mychats.channels set app_secret=null,instagram_login=null,signed_at=null,verified_at=null,generation=gen_random_uuid() where channel=${channel}`
        await tx`delete from vault.secrets where id=${row.app_secret}`
      })
    } else if (action === 'disconnect') {
      await sql.begin(async (tx) => {
        const [row] = await tx`select * from mychats.channels where channel=${channel} for update`
        await tx`update mychats.rules set enabled=false,finishing=false,revision=gen_random_uuid() where channel=${channel}`
        await tx`update mychats.channels set token_secret=null,account=null,label=null,expires=null,issue=null,received_at=null,generation=gen_random_uuid() where channel=${channel}`
        await tx`delete from vault.secrets where id=${row.token_secret}`
      })
    } else if (action === 'connect') {
      const [row] =
        await sql`select app_secret,instagram_login,verified_at,generation from mychats.channels where channel=${channel}`
      if (!row?.app_secret) throw new Problem('Register this developer app before connecting.')
      if (channel === 'instagram') checkInstagramWebhook(row.instagram_login, row.verified_at)
      const [state] =
        await sql`insert into mychats.states(actor,channel,generation) select ${user.id},channel,generation from mychats.channels where channel=${channel} and generation=${row.generation} returning *`
      if (!state) throw new Problem('Connection changed. Start again.')
      const config = await readSecret<Config>(sql, row.app_secret)
      return { url: authorize(channel, config, state.nonce), state: state.nonce }
    } else if (action === 'callback') {
      const [state] =
        await sql`delete from mychats.states where nonce=${uuid.parse(b.state)} and actor=${user.id} and channel=${channel} and expires>now() returning *`
      if (!state) throw new Problem('Expired connection. Start again.')
      const [row] =
        await sql`select * from mychats.channels where channel=${channel} and generation=${state.generation}`
      if (!row) throw new Problem('Connection changed. Start again.')
      if (channel === 'instagram') checkInstagramWebhook(row.instagram_login, row.verified_at)
      const grant = await exchange(
        channel,
        await readSecret<Config>(sql, row.app_secret),
        z.string().min(1).parse(b.code),
        hook(channel),
        row.account,
      )
      await sql.begin(async (tx) => {
        const [current] =
          await tx`select * from mychats.channels where channel=${channel} and generation=${state.generation} for update`
        if (!current || (current.account && current.account !== grant.account))
          throw new Problem('Disconnect the previous account before changing it.')
        const ref = await saveSecret(tx, grant.tokens, current.token_secret)
        await tx`update mychats.channels set token_secret=${ref},account=${grant.account},label=${grant.label},expires=${grant.expires},issue=null,fields=${FIELDS[channel]},buttons_rejected=null,follow_issue=null,generation=gen_random_uuid() where channel=${channel}`
        await tx`update mychats.runtime set endpoint=${base + '/functions/v1/mychats/recover?' + PINNED + '=' + DB_REGION}`
      })
    } else throw new Problem('Unknown action.', 404)
  }
  return { ok: true }
}
async function webhook(req: Request, url: URL, channel: Channel) {
  const [row] = await patiently(() => sql`select * from mychats.channels where channel=${channel}`)
  if (!row.app_secret) throw new Problem('Channel not configured.', 403)
  const c = await patiently(() => readSecret<Config>(sql, row.app_secret))
  if (req.method === 'GET' && channel !== 'tiktok') {
    const p = url.searchParams
    if (
      !p.get('hub.challenge') ||
      p.get('hub.mode') !== 'subscribe' ||
      p.get('hub.verify_token') !== c.verify
    )
      throw new Problem('Rejected.', 403)
    await sql`update mychats.channels set verified_at=now() where channel=${channel} and app_secret=${row.app_secret}`
    return new Response(p.get('hub.challenge'), { headers: { 'content-type': 'text/plain' } })
  }
  if (req.method !== 'POST') throw new Problem('Invalid method.', 405)
  const raw = await req.text()
  const signature =
    req.headers.get(channel === 'tiktok' ? 'tiktok-signature' : 'x-hub-signature-256') ?? ''
  if (!(await verify(channel, raw, signature, c.signingSecret || c.secret)))
    throw new Problem('Invalid signature.', 403)
  const data = parseJson(raw)
  const events = parseEvents(channel, data).filter((ev) => ev.account === row.account)
  // Dashboard test payloads need not match our account. Record signature proof
  // separately so they never appear as a real conversation or authorize sends.
  if (!events.length && channel === 'instagram' && data.object === 'instagram')
    await sql`update mychats.channels set signed_at=now() where channel=${channel} and app_secret=${row.app_secret}`
  if (events.length) {
    await patiently(() => ingest(events))
    await patiently(
      () =>
        sql`update mychats.channels set received_at=now(),signed_at=now() where channel=${channel} and generation=${row.generation}`,
    )
    EdgeRuntime.waitUntil(drainSoon())
  }
  return new Response('OK')
}
// Every answer we give is marked, so a handover can tell it from a gateway's error page.
Deno.serve(async (req) => {
  const res = await handle(req)
  try {
    res.headers.set(OURS, '1')
    return res
  } catch {
    const headers = new Headers(res.headers)
    headers.set(OURS, '1')
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }
})
async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url),
    route = url.pathname.split('/').filter(Boolean),
    action = route.at(-1)!
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization,content-type',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Cache-Control': 'no-store',
  }
  if (req.method === 'OPTIONS') return new Response(null, { headers })
  if (Number(req.headers.get('content-length')) > 1048576)
    return Response.json({ error: 'Too large.' }, { status: 413, headers })
  const moved = await nearDatabase(req, url, route)
  if (moved === 'unavailable')
    return Response.json(
      {
        error: 'MyChats didn’t answer in time. This may have gone through: refresh before trying again.',
      },
      { status: 503, headers },
    )
  if (moved) return moved
  try {
    // A tracked link button: count the click, then go to the owner's link. The destination
    // only ever comes from our table, so this cannot send anyone elsewhere.
    if (route.at(-2) === 'l' && (req.method === 'GET' || req.method === 'HEAD')) {
      // A person tapped a link: plain text, never the app's JSON errors.
      const page = (status: number, text: string) =>
        new Response(text, {
          status,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        })
      let to: string | null
      try {
        to = await click(
          sql,
          action,
          req.method === 'GET' && !BOT.test(req.headers.get('user-agent') ?? ''),
        )
      } catch {
        return page(503, 'This link is busy right now. Try again in a minute.')
      }
      return to
        ? new Response(null, {
            status: 302,
            headers: { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
          })
        : page(404, 'This link isn’t available.')
    }
    if (Number(req.headers.get('content-length')) > 1048576) throw new Problem('Too large.', 413)
    if (route.at(-2) === 'hooks') return await webhook(req, url, platform.parse(action))
    if (req.method !== 'POST') throw new Problem('Invalid method.', 405)
    if (action === 'recover') {
      const [valid] =
        await sql`select 1 from mychats.runtime r join vault.decrypted_secrets s on r.worker_secret=s.id where s.decrypted_secret=${req.headers.get('x-worker-secret')}`
      if (!valid) throw new Problem('Unauthorized.', 401)
      EdgeRuntime.waitUntil(Promise.allSettled([advance(), recover()]))
      return new Response('OK')
    }
    if (req.headers.get('origin') !== origin) throw new Problem('Invalid origin.', 403)
    const data = await api(req, action, await req.json())
    return Response.json(data, { headers })
  } catch (e) {
    const err =
      e instanceof Problem
        ? e
        : e instanceof z.ZodError
          ? new Problem('Check the form. ' + e.issues[0].path.join('.') + ' ' + e.issues[0].message)
          : new Problem('Could not complete request. Check the connection and try again.', 500)
    if (err.status === 500) console.error('Request failed', e instanceof Error ? e.name : 'Unknown')
    return Response.json({ error: err.message }, { status: err.status, headers })
  }
}
