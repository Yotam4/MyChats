export const channels = ['instagram', 'facebook', 'tiktok'] as const
export type Channel = (typeof channels)[number]
export type Rule = {
  id?: string
  revision?: string
  channel: Channel
  trigger: 'comment' | 'dm'
  media: string
  name: string
  priority: number
  mode: 'exact' | 'phrase' | 'any'
  endings?: boolean
  keywords: string[]
  exclusions: string[]
  reply: string
  enabled?: boolean
  steps?: Steps | null
  // Replies under the comment, next to the DM: one picked at random. Empty: none.
  public_replies?: string[]
  // Public replies for comments on the post without the keywords. Empty: none.
  other_replies?: string[]
}
// An automation's messages. The final text is `Rule.reply`.
// One later message for people who did not act: sent once, `after` minutes later.
export type FollowUp = { text: string; after: number }
// The delays the editor offers; all inside Meta's 24 hours after the person's last tap.
export const FOLLOW_UP_DELAYS = [30, 60, 180, 720, 1380] as const
// Another button on the opening message, with its own reply and links. Its id (1-9) is in
// the button's payload, and a new choice takes a new id, so an old button never gets a
// removed choice's place.
export type Choice = {
  id: number
  button: string
  reply: string
  links: { label: string; url: string }[]
}
export type Steps = {
  // more: up to 2 more buttons. Choice 0 is `button`, `Rule.reply` and `final.links`.
  // last: the highest choice id ever used, so a new choice never takes an old one's id.
  open: { text: string; button: string; more?: Choice[]; last?: number } | null
  // remind: to someone who got the follow message and has not followed.
  gate: { text: string; button: string; again: string; remind?: FollowUp | null } | null
  // nudge: to someone who got the link and has not clicked it.
  final: { links: { label: string; url: string }[]; nudge?: FollowUp | null }
}
export type Button = { title: string; payload: string } | { title: string; url: string }
export type Message = { text: string; buttons?: Button[] }
export type TapStep = 'open' | 'followed'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// A postback button says which automation and which button: mc:<step>:<rule id>, and
// :<n> for an opening button past the first (choice 0 keeps the payload it always had).
export const tapPayload = (step: TapStep, rule: string, choice = 0) =>
  'mc:' + step + ':' + rule + (choice ? ':' + choice : '')
export function parseTap(value: string | undefined) {
  const parts = (value ?? '').split(':')
  const [tag, step, rule, n] = parts
  if (tag !== 'mc' || (step !== 'open' && step !== 'followed') || !UUID.test(rule ?? '')) return null
  if (parts.length > 4 || (n !== undefined && (step !== 'open' || !/^[1-9]$/.test(n)))) return null
  return { step: step as TapStep, rule: rule.toLowerCase(), choice: n ? Number(n) : 0 }
}
// An automation's choices: what each opening button sends. One for an automation without more.
export function choicesOf(rule: Rule): Choice[] {
  const first = {
    id: 0,
    button: rule.steps?.open?.button ?? '',
    reply: rule.reply,
    links: rule.steps?.final.links ?? [],
  }
  return [first, ...(rule.steps?.open?.more ?? [])]
}
const choiceOf = (rule: Rule, id: number) => choicesOf(rule).find((c) => c.id === id)
export function openingOf(rule: Rule): Message | null {
  const open = rule.steps?.open
  if (!open || !rule.id) return null
  return {
    text: open.text,
    buttons: choicesOf(rule).map((c) => ({
      title: c.button,
      payload: tapPayload('open', rule.id!, c.id),
    })),
  }
}
const linkButtons = (links: { label: string; url: string }[]) =>
  links.map((l) => ({ title: l.label, url: l.url }))
// The reply one choice sends (choice 0 for a button no longer in the automation).
export function finalOf(rule: Rule, choice = 0): Message {
  const c = choiceOf(rule, choice) ?? choicesOf(rule)[0]
  return c.links.length ? { text: c.reply, buttons: linkButtons(c.links) } : { text: c.reply }
}
export const hasChoice = (rule: Rule, choice: number) =>
  choice === 0 || (!!rule.steps?.open && !!choiceOf(rule, choice))
