import type { Batch, Workspace } from './shared'
import {
  finalOf,
  openingOf,
  matches,
  normalize,
  publicOnly,
  type Rule,
} from '../supabase/functions/mychats/engine'

export type Post = { id: string; caption: string; date: string; comments?: number; thumbnail?: string }
export type Ws = Workspace['rules'][number]
type Group = 'send' | 'public' | 'answered' | 'publicly' | 'out' | 'nomatch' | 'repeat' | 'before'
export type Sample = { label: string; body: string; occurred: string; note: string }
export type Preview = {
  status: string
  groups: Partial<Record<Group, { count: number; sample: Sample[] }>>
  people: { missed: number; answered: number; other: number }
}

export const OPEN = ['waiting', 'scanning', 'checking', 'ready', 'sending', 'paused']
export const READING = ['waiting', 'scanning', 'checking']
export const n = (x: number) => x.toLocaleString('en-US')
export const people = (x: number) => n(x) + (x === 1 ? ' person' : ' people')
export const postsOf = (x: number) => n(x) + (x === 1 ? ' post' : ' posts')
export const day = (s: string | null) =>
  s ? new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''
export function duration(minutes: number) {
  if (minutes <= 5) return 'a few minutes'
  if (minutes < 90) return Math.ceil(minutes) + ' min'
  const quarters = Math.round(minutes / 15)
  const rest = (quarters % 4) * 15
  return Math.floor(quarters / 4) + ' h' + (rest ? ' ' + rest + ' min' : '')
}

// The automation that sends a post's comments a DM: one made for that post first, then one for
// any post, in the order the live engine picks between them. One for any post that doesn't know
// the word this caption asks for has nothing to do with it.
export function coverFor(rules: Ws[], { media, caption }: Batch) {
  const asked = askedIn(caption)
  const live = rules.filter(
    (r) => r.enabled && r.trigger === 'comment' && r.channel === 'instagram' && !publicOnly(r),
  )
  const order = (list: Ws[]) =>
    [...list].sort(
      (a, b) =>
        Number(a.mode === 'any') - Number(b.mode === 'any') ||
        b.priority - a.priority ||
        a.id.localeCompare(b.id),
    )[0]
  return (
    order(live.filter((r) => r.media === media)) ??
    order(live.filter((r) => !r.media && (!asked || matches(r, asked))))
  )
}
// This post's own automation that is switched off, never another post's.
export const offFor = (rules: Ws[], media: string) =>
  rules.find(
    (r) =>
      !r.enabled &&
      r.media === media &&
      r.trigger === 'comment' &&
      r.channel === 'instagram' &&
      !publicOnly(r),
  )
// The word a caption asks for: comment “חם” and we’ll send it.
// Next to "comment" or "תגיבו" anywhere in it, or else the first quoted words of its opening.
const QUOTED = `["“”״„'‘’׳]([^"“”״„'‘’׳\\n]{1,30})["“”״'‘’׳]`
export function askedIn(caption: string) {
  const asked =
    new RegExp(
      `(?:הגיבו?|תגיבו?|תגובה|כתבו|תכתבו|רשמו|תרשמו|comment|type|write)[^\\n"“”״„'‘’׳]{0,25}${QUOTED}`,
      'iu',
    ).exec(caption)?.[1] ??
    new RegExp(`(?:^|\\s)${QUOTED}`, 'u').exec(caption.slice(0, 80))?.[1] ??
    ''
  return normalize(asked) ? asked.trim() : ''
}
// The word the public reply asks for: the caption's own, when the automation answers it.
export function wordFor(rule: Rule, caption: string) {
  const asked = askedIn(caption)
  if (asked && matches(rule, asked)) return asked
  return rule.mode === 'any' ? '' : (rule.keywords[0] ?? '')
}
export const publicTexts = (word: string) =>
  word
    ? [
        `פספסנו את התגובה שלך 🙈 אפשר לכתוב שוב "${word}" ונשלח לך הודעה בפרטי`,
        `סליחה על העיכוב! תגיבו שוב "${word}" והקישור אצלכם בפרטי 💙`,
      ]
    : ['פספסנו את התגובה שלך 🙈 אפשר להגיב שוב ונשלח לך הודעה בפרטי']

