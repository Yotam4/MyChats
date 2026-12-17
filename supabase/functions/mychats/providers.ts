import { parseJson, payload, type Channel, type MessageAction } from './engine.ts'
export const origin = 'https://mychats-psi.vercel.app'
// This deployment serves one workspace. Never take the allowed handle from the OAuth request.
export const instagramHandle = 'ela.maayan'
export const callback = origin + '/'
export const graph = 'v27.0'
export type Config = {
  appId: string
  configId?: string
  secret: string
  verify: string
  pageId: string
  authUrl: string
  clientKey: string
  clientSecret: string
  signingSecret: string
}
export type Tokens = {
  access: string
  refresh?: string
  unified?: { businessId: string; configId: string; account: string }
}
export type InstagramLoginIssue =
  'instagram_access' | 'instagram_state' | 'instagram_selection' | 'instagram_subscription'
export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
    public loginIssue?: InstagramLoginIssue,
  ) {
    super(message)
  }
}
export class AccessRevoked extends Problem {
  constructor() {
    super('Account access expired or was revoked. Reconnect in Channels.', 422)
  }
}
const base = (channel: Channel) =>
  channel === 'tiktok'
    ? 'https://business-api.tiktok.com/open_api/v1.3/'
    : 'https://graph.' + channel + '.com/' + graph + '/'
