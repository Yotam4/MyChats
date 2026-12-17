import { z } from 'zod'
import { browse, caseDetail } from './pages.ts'
import { catalogue, conflicts, ownedPost, MediaError } from './catalogue.ts'
import { finalIssue } from './unlock.ts'
import { preview } from './preview.ts'
import { channels, normalize, verify, parseJson, parseEvents, type Channel } from './engine.ts'
import {
  origin,
  instagramHandle,
  authorize,
  exchange,
  media,
  comments,
  Problem,
  type Config,
  type Tokens,
} from './providers.ts'
import {
  sql,
  markRevoked,
  readSecret,
  saveSecret,
  ingest,
  instagramFollowStatus,
  discover,
  manual,
  drain,
  recover,
} from './store.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }
const base = Deno.env.get('SUPABASE_URL')!
const hook = (channel: Channel) => base + '/functions/v1/mychats/hooks/' + channel
const uuid = z.string().uuid()
const platform = z.enum(channels)
const text = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((s) => new TextEncoder().encode(s).length <= 1000, 'Max 1,000 bytes')
const words = z
  .array(
    z
      .string()
      .trim()
      .max(80)
      .refine((s) => !!normalize(s), 'Enter a word or phrase'),
  )
  .max(50)
const ruleSchema = z.object({
  id: uuid.optional(),
  revision: uuid.optional(),
  name: z.string().trim().min(1).max(80),
  channel: platform,
  trigger: z.enum(['dm', 'comment']),
  media: z.string().regex(/^\d{0,40}$/),
  keywords: words.min(1),
  exclusions: words,
  mode: z.enum(['phrase', 'exact']),
  reply: text,
  follow_gate: z.enum(['off', 'he', 'en']).default('off'),
  follow_prompt: z.string().trim().min(1).nullable().default(null),
  after_follow_reply: text.nullable().default(null),
  still_not_following_prompt: z.string().trim().min(1).nullable().default(null),
  unlock_url: z.string().trim().nullable().default(null),
  unlock_title: z.string().trim().nullable().default(null),
  priority: z.number().int().min(0).max(100),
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
async function auth(path: string, request: RequestInit) {
  const res = await fetch(base + '/auth/v1/' + path, {
    ...request,
    headers: {
      apikey: Deno.env.get('SUPABASE_ANON_KEY')!,
      'content-type': 'application/json',
      ...request.headers,
    },
  })
  const data = await res.json()
  if (!res.ok && data.error_code === 'email_not_confirmed' && path.startsWith('token?'))
    return { confirm: true }
  if (!res.ok)
    throw new Problem(
      res.status === 429
        ? 'Too many requests. Try again later.'
        : 'Check your login, email confirmation and workspace access.',
      401,
    )
  return data
}
async function allowed(email: string) {
  const rows = await sql`select 1 from mychats.operators where email=${email.toLowerCase()}`
  if (!rows.length) throw new Problem('Check your login, email confirmation and workspace access.', 403)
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

async function dashboard(email: string, view: unknown) {
  const connections =
    await sql`select channel,app_secret is not null as configured,token_secret is not null as connected,
          label,account,md5(generation::text) as scope,expires,verified_at,received_at,issue,instagram_login,signed_at from mychats.channels order by channel`
  const link = connections.find((c) => c.channel === 'instagram')
  const followUnlock = Boolean(
    link?.connected &&
    link.verified_at &&
    !link.issue &&
    link.expires &&
    +link.expires > Date.now() &&
    link.instagram_login === 'unified' &&
    link.label === '@' + instagramHandle &&
    link.account &&
    link.account === Deno.env.get('MYCHATS_FOLLOW_UNLOCK_ACCOUNT'),
  )
  return {
    email,
    connections,
    followUnlock,
    followOpeningButton: followUnlock && Deno.env.get('MYCHATS_FOLLOW_OPENING_BUTTON') === 'true',
    followWebsiteButton: followUnlock && Deno.env.get('MYCHATS_FOLLOW_WEBSITE_BUTTON') === 'true',
    view,
    ...(await browse({ view })),
  }
}
// Keep the original bounded response for older clients during rollout.
async function workspace(email: string, summary: boolean) {
  // Only fetch message bodies on screens that display conversations.
  const [info] = await sql`
    select
      (select json_agg(c order by c.channel) from (
        select channel,app_secret is not null as configured,token_secret is not null as connected,
          label,account,md5(generation::text) as scope,expires,verified_at,received_at,issue,instagram_login,signed_at from mychats.channels
      ) c) as connections,
      (select json_agg(r order by r.priority desc,r.updated desc,r.id) from (
        select r.*, (select count(*)::int from mychats.events e
          where e.rule_id=r.id and e.status='accepted') as accepted from mychats.rules r order by r.priority desc,r.updated desc,r.id limit 100
      ) r) as rules`
  const followUnlock =
    info.connections?.some(
      (c: { channel: string; account: string; label: string; instagram_login: string }) =>
        c.channel === 'instagram' &&
        c.instagram_login === 'unified' &&
        c.label === '@' + instagramHandle &&
        !!c.account &&
        c.account === Deno.env.get('MYCHATS_FOLLOW_UNLOCK_ACCOUNT'),
    ) ?? false
  const followWebsiteButton = followUnlock && Deno.env.get('MYCHATS_FOLLOW_WEBSITE_BUTTON') === 'true'
  const base = {
    email,
    connections: info.connections ?? [],
    rules: info.rules ?? [],
    followUnlock,
    followWebsiteButton,
  }
  if (summary) return { ...base, threads: [], events: [] }
  // Keep contacts for every event in the review queue, including imported history
  // with an older thread timestamp. Never join across disconnected accounts.
  const [activity] = await sql`
    with recent as materialized (
      select e.id,e.thread,e.kind,e.body,e.reply,e.status,e.reason,e.occurred,e.rule_id,
        e.created,e.media,e.outcome,e.review_note,e.unlock_button
      from mychats.events e join mychats.threads t on t.id=e.thread
      join mychats.channels c using(channel,account)
      order by e.created desc,e.id desc limit 500
    ), contacts as (
      (select t.id from mychats.threads t join mychats.channels c using(channel,account)
        order by t.updated desc, t.id desc limit 200)
      union select thread from recent
    )
    select
      (select json_agg(e order by created desc,id desc) from recent e) as events,
      (select json_agg(detail order by detail.updated desc,detail.id desc) from (
        select t.id,t.channel,t.label,t.paused,t.stopped,t.last_dm,t.updated
        from contacts join mychats.threads t using(id)
      ) detail) as threads`
  return { ...base, threads: activity.threads ?? [], events: activity.events ?? [] }
}
function checkInstagramWebhook(login: string | null, verifiedAt: unknown) {
  if (login === 'unified' && !verifiedAt)
    throw new Problem(
      'Verify the Instagram webhook in Meta and select comments and messages. Refresh Channels before continuing.',
      409,
    )
}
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
      .object({ email: z.string().trim().email(), password: z.string().min(8).max(150) })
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
    return { access: data.access_token }
  }
  const user = await operator(req.headers.get('authorization'))
  if (action === 'rule') {
    const [rule] =
      await sql`select r.* from mychats.rules r join mychats.channels c on c.channel=r.channel where r.id=${uuid.parse(b.id)} and (r.account is null or r.account=c.account)`
    if (!rule) throw new Problem('Automation unavailable for this connection.', 404)
    return rule
  }
  if (action === 'catalogue') return catalogue(b)
  if (action === 'conflicts')
    return conflicts(
      ruleSchema
        .pick({
          channel: true,
          trigger: true,
          media: true,
          id: true,
          mode: true,
          keywords: true,
          exclusions: true,
        })
        .parse(b),
    )
  if (action === 'preview') return preview(b)
  if (action === 'browse') return browse(b)
  if (action === 'case') return caseDetail(b.id)
  if (action === 'workspace' && b.view) return dashboard(user.email, b.view)
  if (action === 'workspace') return workspace(user.email, b.summary === true)
  if (action === 'instagram-follow') {
    const { id } = z.object({ id: uuid }).strict().parse(b)
    return { follows: await instagramFollowStatus(id) }
  }
  if (action === 'logout') {
    const result = await localLogout(req.headers.get('authorization')!)
    return { ok: result.ok }
  }
  if (action === 'save') {
    const r = ruleSchema.parse(b.rule)
    if (r.follow_gate !== 'off' && (r.trigger !== 'comment' || r.channel !== 'instagram'))
      throw new Problem('Follow checks require an Instagram comment trigger.')
    if (
      r.follow_gate === 'off' &&
      (r.follow_prompt !== null ||
        r.after_follow_reply !== null ||
        r.still_not_following_prompt !== null ||
        r.unlock_url !== null ||
        r.unlock_title !== null)
    )
      throw new Problem('Follow messages and final links require a follow check.')
    const issue = finalIssue(r)
    if (issue) throw new Problem(issue)
    if ((r.trigger === 'comment' && r.channel !== 'instagram') || (r.trigger === 'dm' && r.media))
      throw new Problem('Invalid trigger for this channel.')
    await sql.begin(async (tx) => {
      const [channel] =
        await tx`select account from mychats.channels where channel=${r.channel} for share`
      const record = {
        name: r.name,
        trigger: r.trigger,
        channel: r.channel,
        account: channel.account,
        keywords: r.keywords,
        exclusions: r.exclusions,
        media: r.media,
        mode: r.mode,
        priority: r.priority,
        reply: r.reply,
        follow_gate: r.follow_gate,
        follow_prompt: r.follow_prompt,
        after_follow_reply: r.after_follow_reply,
        still_not_following_prompt: r.still_not_following_prompt,
        unlock_url: r.unlock_url,
        unlock_title: r.unlock_title,
        enabled: false,
      }
      if (!r.id) await tx`insert into mychats.rules ${tx(record)}`
      else {
        const result =
          await tx`update mychats.rules set ${tx(record)},updated=now(),revision=gen_random_uuid() where id=${r.id} and revision=${uuid.parse(r.revision)} and (account is null or account=(select account from mychats.channels where channel=mychats.rules.channel)) returning id`
        if (!result.length) throw new Problem('Rule changed. Refresh and try again.')
      }
    })
  } else if (action === 'toggle') {
    const active = z.boolean().parse(b.enabled)
    let generation: string | null = null
    if (active) {
      const [draft] =
        await sql`select media from mychats.rules where id=${uuid.parse(b.id)} and revision=${uuid.parse(b.revision)} and channel='instagram' and trigger='comment' and media<>''`
      if (draft) {
        try {
          generation = (await ownedPost(draft.media)).generation
        } catch (e) {
          throw new Problem(
            e instanceof MediaError && e.issue === 'limited'
              ? 'Instagram limited requests. Wait before enabling.'
              : 'Unable to verify ownership. Check Instagram access and whether the post is still available.',
            422,
          )
        }
      }
    }
    const result =
      await sql`update mychats.rules r set enabled=${active},account=c.account,updated=now(),revision=gen_random_uuid()
   from mychats.channels c where c.channel=r.channel and r.id=${uuid.parse(b.id)} and r.revision=${uuid.parse(b.revision)}
   and (${generation}::uuid is null or c.generation=${generation})
   and (not ${active}::boolean or r.unlock_title is null or ${Deno.env.get('MYCHATS_FOLLOW_WEBSITE_BUTTON') === 'true'}::boolean)
   and (not ${active}::boolean or r.follow_gate='off' or
     (c.account=${Deno.env.get('MYCHATS_FOLLOW_UNLOCK_ACCOUNT') ?? ''} and c.label=${'@' + instagramHandle}
      and c.instagram_login='unified' and c.verified_at is not null and c.expires>now()))
   and (not ${active}::boolean or (c.token_secret is not null and (c.channel='tiktok' or c.verified_at is not null or c.received_at is not null) and c.issue is null and (c.expires is null or c.expires>now()) and (r.account is null or r.account=c.account))) returning r.id`
    if (!result.length)
      throw new Problem('Check the connection and save this rule for the current account first.')
  } else if (action === 'delete') {
    const rows =
      await sql`delete from mychats.rules r using mychats.channels c where c.channel=r.channel and (r.account is null or r.account=c.account) and r.id=${uuid.parse(b.id)} and r.revision=${uuid.parse(b.revision)} and not r.enabled returning r.id`
    if (!rows.length) throw new Problem('Automation has changed or is unavailable.', 409)
  } else if (action === 'pause') {
    const rows =
      await sql`update mychats.threads t set paused=${z.boolean().parse(b.paused)} from mychats.channels c where c.channel=t.channel and c.account=t.account and t.id=${uuid.parse(b.id)} returning t.id`
    if (!rows.length) throw new Problem('Conversation unavailable.', 404)
  } else if (action === 'manual') {
    await manual(uuid.parse(b.id), text.parse(b.reply), uuid.parse(b.request))
    EdgeRuntime.waitUntil(drain())
  } else if (action === 'erase') {
    const rows =
      await sql`delete from mychats.threads t using mychats.channels c where c.channel=t.channel and c.account=t.account and t.id=${uuid.parse(b.id)} returning t.id`
    if (!rows.length) throw new Problem('Conversation unavailable.', 404)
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
  } else if (action === 'discover' || action === 'media') {
    const [link] =
      await sql`select account,token_secret from mychats.channels where channel='instagram' and token_secret is not null and issue is null and (expires is null or expires>now())`
    if (!link) throw new Problem('Connect Instagram to read posts and comments.')
    const tokens = await readSecret<Tokens>(sql, link.token_secret)
    try {
      if (action === 'media') return { items: await media(link.account, tokens, b.readOnly === true) }
      const post = z.string().regex(/^\d+$/).parse(b.media)
      const page = await comments(link.account, tokens, post)
      return { ...(await discover(link.account, post, page.items)), more: page.more }
    } catch (error) {
      if (action !== 'media' || b.readOnly !== true) await markRevoked(link.token_secret, error)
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
        await tx`update mychats.rules set enabled=false,revision=gen_random_uuid() where channel=${channel}`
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
      if (!state)
        throw new Problem(
          'Expired connection. Start again.',
          400,
          channel === 'instagram' ? 'instagram_state' : undefined,
        )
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
        await tx`update mychats.channels set token_secret=${ref},account=${grant.account},label=${grant.label},expires=${grant.expires},issue=null,generation=gen_random_uuid() where channel=${channel}`
        await tx`update mychats.runtime set endpoint=${base + '/functions/v1/mychats/recover'}`
      })
    } else throw new Problem('Unknown action.', 404)
  }
  return { ok: true }
}
async function webhook(req: Request, url: URL, channel: Channel) {
  const [row] = await sql`select * from mychats.channels where channel=${channel}`
  if (!row.app_secret) throw new Problem('Channel not configured.', 403)
  const c = await readSecret<Config>(sql, row.app_secret)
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
    await ingest(events)
    await sql`update mychats.channels set received_at=now(),signed_at=now() where channel=${channel} and generation=${row.generation}`
    EdgeRuntime.waitUntil(drain())
  }
  return new Response('OK')
}
Deno.serve(async (req) => {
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
  try {
    if (Number(req.headers.get('content-length')) > 1048576) throw new Problem('Too large.', 413)
    if (route.at(-2) === 'hooks') return await webhook(req, url, platform.parse(action))
    if (req.method !== 'POST') throw new Problem('Invalid method.', 405)
    if (action === 'recover') {
      const [valid] =
        await sql`select 1 from mychats.runtime r join vault.decrypted_secrets s on r.worker_secret=s.id where s.decrypted_secret=${req.headers.get('x-worker-secret')}`
      if (!valid) throw new Problem('Unauthorized.', 401)
      EdgeRuntime.waitUntil(recover())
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
    return Response.json(
      { error: err.message, loginIssue: err.loginIssue },
      { status: err.status, headers },
    )
  }
})