// What the owner is preparing for one checked post. Kept while they look at other pages.
export type Setup = {
  // The post's own automation, new or switched off. Null when a live one answers it.
  draft: Rule | null
  answer: boolean
  publicOn: boolean
  // Null: the standard texts, which follow the word.
  texts: string[] | null
}
export function setupFor(rules: Ws[], b: Batch): Setup {
  // Its unpublished edits are the latest thing the owner wrote.
  const found = offFor(rules, b.media)
  const off = found && {
    ...found,
    ...found.draft,
    id: found.id,
    revision: found.revision,
    draft: undefined,
  }
  const asked = askedIn(b.caption)
  return {
    draft: off ?? {
      channel: 'instagram',
      trigger: 'comment',
      media: b.media,
      name: (asked || b.caption || 'Post from ' + day(b.posted)).slice(0, 80),
      priority: 50,
      mode: 'phrase',
      endings: true,
      keywords: asked ? [asked] : [],
      exclusions: [],
      reply: '',
      steps: null,
      public_replies: [],
    },
    answer: true,
    publicOn: true,
    texts: null,
  }
}
// Every message fits Instagram's 1,000 bytes: about 500 Hebrew letters.
export const fits = (text: string) => new TextEncoder().encode(text.trim()).length <= 1000
export const complete = (r: Rule) => !!r.reply.trim() && (r.mode === 'any' || r.keywords.length > 0)
// Everything a post sends, from its setup and the live automations.
export function planFor(rules: Ws[], b: Batch, setup: Setup) {
  const live = coverFor(rules, b)
  const rule = live ?? setup.draft!
  const word = wordFor(rule, b.caption)
  const answer = !!live || setup.answer
  const texts = (setup.texts ?? publicTexts(word)).map((t) => t.replaceAll('{word}', word))
  return {
    live,
    rule,
    word,
    answer,
    texts,
    // Asking people to comment again only works while something answers them.
    publicOn: setup.publicOn && answer,
    ready: !!live || complete(rule),
  }
}
export type Plan = ReturnType<typeof planFor>
// The post as the server takes it. A message still being written previews by its words alone.
export function itemFor(b: Batch, plan: Plan, shown: { send: number; public: number } | null) {
  const { live, rule } = plan
  const preview = !shown
  // Nobody there gets anything: its automation is not touched, and nothing goes out.
  const none = !!shown && !(shown.send + (plan.publicOn ? shown.public : 0))
  // Only when the owner saw the public reply is it ever sent.
  const publicly = plan.publicOn && !none && (preview || shown.public > 0)
  const draft =
    live || none
      ? null
      : !preview
        ? rule
        : {
            ...rule,
            reply: rule.reply.trim() || '…',
            mode: rule.mode !== 'any' && !rule.keywords.length ? 'any' : rule.mode,
          }
  return {
    id: b.id,
    draft,
    answer: plan.answer,
    only: none || draft ? null : { id: live!.id, revision: live!.revision! },
    ...(shown && { expect: shown }),
    public_enabled: publicly,
    public_texts: preview || !publicly ? [] : plan.texts,
  }
}

const tally = (b: Batch, ...keys: string[]) =>
  Object.entries(b.counts).reduce(
    (sum, [k, v]) => (keys.some((key) => k.startsWith(key + ':')) ? sum + v : sum),
    0,
  )
export type Run = {
  id: string
  posts: Batch[]
  phase: 'check' | 'review' | 'send' | 'done'
  sent: number
  planned: number
  failed: number
  unsent: number
}
// Every check the server still shows, newest first, its posts in the order they were picked.
export function runsOf(batches: Batch[]): Run[] {
  const ids = [...new Set(batches.flatMap((b) => (b.run ? [b.run] : [])))]
  return ids.map((id) => {
    const posts = batches.filter((b) => b.run === id).reverse()
    const has = (...s: string[]) => posts.some((b) => s.includes(b.status))
    const sum = (...keys: string[]) => posts.reduce((s, b) => s + tally(b, ...keys), 0)
    return {
      id,
      posts,
      phase: has('sending', 'paused')
        ? 'send'
        : has(...READING)
          ? 'check'
          : has('ready')
            ? 'review'
            : 'done',
      sent: sum('accepted'),
      planned: sum('accepted', 'queued', 'sending', 'failed', 'unknown', 'cancelled'),
      failed: sum('failed', 'unknown'),
      unsent: sum('cancelled'),
    }
  })
}
// How far one post is through reading: comments first, then people's DM history, the long part.
export function readShare(b: Batch) {
  if (b.status === 'waiting') return 0
  if (b.status === 'scanning') return b.total ? Math.min(0.1, (b.scanned / b.total) * 0.1) : 0.02
  if (b.status === 'checking') return 0.1 + (b.people ? (b.checked / b.people) * 0.9 : 0)
  return 1
}
// Minutes left, from the pace this browser has seen itself. Null until it has seen enough.
const first = new Map<string, { at: number; checked: number }>()
export function minutesLeft(run: Run, now = Date.now()) {
  if (run.posts.some((b) => b.status === 'waiting' || b.status === 'scanning')) return null
  const checked = run.posts.reduce((s, b) => s + b.checked, 0)
  const all = run.posts.reduce((s, b) => s + b.people, 0)
  const start = first.get(run.id)
  if (!start) {
    first.set(run.id, { at: now, checked })
    return null
  }
  const minutes = (now - start.at) / 60000
  if (minutes < 1 || checked - start.checked < 5) return null
  return (all - checked) / ((checked - start.checked) / minutes)
}
// Finished checks the owner has closed: not shown again.
const SEEN = 'mychats.run-seen'
export function seen(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(SEEN) || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    // The earlier format: one bare id.
    return [localStorage.getItem(SEEN)!]
  }
}
export const dismiss = (id: string) =>
  localStorage.setItem(SEEN, JSON.stringify([...seen().filter((x) => x !== id), id].slice(-20)))
// Finished checks stay for a day, until closed. One that sent nothing on purpose never shows.
export const isShown = (r: Run) =>
  r.phase !== 'done' ||
  ((r.planned > 0 || r.posts.some((b) => b.status === 'failed')) &&
    !seen().includes(r.id) &&
    r.posts.some((b) => b.finished && Date.now() - Date.parse(b.finished) < 86400000))

// The first message a comment gets, as the person sees it.
export function firstText(rule: Rule) {
  const m = openingOf({ ...rule, id: rule.id ?? 'new' }) ?? finalOf(rule)
  return { text: m.text, buttons: (m.buttons ?? []).map((x) => x.title) }
}