// The reminder: its own text with the "I followed" button.
export function remindOf(rule: Rule): Message | null {
  const gate = rule.steps?.gate
  if (!gate?.remind || !rule.id) return null
  return {
    text: gate.remind.text,
    buttons: [{ title: gate.button, payload: tapPayload('followed', rule.id) }],
  }
}
// The nudge: its own text with the link buttons of the choice they got. Needs the opening:
// without a tap, Meta lets us send nothing more.
export function nudgeOf(rule: Rule, choice = 0): Message | null {
  const final = rule.steps?.final
  const links = choiceOf(rule, choice)?.links ?? []
  if (!final?.nudge || !rule.steps?.open || !links.length) return null
  return { text: final.nudge.text, buttons: linkButtons(links) }
}
// Only a public reply under the comment, no DM: saved with no message and at least one version.
export const publicOnly = (rule: Pick<Rule, 'trigger' | 'reply' | 'public_replies'>) =>
  rule.trigger === 'comment' && !rule.reply.trim() && !!rule.public_replies?.length
// The public reply for one comment: any of the automation's versions.
export function publicReplyOf(rule: Rule, random = Math.random(), list = rule.public_replies ?? []) {
  return list.length ? list[Math.min(Math.floor(random * list.length), list.length - 1)] : null
}
// A message without buttons: a tap button becomes "Reply …", links go into the text.
export function plainText(m: Message) {
  const lines = (m.buttons ?? []).map((b) =>
    'url' in b ? b.title + ': ' + b.url : 'Reply "' + b.title + '" to get it',
  )
  return lines.length ? m.text + '\n\n' + lines.join('\n') : m.text
}
export type Inbound = {
  channel: Channel
  account: string
  person: string
  destination: string
  label: string
  kind: 'dm' | 'comment' | 'tap'
  // A tap's button payload.
  payload?: string
  external: string
  media: string
  body: string
  time: number
  // Set when the comment is a reply under another comment: that comment's id.
  parent?: string
}
export const day = 86400000
// Emoji tokens: flag pairs, keycaps (1️⃣) and pictographs. Everything else is words.
const EMOJI_RUN = /\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}/gu
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\u20E3|\p{Extended_Pictographic})$/u
const HEBREW = /^[\u05d0-\u05ea]/
// Hebrew prefixes in their written order: ו, then ש or כש, then one of ב ל כ מ, then ה.
// (ב/ל/כ absorb the article, so הַ only follows ו, ש or מ.) Keywords under 3 letters take none.
const PREFIX = /^(?=.)ו?(?:ש|כש)?(?:[בלכ]|מ?ה?)$/
const plain = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
// A canonical emoji: no skin tone, variation selector or joiner.
const glyph = (e: string) => e.replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, '')
export function normalize(text: string) {
  const parts: string[] = []
  let last = 0
  for (const m of text.matchAll(EMOJI_RUN)) {
    parts.push(plain(text.slice(last, m.index)), ' ' + glyph(m[0]) + ' ')
    last = m.index + m[0].length
  }
  parts.push(plain(text.slice(last)))
  return parts.join(' ').split(/\s+/).filter(Boolean).join(' ')
}
const isEmoji = (t: string) => EMOJI.test(t)
// Split once per text: a comment is read for every keyword of every rule.
// spelled: each word as `spell` reads it; hay: those words with regular letters, for the cheap reject.
// plain: spelled with regular letters, where the cheap checks look.
type Split = {
  all: string[]
  words: string[]
  spelled: string[]
  plain: string[]
  allText: string
  hay: string
}
const memo = new Map<string, Split>()
function split(text: string): Split {
  let hit = memo.get(text)
  if (!hit) {
    const all = normalize(text).split(' ').filter(Boolean)
    const words = all.filter((t) => !isEmoji(t))
    const spelled = words.map(spell)
    // A held letter is read both ways here too (goooood: god, good).
    const plain = spelled.map((w) => [w, ...unheld(w)].map(regular).join(' '))
    hit = { all, words, spelled, plain, allText: ' ' + all.join(' '), hay: ' ' + plain.join(' ') }
    if (memo.size > 5000) memo.clear()
    memo.set(text, hit)
  }
  return hit
}
const tokens = (text: string) => split(text).all
const words = (text: string) => split(text).words
type Via = 'whole' | 'prefix' | 'ending' | 'spelling' | 'form'
// Final letters take their regular form inside a longer word (מעיין → מעיינות).
const FINALS: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' }
const stem = (kw: string) => kw.replace(/[ךםןףץ]$/, (c) => FINALS[c])
const regular = (t: string) => t.replace(/[ךםןףץ]/g, (c) => FINALS[c])
// Spelling: in Hebrew one ו or י is the same as two (מעין, מעיין). Both sides are read this way.
const spell = (t: string) => (HEBREW.test(t) ? t.replace(/([וי])\1+/g, '$1') : t)
// A letter held three times or more (אללל, סבבבבה, linkkk, goooood) may stand for one or two of it.
const unheld = (t: string) =>
  /(\p{L})\1{2,}/u.test(t)
    ? [t.replace(/(\p{L})\1{2,}/gu, '$1'), t.replace(/(\p{L})\1{2,}/gu, '$1$1')]
    : []
