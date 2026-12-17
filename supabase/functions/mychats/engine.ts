export const channels = ['instagram', 'facebook', 'tiktok'] as const
export type Channel = (typeof channels)[number]
export type GateLanguage = 'he' | 'en'
export type QuickReply = { content_type: 'text'; title: string; payload: string }
export type WebsiteButton = { type: 'web_url'; url: string; title: string }
export type MessageAction = QuickReply | WebsiteButton
export type Rule = {
  follow_gate?: 'off' | GateLanguage
  follow_prompt?: string | null
  after_follow_reply?: string | null
  still_not_following_prompt?: string | null
  unlock_url?: string | null
  unlock_title?: string | null
  id?: string
  revision?: string
  channel: Channel
  trigger: 'comment' | 'dm'
  media: string
  name: string
  priority: number
  mode: 'exact' | 'phrase'
  keywords: string[]
  exclusions: string[]
  reply: string
  enabled?: boolean
}
export type Inbound = {
  channel: Channel
  account: string
  person: string
  destination: string
  label: string
  kind: 'dm' | 'comment'
  external: string
  media: string
  body: string
  time: number
  // null means a malformed button, which must never count as typed consent.
  quickReply?: string | null
}
export const day = 86400000
export function normalize(text: string) {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}
export function command(text: string) {
  const value = normalize(text)
  if (['stop', 'unsubscribe', 'הסר', 'הסרה', 'עצור'].includes(value)) return 'stop'
  if (['start', 'הרשמה'].includes(value)) return 'start'
  if (['human', 'agent', 'נציג', 'נציג אנושי'].includes(value)) return 'human'
}
export function matches(rule: Rule, body: string) {
  const text = normalize(body)
  const includes = (word: string) => (' ' + text + ' ').includes(' ' + normalize(word) + ' ')
  return (
    Boolean(text) &&
    !rule.exclusions.some(includes) &&
    rule.keywords.some((k) => (rule.mode === 'exact' ? normalize(k) === text : includes(k)))
  )
}
export function choose(rules: Rule[], event: Inbound) {
  return rules
    .filter(
      (r) =>
        r.enabled &&
        r.channel === event.channel &&
        r.trigger === event.kind &&
        (!r.media || r.media === event.media) &&
        matches(r, event.body),
    )
    .sort(
      (a, b) =>
        Number(!!b.media) - Number(!!a.media) ||
        b.priority - a.priority ||
        String(a.id).localeCompare(String(b.id)),
    )[0]
}
export function windowOpen(channel: Channel, lastDM: number, now = Date.now()) {
  return (
    lastDM > 0 && lastDM <= now + 60000 && now - lastDM < (channel === 'tiktok' ? 2 : 1) * day - 30000
  )
}
export function parseJson(raw: string) {
  // Some Graph responses include numeric IDs beyond JS safe integer precision.
  return JSON.parse(raw, ((_: string, value: unknown, source?: { source: string }) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && source?.source
      ? source.source
      : value) as Parameters<typeof JSON.parse>[1])
}
type Payload = Record<string, any>
const many = (value: any) => (Array.isArray(value) ? value : value ? [value] : [])
const id = (v: unknown) => (typeof v === 'string' ? v : Number.isSafeInteger(v) ? String(v) : '')
const ms = (v: unknown) => Number(v) * (Number(v) < 1e11 ? 1000 : 1)
export function parseEvents(channel: Channel, data: Payload): Inbound[] {
  const out: Inbound[] = []
  function add(
    account: string,
    person: string,
    destination: string,
    label: string,
    external: string,
    body: unknown,
    time: number,
    media = '',
    quickReply?: string | null,
  ) {
    if (
      !account ||
      !person ||
      !external ||
      !destination ||
      account === person ||
      !Number.isFinite(time) ||
      time <= 0
    )
      return
    out.push({
      channel,
      account,
      person,
      label: label || person,
      destination,
      external,
      body: typeof body === 'string' ? body.slice(0, 10000) : '',
      time,
      media,
      kind: media ? 'comment' : 'dm',
      ...(quickReply === undefined ? {} : { quickReply }),
    })
  }
  for (const p of many(data)) {
    if (channel === 'tiktok') {
      if (p.event !== 'im_receive_msg') continue
      const m = typeof p.content === 'string' ? parseJson(p.content) : p.content
      if (!m || m.to_user?.id !== p.user_openid || m.from_user?.role !== 'personal_account') continue
      add(
        id(p.user_openid),
        id(m.from_user.id),
        id(m.conversation_id),
        m.from,
        id(m.message_id),
        m.type === 'text' ? m.text?.body : '',
        ms(m.timestamp),
      )
      continue
    }
    if (p.object !== (channel === 'instagram' ? 'instagram' : 'page')) continue
    for (const e of many(p.entry)) {
      const account = id(e.id)
      for (const msg of many(e.messaging)) {
        const m = msg.message
        if (
          !m ||
          (channel === 'instagram' && msg.postback != null) ||
          m.is_echo ||
          m.is_deleted ||
          m.is_self ||
          m.admin_text ||
          id(msg.recipient?.id) !== account
        )
          continue
        const person = id(msg.sender?.id)
        const quickReply =
          channel === 'instagram' && Object.hasOwn(m, 'quick_reply')
            ? typeof m.quick_reply?.payload === 'string' && m.quick_reply.payload.length <= 256
              ? m.quick_reply.payload
              : null
            : undefined
        add(account, person, person, '', id(m.mid), m.text, ms(msg.timestamp), '', quickReply)
      }
      if (channel !== 'instagram') continue
      for (const change of many(e.changes ?? (e.field ? e : []))) {
        if (change.field !== 'comments') continue
        for (const c of many(change.value)) {
          const media = id(c.media?.id),
            person = id(c.from?.id)
          if (!media || c.parent_id || ['STORY', 'AD', 'LIVE'].includes(c.media?.media_product_type))
            continue
          add(
            account,
            person,
            person,
            c.from?.username,
            id(c.id),
            c.text,
            ms(c.timestamp ?? e.time),
            media,
          )
        }
      }
    }
  }
  return out
}
export async function verify(
  channel: Channel,
  raw: string,
  signature: string,
  secret: string,
  now = Date.now(),
) {
  let data = raw,
    hex = ''
  if (channel === 'tiktok') {
    const fields = Object.fromEntries(signature.split(',').map((p) => p.trim().split('=')))
    if (!/^\d+$/.test(fields.t) || Math.abs(now - Number(fields.t) * 1000) > 300000) return false
    data = fields.t + '.' + raw
    hex = fields.s
  } else if (signature.startsWith('sha256=')) hex = signature.slice(7)
  if (!secret || !/^[a-f0-9]{64}$/i.test(hex)) return false
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  return crypto.subtle.verify(
    'HMAC',
    key,
    Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16)),
    encoder.encode(data),
  )
}
export function payload(
  channel: Channel,
  account: string,
  recipient: string,
  comment: string | null,
  body: string,
  action?: MessageAction,
) {
  if (action && 'type' in action) {
    if (channel !== 'instagram' || comment !== null || action.type !== 'web_url')
      throw Error('Website buttons require an Instagram DM')
    return {
      recipient: { id: recipient },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: body,
            buttons: [{ type: 'web_url', title: action.title, url: action.url }],
          },
        },
      },
    }
  }
  if (channel === 'tiktok') {
    if (comment) throw Error('Unsupported recipient')
    return {
      business_id: account,
      recipient_type: 'CONVERSATION',
      recipient,
      message_type: 'TEXT',
      text: { body },
    }
  }
  return {
    recipient: comment ? { comment_id: comment } : { id: recipient },
    message: {
      text: body,
      ...(channel === 'instagram' && action ? { quick_replies: [action] } : {}),
    },
    ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
  }
}