export function graphFor(channel: Channel, token: Tokens, account: string) {
  if (!token.unified) return base(channel)
  if (channel !== 'instagram' || token.unified.account !== account)
    throw new Problem('Instagram account changed. Reconnect in Channels.')
  return base('facebook')
}
const query = (url: string, params: Record<string, string>) => url + '?' + new URLSearchParams(params)
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
const bearer = (token: string) => ({ Authorization: 'Bearer ' + token })
const loginStages = {
  code_exchange: ['Code exchange', 'Check the Meta app credentials and exact OAuth redirect URL.'],
  portfolio_lookup: ['Portfolio lookup', 'Check the Instagram-compatible system-user configuration.'],
  account_lookup: [
    'Instagram assignment lookup',
    'Check the Instagram-compatible system-user configuration, instagram_basic and the shared asset.',
  ],
  profile_lookup: [
    'Instagram profile lookup',
    'Check instagram_basic and access to the assigned professional profile.',
  ],
  account_subscription: [
    'Webhook subscription',
    'Verify the Instagram callback and select messages and comments in Meta.',
  ],
} as const
type LoginStage = keyof typeof loginStages
// Graph uses error 100 for several failures. Only emit fixed categories, never
// provider strings (which can contain IDs, fields, credentials or user data).
function lookupReason(message: unknown) {
  if (typeof message !== 'string') return
  if (/nonexisting field|non-existent field|unknown field/i.test(message)) return 'unsupported_field'
  if (/unsupported get request/i.test(message)) return 'unsupported_request'
  if (/appsecret_proof/i.test(message)) return 'app_proof'
  if (/permission/i.test(message)) return 'permission'
  if (/invalid parameter/i.test(message)) return 'invalid_parameter'
}
// Only names from these local lists may leave this function. A mention in a
// provider error is not proof of a missing grant or a reason to request it.
const permissionNames = [
  'instagram_basic',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'instagram_business_basic',
  'business_management',
  'pages_read_engagement',
  'pages_show_list',
  'ads_management',
  'ads_read',
] as const
const accessPatterns = {
  app_role: /\b(?:app role|role on (?:the |this )?app|app admin(?:istrator)?|app developer)\b/i,
  instagram_tester: /\b(?:instagram tester|tester invite)\b/i,
  access_level: /\b(?:standard access|advanced access|app review|development mode|live mode)\b/i,
  portfolio_control: /\b(?:business admin(?:istrator)?|full control|business portfolio)\b/i,
  system_user: /\bsystem[-_ ]?user\b/i,
  asset_assignment: /\b(?:assigned assets?|asset assignment|assigned instagram accounts?)\b/i,
} as const
function lookupEvidence(value: unknown) {
  const message = typeof value === 'string' ? value : ''
  const words = new Set(message.toLowerCase().split(/[^a-z0-9_]+/))
  const permissions = permissionNames.filter((name) => words.has(name))
  const access = Object.entries(accessPatterns)
    .filter(([, pattern]) => pattern.test(message))
    .map(([name]) => name)
  return { permissions, access }
}
type PortfolioStatus = 'id_present' | 'id_missing' | 'request_failed'
function portfolioId(data: { client_business_id?: unknown }) {
  const id = String(data.client_business_id ?? '')
  return /^\d+$/.test(id) ? id : null
}
function loginFailure(
  stage: LoginStage,
  status: number,
  code?: unknown,
  subcode?: unknown,
  message?: unknown,
  portfolio?: PortfolioStatus,
): never {
  // Never log request URLs, exception details, Graph bodies, IDs or the OAuth code.
  const diagnostic = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n < 100000000 ? n : null
  const metaCode = diagnostic(code)
  const detail = diagnostic(subcode)
  const lookup = stage === 'account_lookup' || stage === 'profile_lookup'
  const category = lookup ? lookupReason(message) : undefined
  const evidence = lookup ? lookupEvidence(message) : undefined
  console.warn(
    JSON.stringify({
      event: 'instagram_login_failed',
      stage,
      status,
      code: metaCode,
      subcode: detail,
      category,
      portfolio,
      permission_mentions: evidence?.permissions,
      access_mentions: evidence?.access,
    }),
  )
  const [label, hint] = loginStages[stage]
  const reason = metaCode
    ? 'Meta ' + metaCode + (detail ? '/' + detail : '')
    : status >= 400
      ? 'HTTP ' + status
      : status
        ? 'invalid response'
        : 'network error'
  let next: string = hint
  let loginIssue: InstagramLoginIssue | undefined =
    stage === 'account_subscription' ? 'instagram_subscription' : undefined
  if (stage === 'account_lookup' && category === 'permission') {
    next =
      'Check the selected configuration’s instagram_basic permission, app role and portfolio access.'
    if (portfolio === 'id_missing')
      next = 'Meta returned no client business ID. Check the system-user configuration.'
    else if (evidence?.permissions.includes('business_management'))
      next =
        'Meta mentioned business_management. Check the Unified Login configuration before changing permissions.'
    else if (evidence?.permissions.includes('instagram_business_basic'))
      next = 'Check that the configuration uses Unified Login with instagram_basic.'
    else if (evidence?.access.includes('instagram_tester'))
      next = 'Check the Instagram Tester invitation for this professional account.'
    else if (
      metaCode === 100 &&
      portfolio === 'id_present' &&
      evidence?.permissions.includes('instagram_basic')
    )
      loginIssue = 'instagram_access'
  }
  throw new Problem(label + ' failed (' + reason + '). ' + next, status ? 422 : 502, loginIssue)
}
async function call(
  url: string,
  init: RequestInit = {},
  stage?: LoginStage,
  portfolio?: Promise<PortfolioStatus>,
) {
  let res: Response
  let data: ReturnType<typeof parseJson>
  let status = 0
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8500) })
    status = res.status
    data = parseJson(await res.text())
  } catch (error) {
    if (stage) loginFailure(stage, status)
    throw error
  }
  if (stage && (!data || typeof data !== 'object')) loginFailure(stage, status)
  if (!res.ok || data.error || (data.code != null && Number(data.code) !== 0)) {
    if (stage)
      loginFailure(
        stage,
        status,
        data.error?.code ?? data.code,
        data.error?.error_subcode,
        data.error?.message,
        await portfolio,
      )
    const code = String(data.error?.code ?? data.code ?? res.status)
      .replace(/[^\d]/g, '')
      .slice(0, 12)
    if (data.error?.code === 190) throw new AccessRevoked()
    throw new Problem(
      'Provider rejected request (' + code + '). Check permissions and account settings.',
      422,
    )
  }
  if (stage === 'account_subscription' && data.success !== true) loginFailure(stage, status)
  return data
}
export function authorize(channel: Channel, c: Config, state: string) {
  if (channel === 'tiktok') {
    let url: URL
    try {
      url = new URL(c.authUrl)
    } catch {
      throw new Problem('Enter the TikTok account holder URL from My Apps.')
    }
    if (
      url.origin !== 'https://www.tiktok.com' ||
      !['/v2/auth/authorize/', '/v2/auth/authorize'].includes(url.pathname) ||
      !url.search ||
      url.hash ||
      ['client_secret', 'secret', 'access_token', 'redirect_url'].some((k) => url.searchParams.has(k)) ||
      ['client_key', 'client_id'].some(
        (k) => url.searchParams.has(k) && url.searchParams.get(k) !== c.clientKey,
      ) ||
      url.username ||
      url.password
    )
      throw new Problem('Use the TikTok account holder authorization URL from My Apps.')
    url.searchParams.set('state', state)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', callback)
    url.searchParams.set('disable_auto_auth', '1')
    return url.toString()
  }
  const ig = channel === 'instagram'
  if (ig && c.configId) {
    // The configuration owns the scopes and assets. Never request extra scope.
    return query('https://www.facebook.com/dialog/oauth', {
      client_id: c.appId,
      config_id: c.configId,
      redirect_uri: callback,
      response_type: 'code',
      prompt: 'login',
      state,
    })
  }
  return query(
    ig
      ? 'https://www.instagram.com/oauth/authorize'
      : 'https://www.facebook.com/' + graph + '/dialog/oauth',
    {
      client_id: c.appId,
      redirect_uri: callback,
      response_type: 'code',
      state,
      scope: ig
        ? 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments'
        : 'pages_show_list,pages_manage_metadata,pages_messaging',
      ...(ig ? { enable_fb_login: '0', force_reauth: 'true' } : {}),
    },
  )
}
function tokenInfo(access: string, seconds: number, refresh?: string) {
  if (!access || typeof access !== 'string') throw new Problem('The provider did not issue a token.')
  return { tokens: { access, refresh }, expires: seconds ? new Date(Date.now() + seconds * 1000) : null }
}
async function ttToken(c: Config, params: Record<string, string>) {
  const path = params.auth_code ? 'token' : 'refresh_token'
  const { data } = await call(
    base('tiktok') + 'tt_user/oauth2/' + path + '/',
    post({ client_id: c.clientKey, client_secret: c.clientSecret, ...params }),
  )
  if (!data?.open_id || !data.refresh_token || !data.expires_in)
    throw new Problem('Incomplete TikTok access grant.')
  const scopes = String(data.scope ?? '').split(/[,\s]+/)
  if (!['message.list.read', 'message.list.send'].every((k) => scopes.includes(k)))
    throw new Problem('Grant TikTok message read and send access.')
  return {
    account: String(data.open_id),
    label: 'TikTok · ' + String(data.open_id).slice(-6),
    ...tokenInfo(data.access_token, data.expires_in, data.refresh_token),
  }
}
function instagramLabel(username: unknown) {
  if (
    typeof username !== 'string' ||
    !/^[A-Za-z0-9_.]{1,30}$/.test(username) ||
    username.toLowerCase() !== instagramHandle
  )
    throw new Problem(
      `Only @${instagramHandle} can connect here. Select that Instagram account and try again.`,
      400,
      'instagram_selection',
    )
  return '@' + instagramHandle
}
function instagramId(id: unknown) {
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id)
  if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id
  throw new Problem('Meta did not return a valid Instagram account ID.')
}
// Unified Login returns a portfolio system user, never an Instagram user or Page.
async function unifiedGrant(c: Config, configId: string, code: string, previous?: string) {
  const api = base('facebook')
  const grant = await call(
    query(api + 'oauth/access_token', {
      client_id: c.appId,
      client_secret: c.secret,
      redirect_uri: callback,
      code,
    }),
    {},
    'code_exchange',
  )
  if (typeof grant.access_token !== 'string' || !grant.access_token)
    throw new Problem('Meta did not return a system-user token. Check the configuration ID.')
  const headers = bearer(grant.access_token)
  // Use the bare assignment edge in Meta's migration guide (step 7). Read
  // profile fields on the IG User node, only after establishing one assignment.
  const portfolio = call(api + 'me?fields=client_business_id', { headers }, 'portfolio_lookup')
  // Reuse the existing parallel lookup. Only a fixed status can reach diagnostics.
  const portfolioStatus = portfolio.then<PortfolioStatus, PortfolioStatus>(
    (data) => (portfolioId(data) ? 'id_present' : 'id_missing'),
    () => 'request_failed',
  )
  const [business, assigned] = await Promise.all([
    portfolio,
    call(api + 'me/assigned_instagram_accounts', { headers }, 'account_lookup', portfolioStatus),
  ])
  const businessId = portfolioId(business)
  if (!businessId)
    throw new Problem('Choose an Instagram Login Compatible system-user configuration in Meta.')
  if (!Array.isArray(assigned.data) || !assigned.data.length)
    throw new Problem(
      'No professional account was shared. Choose your portfolio and Instagram account in Meta.',
      400,
      'instagram_selection',
    )
  if (
    assigned.data.length !== 1 ||
    assigned.paging?.next ||
    assigned.paging?.previous ||
    (assigned.summary?.total_count != null && Number(assigned.summary.total_count) !== 1)
  )
    throw new Problem(
      'Share only one Instagram account with MyChats. Review access in Meta and reconnect.',
      400,
      'instagram_selection',
    )
  const assignment = assigned.data[0]
  const account = instagramId(assignment?.id)
  if (assignment.username != null) instagramLabel(assignment.username)
  if (previous && previous !== account)
    throw new Problem('Disconnect the previous account before changing it.')
  const profile = await call(api + account + '?fields=id,username', { headers }, 'profile_lookup')
  if (instagramId(profile.id) !== account)
    throw new Problem(
      'The Instagram profile ID did not match the assigned account. Check access in Meta.',
    )
  if (!profile.username) throw new Problem('Check Instagram profile access in Meta.')
  const label = instagramLabel(profile.username)
  // A minimal grant has no business_management permission. Cap our local
  // authorization at 60 days, even if the provider omits expiry.
  const maxAge = 60 * 86400
  const seconds = Number(grant.expires_in ?? 0)
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new Problem('Invalid grant expiry. Reconnect in Meta.')
  const expires = new Date(Date.now() + Math.min(seconds || maxAge, maxAge) * 1000)
  const tokens: Tokens = { access: grant.access_token, unified: { businessId, configId, account } }
  await subscribe(api, account, tokens.access, 'messages,comments', 'account_subscription')
  return { tokens, expires, account, label }
}
async function subscribe(
  api: string,
  account: string,
  access: string,
  fields: string,
  stage?: 'account_subscription',
) {
  const subscribed = await call(
    api + account + '/subscribed_apps',
    {
      method: 'POST',
      headers: bearer(access),
      body: new URLSearchParams({ subscribed_fields: fields }),
    },
    stage,
  )
  if (!subscribed.success) throw new Problem('Webhook subscription did not succeed.')
}
export async function exchange(
  channel: Channel,
  c: Config,
  code: string,
  hook: string,
  previous?: string,
) {
  if (channel === 'instagram' && c.configId) return unifiedGrant(c, c.configId, code, previous)
  const api = base(channel)
  if (channel === 'tiktok') {
    const grant = await ttToken(c, {
      grant_type: 'authorization_code',
      auth_code: code,
      redirect_uri: callback,
    })
    await call(
      api + 'business/webhook/update/',
      post({ app_id: c.appId, secret: c.secret, event_type: 'DIRECT_MESSAGE', callback_url: hook }),
    )
    return grant
  }
  const params = { client_id: c.appId, client_secret: c.secret, redirect_uri: callback, code }
  let account: string,
    label: string,
    access: string,
    ttl = 0
  if (channel === 'instagram') {
    const form = new FormData()
    for (const [name, value] of Object.entries({ ...params, grant_type: 'authorization_code' }))
      form.set(name, value)
    const result = await call('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      body: form,
    })
    const grant = result.data?.[0] ?? result
    if (!grant.access_token) throw new Problem('Instagram login was incomplete.')
    const token = await call(
      query('https://graph.instagram.com/access_token', {
        grant_type: 'ig_exchange_token',
        client_secret: c.secret,
        access_token: grant.access_token,
      }),
    )
    access = token.access_token
    ttl = token.expires_in
    const me = await call(api + 'me?fields=user_id,username', { headers: bearer(access) })
    account = String(me.user_id ?? grant.user_id ?? '')
    if (!me.username || !ttl)
      throw new Problem('Instagram did not return a professional profile and expiry.')
    label = instagramLabel(me.username)
  } else {
    const short = await call(query(api + 'oauth/access_token', params))
    const token = await call(
      query(api + 'oauth/access_token', {
        client_id: c.appId,
        client_secret: c.secret,
        grant_type: 'fb_exchange_token',
        fb_exchange_token: short.access_token,
      }),
    )
    const page = await call(api + c.pageId + '?fields=id,name,access_token', {
      headers: bearer(token.access_token),
    })
    if (!page.access_token || String(page.id) !== c.pageId)
      throw new Problem('Choose a Page you manage and grant messaging access.')
    account = c.pageId
    label = page.name
    access = page.access_token
  }
  if (!/^\d+$/.test(account) || !access) throw new Problem('Missing account or permissions.')
  if (previous && previous !== account)
    throw new Problem('Disconnect the previous account before changing it.')
  await subscribe(api, account, access, channel === 'instagram' ? 'messages,comments' : 'messages')
  return { account, label, ...tokenInfo(access, ttl) }
}
export async function renew(channel: Channel, c: Config, token: Tokens) {
  if (channel === 'tiktok' && token.refresh)
    return ttToken(c, { grant_type: 'refresh_token', refresh_token: token.refresh })
  if (channel !== 'instagram' || token.unified || c.configId)
    throw new Problem('Reconnect this channel.')
  const result = await call(
    query('https://graph.instagram.com/refresh_access_token', {
      grant_type: 'ig_refresh_token',
      access_token: token.access,
    }),
  )
  return tokenInfo(result.access_token, result.expires_in)
}
export function imageUrl(value?: string) {
  if (!value) return
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (url.hostname.endsWith('.cdninstagram.com') || url.hostname.endsWith('.fbcdn.net'))
    )
      return url.href
  } catch {
    /* Some media have no usable thumbnail. The caption and ID remain selectable. */
  }
}
// The node is the sender's Instagram-scoped ID from a signed inbound DM.
// Use only our assigned Unified Login grant, never a Page or a username lookup.
export async function instagramFollows(
  account: string,
  token: Tokens,
  sender: string,
): Promise<boolean | null> {
  if (
    !token.unified ||
    token.unified.account !== account ||
    !token.access ||
    sender === account ||
    !/^[1-9]\d{0,39}$/.test(sender)
  )
    return null
  const profile = await call(
    query(graphFor('instagram', token, account) + sender, { fields: 'is_user_follow_business' }),
    { method: 'GET', headers: bearer(token.access) },
  )
  if (profile.id !== undefined && String(profile.id) !== sender) return null
  const follows = profile.is_user_follow_business
  return typeof follows === 'boolean' ? follows : null
}
type MediaItem = {
  id: string
  caption?: string
  timestamp?: string
  permalink?: string
  media_type?: string
  media_url?: string
  thumbnail_url?: string
  owner?: { id?: string }
  comments_count?: number
}
export async function media(account: string, token: Tokens, history = false) {
  const { data } = await call(
    graphFor('instagram', token, account) +
      account +
      '/media?fields=id,caption,permalink,timestamp,media_product_type,media_type,media_url,thumbnail_url' +
      (history ? ',owner,comments_count' : '') +
      '&limit=50',
    { headers: bearer(token.access) },
  )
  return data.map((item: MediaItem) => {
    const owned = !!item.owner?.id && String(item.owner.id) === account
    const caption = item.caption ?? ''
    return {
      id: String(item.id),
      ...(history && {
        owned,
        headline:
          typeof item.comments_count === 'number' &&
          Number.isSafeInteger(item.comments_count) &&
          item.comments_count >= 0
            ? item.comments_count
            : null,
      }),
      caption: history && owned ? caption : caption.slice(0, 80),
      date: item.timestamp,
      url: item.permalink,
      thumbnail: imageUrl(item.media_type === 'VIDEO' ? item.thumbnail_url : item.media_url),
    }
  })
}
export async function send(
  channel: Channel,
  token: Tokens,
  account: string,
  recipient: string,
  comment: string | null,
  body: string,
  action?: MessageAction,
) {
  if (action && 'type' in action && token.unified?.account !== account)
    throw new Problem('Website buttons require the verified Unified Login account.')
  const tt = channel === 'tiktok'
  const result = await call(
    graphFor(channel, token, account) + (tt ? 'business/message/send/' : account + '/messages'),
    post(
      payload(channel, account, recipient, comment, body, action),
      tt ? { 'Access-Token': token.access } : bearer(token.access),
    ),
  )
  const id = tt ? result.data?.message?.message_id : result.message_id
  if (!id) throw Error('No receipt')
  return String(id)
}

// Fetch history separately from webhook delivery. Never treat a scan as a fresh interaction.
export async function comments(account: string, token: Tokens, post: string) {
  const owned = await media(account, token, true)
  if (!owned.some((item: { id: string; owned: boolean }) => item.id === post && item.owned))
    throw new Problem('Choose a recent post from this account.')
  const page = await call(
    query(graphFor('instagram', token, account) + post + '/comments', {
      fields: 'id,from,text,timestamp',
      limit: '100',
    }),
    { headers: bearer(token.access) },
  )
  if (!Array.isArray(page.data)) throw new Problem('Instagram did not return a comment page.')
  return { items: page.data.slice(0, 100), more: !!page.paging?.next }
}