// The other forms of a keyword word, listed whole: never a shared start, so כמה is not לכם
// and הזמנה is not הזמן. Longer forms (מלך → מלכים, link → links) are the endings check.
const FINAL_OF: Record<string, string> = { כ: 'ך', מ: 'ם', נ: 'ן', פ: 'ף', צ: 'ץ' }
const final = (t: string) => t.replace(/[כמנפצ]$/, (c) => FINAL_OF[c])
function forms(k: string): string[] {
  const out: string[] = []
  const n = [...k].length
  if (HEBREW.test(k)) {
    if (k.endsWith('ה') && n >= 3) {
      // יפה → יפות, יפים; תמונה → תמונות, תמונת. A longer noun keeps its own plural:
      // חברה is not חברים, הזמנה is not הזמנים.
      const core = k.slice(0, -1)
      out.push(core + 'ות')
      if (n === 3) out.push(core + 'ים')
      else out.push(core + 'ת')
    } else if ((k.endsWith('ים') || k.endsWith('ות')) && n >= 4) {
      // יפים ↔ יפות → יפה; ילדים → ילד, ילדי. Only ים drops to the bare word:
      // ערכות is not בערך, הזמנות is not הזמן.
      const core = k.slice(0, -2)
      out.push(core + 'ה', core + (k.endsWith('ים') ? 'ות' : 'ים'))
      if (n >= 5 && k.endsWith('ים')) out.push(final(core), core + 'י')
    }
  } else if (/^\p{L}+$/u.test(k) && n >= 4 && /[^aeiou]y$/.test(k)) {
    // party → parties (the endings check can't: the y goes)
    out.push(k.slice(0, -1) + 'ies')
  } else if (/^\p{L}+$/u.test(k) && n >= 5) {
    // parties → party; classes, wishes, boxes → class, wish, box; shoes, notes → shoe, note
    if (k.endsWith('ies')) out.push(k.slice(0, -3) + 'y')
    else if (/(x|z|ch|sh|ss)es$/.test(k)) out.push(k.slice(0, -2))
    // buses → bus, houses → house
    else if (k.endsWith('uses')) out.push(k.slice(0, -2), k.slice(0, -1))
    // courses → course, cases → case; lenses, gases, aliases → lens, gas, alias
    else if (k.endsWith('ses')) {
      out.push(k.slice(0, -1))
      if (/(as|is|ns)es$/.test(k)) out.push(k.slice(0, -2))
    } else if (k.endsWith('s') && !k.endsWith('ss')) out.push(k.slice(0, -1))
  }
  return out
}
// A keyword word, read once: a comment is checked against every keyword of every rule.
// bare: the word a ים plural drops to (ילדים → ילד), which takes no prefix.
type Want = { k: string; size: number; forms: string[]; bare: string; number: boolean }
const wants = new Map<string, Want>()
function want(kw: string): Want {
  let w = wants.get(kw)
  if (!w) {
    const k = spell(kw)
    const size = [...k].length
    const bare = HEBREW.test(k) && k.endsWith('ים') && size >= 5 ? final(k.slice(0, -2)) : ''
    w = { k, size, forms: forms(k), bare, number: /^\p{N}+$/u.test(k) }
    if (wants.size > 5000) wants.clear()
    wants.set(kw, w)
  }
  return w
}
// A comment word matches a keyword word whole or spelled another way, behind Hebrew
// prefixes (first word only) or, with endings, followed by up to four letters or as
// another form of the word (last word only).
function tokenHit(
  word: string,
  w: string,
  kw: string,
  first: boolean,
  last: boolean,
  endings: boolean,
): Via | undefined {
  if (word === kw) return 'whole'
  if (isEmoji(kw)) return
  const { k, size, forms, bare, number } = want(kw)
  if (w === k || unheld(w).includes(k)) return 'spelling'
  // A keyword short once spelled (יין reads ין) takes prefixes and endings as written:
  // היין and יינות, never בין or שינה.
  const [cw, ck] = size < 3 ? [word, kw] : [w, k]
  const n = [...ck].length
  const hebrew = first && n >= 3 && HEBREW.test(ck)
  // A bare מ ("from") before a short word is usually part of another word (מקום, מספר).
  const prefix = (head: string) => PREFIX.test(head) && (n >= 4 || !head.endsWith('מ'))
  if (hebrew && cw.endsWith(ck) && prefix(cw.slice(0, -ck.length))) return 'prefix'
  if (!last || !endings || n < 3 || number) return
  for (let i = 0; i <= 4 && i < cw.length; i++) {
    if (i && !(hebrew && prefix(cw.slice(0, i)))) continue
    const rest = cw.slice(i)
    const extra = [...rest].length - n
    if (extra > 0 && extra <= 4 && (rest.startsWith(ck) || rest.startsWith(stem(ck)))) return 'ending'
    // A word dropped from ים takes no prefix: ספרים is not לספר.
    if (forms.includes(rest) && !(i && rest === bare)) return 'form'
  }
}
function find(comment: string, phrase: string, endings: boolean) {
  // Emoji-only keywords match emoji; any other keyword ignores emoji on both sides.
  const all = tokens(phrase)
  const emoji = all.length > 0 && all.every(isEmoji)
  const kw = emoji ? all : all.filter((t) => !isEmoji(t))
  const text = split(comment)
  const list = emoji ? text.all : text.words
  const spelled = emoji ? text.all : text.spelled
  if (!kw.length) return
  // Cheap reject: every match holds the first keyword word, or one of its forms, as spelled.
  const first = want(kw[0])
  const needles = [first.k, ...first.forms].map(regular)
  const holds = (t: string) => needles.some((n) => t.includes(n))
  if (emoji ? !text.allText.includes(kw[0]) : !holds(text.hay)) return
  for (let i = 0; i + kw.length <= list.length; i++) {
    // The same check per word: a first word without those letters can't start a match.
    if (!emoji && !holds(text.plain[i])) continue
    let via: Via = 'whole'
    const ok = kw.every((k, j) => {
      const hit = tokenHit(list[i + j], spelled[i + j], k, j === 0, j === kw.length - 1, endings)
      if (hit && hit !== 'whole' && via === 'whole') via = hit
      return !!hit
    })
    if (ok) return { token: list.slice(i, i + kw.length).join(' '), via }
  }
}
export type Verdict = {
  matched: boolean
  keyword?: string
  token?: string
  via?: Via | 'exact' | 'any'
  excludedBy?: string
}
export function explain(rule: Rule, body: string): Verdict {
  if (!tokens(body).length) return { matched: false }
  // Exclusions take Hebrew prefixes but never endings.
  for (const x of rule.exclusions) if (find(body, x, false)) return { matched: false, excludedBy: x }
  if (rule.mode === 'any') return { matched: true, via: 'any' }
  const endings = !!rule.endings
  for (const k of rule.keywords) {
    if (rule.mode === 'exact') {
      const kw = tokens(k)
      const emoji = kw.every(isEmoji)
      const typed = emoji ? tokens(body) : words(body)
      const text = (emoji ? typed : split(body).spelled).join(' ')
      const wanted = (emoji ? kw : kw.filter((t) => !isEmoji(t))).map(spell).join(' ')
      // Report what they typed, not how it was read.
      if (wanted && wanted === text)
        return { matched: true, keyword: k, token: typed.join(' '), via: 'exact' }
    } else {
      const hit = find(body, k, endings)
      if (hit) return { matched: true, keyword: k, ...hit }
    }
  }
  return { matched: false }
}
export function command(text: string) {
  const value = words(text).join(' ')
  if (['stop', 'unsubscribe', 'הסר', 'הסרה', 'עצור'].includes(value)) return 'stop'
  if (['start', 'הרשמה'].includes(value)) return 'start'
  if (['human', 'agent', 'נציג', 'נציג אנושי'].includes(value)) return 'human'
}
export const matches = (rule: Rule, body: string) => explain(rule, body).matched
// The word a caption asks people to comment: next to "comment" or "תגיבו" anywhere in it, or else
// the first quoted words of its opening. A quote mark inside a word (ק"מ, don't) opens nothing.
const WORD = `["“”״„'‘’׳]([^"“”״„'‘’׳\\n]{1,30})["“”״'‘’׳](?![\\p{L}\\p{N}])`
const QUOTED = '(?<![\\p{L}\\p{N}])' + WORD
const ASKS = new RegExp(
  `(?:הגיבו?|תגיבו?|תגובה|תגובות|כתב[וי]|תכתב[וי]|רשמ[וי]|תרשמ[וי]|comment|type|write)[^\\n"“”״„'‘’׳]{0,25}(?<=(?<![\\p{L}\\p{N}])[בלהו]?)${WORD}`,
  'iu',
)
export function askedIn(caption: string) {
  const asked = ASKS.exec(caption)?.[1] ?? new RegExp(QUOTED, 'u').exec(caption.slice(0, 80))?.[1] ?? ''
  return normalize(asked) ? asked.trim() : ''
}
// The words a typed reply must have to count as this button: emoji don't count.
export const buttonWords = (title: string) => words(title).join(' ')
// A typed reply counts as a button tap when its words are the button's words.
export function sameWords(typed: string, title: string) {
  const a = words(typed).join(' ')
  return !!a && a === words(title).join(' ')
}
export function choose(rules: Rule[], event: Inbound) {
  const ranked = rules
    .filter(
      (r) =>
        r.enabled &&
        r.channel === event.channel &&
        event.kind !== 'tap' &&
        r.trigger === event.kind &&
        (!r.media || r.media === event.media) &&
        matches(r, event.body),
    )
    .sort(
      (a, b) =>
        Number(!!b.media) - Number(!!a.media) ||
        Number(a.mode === 'any') - Number(b.mode === 'any') ||
        b.priority - a.priority ||
        String(a.id).localeCompare(String(b.id)),
    )
  const [best] = ranked
  // "Reply to any comment" without a DM never takes a comment a keyword automation catches,
  // even one for all posts: that person asked for something.
  if (best?.mode === 'any' && publicOnly(best)) return ranked.find((r) => r.mode !== 'any') ?? best
  return best
}
// A comment no automation catches still gets a public reply, when the one on that post answers
// the others too. A post with an automation of its own goes by that one alone, not by one for
// all posts. Words any of them must not answer get nothing.
export function chooseOther(rules: Rule[], event: Inbound) {
  if (event.kind !== 'comment') return
  const here = rules.filter(
    (r) =>
      r.enabled &&
      r.channel === event.channel &&
      r.trigger === 'comment' &&
      (!r.media || r.media === event.media),
  )
  const own = here.filter((r) => r.media)
  const asked = own.length ? own : here
  if (asked.some((r) => explain(r, event.body).excludedBy)) return
  return asked
    .filter((r) => answersOthers(r, event.body))
    .sort((a, b) => b.priority - a.priority || String(a.id).localeCompare(String(b.id)))[0]
}
export const answersOthers = (rule: Rule, body: string) =>
  rule.mode !== 'any' &&
  !!rule.other_replies?.length &&
  !matches(rule, body) &&
  matches({ ...rule, mode: 'any' }, body)
// "Thanks" is no answer to a question: those are left for the owner.
export const isQuestion = (body: string) => /[?\u061f\uff1f]/.test(body)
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
    tap?: string,
    parent = '',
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
      kind: tap !== undefined ? 'tap' : media ? 'comment' : 'dm',
      ...(tap !== undefined ? { payload: tap.slice(0, 1000) } : {}),
      ...(parent ? { parent } : {}),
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
        const pb = msg.postback
        if (pb && !msg.message) {
          if (id(msg.recipient?.id) !== account) continue
          const person = id(msg.sender?.id)
          add(
            account,
            person,
            person,
            '',
            id(pb.mid),
            pb.title,
            ms(msg.timestamp),
            '',
            String(pb.payload ?? ''),
          )
          continue
        }
        const m = msg.message
        if (
          !m ||
          m.is_echo ||
          m.is_deleted ||
          m.is_self ||
          m.admin_text ||
          id(msg.recipient?.id) !== account
        )
          continue
        const person = id(msg.sender?.id)
        add(account, person, person, '', id(m.mid), m.text, ms(msg.timestamp))
      }
      if (channel !== 'instagram') continue
      for (const change of many(e.changes ?? (e.field ? e : []))) {
        if (change.field !== 'comments') continue
        for (const c of many(change.value)) {
          const media = id(c.media?.id),
            person = id(c.from?.id)
          // Our own comments and replies never trigger an automation.
          if (c.from?.self_ig_scoped_id) continue
          if (!media || ['STORY', 'AD', 'LIVE'].includes(c.media?.media_product_type)) continue
          add(
            account,
            person,
            person,
            c.from?.username,
            id(c.id),
            // Instagram starts a reply with the @name it answers: that is not what they wrote.
            c.parent_id && typeof c.text === 'string' ? c.text.replace(/^\s*(@[\w.]+\s*)+/, '') : c.text,
            ms(c.timestamp ?? e.time),
            media,
            undefined,
            id(c.parent_id),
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
  content: string | Message,
) {
  const msg: Message = typeof content === 'string' ? { text: content } : content
  const buttons = msg.buttons ?? []
  if (channel === 'tiktok') {
    if (comment) throw Error('Unsupported recipient')
    // No buttons on TikTok: links go into the text.
    const links = buttons.flatMap((b) => ('url' in b ? ['\n' + b.title + ': ' + b.url] : []))
    return {
      business_id: account,
      recipient_type: 'CONVERSATION',
      recipient,
      message_type: 'TEXT',
      text: { body: msg.text + links.join('') },
    }
  }
  const message = buttons.length
    ? {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: msg.text,
            buttons: buttons.map((b) =>
              'url' in b
                ? { type: 'web_url', title: b.title, url: b.url }
                : { type: 'postback', title: b.title, payload: b.payload },
            ),
          },
        },
      }
    : { text: msg.text }
  return {
    recipient: comment ? { comment_id: comment } : { id: recipient },
    message,
    ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
  }
}

// Stats per automation (stats.ts), shared with the app.
export type Range = '7' | '30' | 'all'
export type Stats = {
  commented: number
  dm: number
  replied: number
  tapped: number
  link: number
  clicked: number
  asked: number
  followed: number
  public: number
  // Public replies to comments without the keywords.
  others: number
  reminders: number
  nudges: number
  nudge_clicked: number
  choices: { choice: number; people: number; clicked: number }[]
  links: { url: string; people: number; clicks: number }[]
  skipped: { reason: string; people: number }[]
}
