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
type Group =
  'send' | 'public' | 'answered' | 'publicly' | 'out' | 'nomatch' | 'late' | 'repeat' | 'before'
export type Sample = { label: string; body: string; occurred: string; note: string }
export type Preview = {
  status: string
  groups: Partial<Record<Group, { count: number; sample: Sample[] }>>
  people: { missed: number; answered: number; other: number }
  // The automations that answer here, and how many get each one's DM.
  rules: { id: string; revision?: string; send: number }[]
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
export function coverFor(rules: Ws[], { media, asked }: Batch) {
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
// The word the public reply asks for: the caption's own, when the automation answers it.
export function wordFor(rule: Rule, asked: string) {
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
  // The live automation this was made for: a different one starts from its own state.
  live?: string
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
    channel: found.channel,
    trigger: found.trigger,
    media: found.media,
    draft: undefined,
  }
  const asked = b.asked
  const live = coverFor(rules, b)
  // An automation the owner turned off stays off, unless people must tap its button.
  const answer = !!live || !off || !!off.steps?.open
  return {
    live: live?.id,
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
    answer,
    publicOn: answer,
    texts: null,
  }
}
// What was prepared before, unless the post's automation changed since. The texts written stay.
export function keep(rules: Ws[], b: Batch, kept?: Setup): Setup {
  if (!kept) return setupFor(rules, b)
  const live = coverFor(rules, b)
  const off = live ? undefined : offFor(rules, b.media)
  // Its automation was changed on the Automations page meanwhile: start from that one.
  if (!live && (kept.draft?.id !== off?.id || kept.draft?.revision !== off?.revision))
    return setupFor(rules, b)
  // An edit of the same automation changes no choice made here. One that can't be turned off from
  // here any more drops the choice, so it doesn't come back later unseen.
  if (kept.live === live?.id && (kept.answer || !live || !lockFor(rules, b, live))) return kept
  const fresh = setupFor(rules, b)
  // Public replies the owner turned off are never turned on by themselves.
  return {
    ...fresh,
    draft: kept.draft,
    texts: kept.texts,
    publicOn: fresh.publicOn && kept.publicOn,
  }
}
// Why a live automation can't be turned off while sending from here. Empty: it can.
export function lockFor(rules: Ws[], b: Batch, live: Ws) {
  if (live.media !== b.media)
    return 'It answers all your posts, so it can only be turned off in Automations.'
  if (live.steps?.open) return 'People still need to tap its button, so it has to stay on.'
  if (
    coverFor(
      rules.filter((r) => r.id !== live.id),
      b,
    )
  )
    return 'More than one automation answers this post, so turn them off in Automations.'
  return ''
}
// Every message fits Instagram's 1,000 bytes: about 500 Hebrew letters.
export const fits = (text: string) => new TextEncoder().encode(text.trim()).length <= 1000
export const complete = (r: Rule) => !!r.reply.trim() && (r.mode === 'any' || r.keywords.length > 0)
// Everything a post sends, from its setup and the live automations.
export function planFor(rules: Ws[], b: Batch, setup: Setup) {
  const live = coverFor(rules, b)
  const rule = live ?? setup.draft!
  const word = wordFor(rule, b.asked)
  const lock = live ? lockFor(rules, b, live) : ''
  // The owner wants this one off: sending turns it off.
  const stops = !!live && !lock && !setup.answer
  const answer = live ? !stops : setup.answer
  const texts = (setup.texts ?? publicTexts(word)).map((t) => t.replaceAll('{word}', word))
  return {
    live,
    lock,
    stops,
    // Another automation, for all posts, still answers people who write its words.
    others: rules.some(
      (r) =>
        r.enabled &&
        r.channel === 'instagram' &&
        r.trigger === 'comment' &&
        !r.media &&
        !publicOnly(r) &&
        r.id !== live?.id,
    ),
    rule,
    word,
    answer,
    texts,
    // The owner may ask people to comment again even when another app answers them.
    publicOn: setup.publicOn,
    ready: !!live || complete(rule),
  }
}
export type Plan = ReturnType<typeof planFor>
// The post's own new automation answers someone here. (Before it is saved it goes by the post's id.)
export const ownHere = (b: Batch, plan: Plan, preview?: Preview) =>
  !plan.live && !!preview?.rules.some((r) => r.id === (plan.rule.id ?? b.id))
// Every live message the result names is on the screen as it is now. The post's own new or switched
// off automation is the one being written here; the server checks its version when it is saved.
export const drawn = (rules: Ws[], plan: Plan, preview?: Preview) =>
  (preview?.rules ?? []).every(
    (r) =>
      !r.revision ||
      (!plan.live && r.id === plan.rule.id) ||
      rules.some((x) => x.id === r.id && x.enabled && x.revision === r.revision),
  )
export type Shown = { send: number; public: number; at: string; rules: Preview['rules'] }
// The post as the server takes it. A message still being written previews by its words alone.
export function itemFor(b: Batch, plan: Plan, shown: Shown | null) {
  const { live, rule } = plan
  const preview = !shown
  // Nobody there gets anything: its automation is not touched, and nothing goes out.
  const none = !!shown && !(shown.send + (plan.publicOn ? shown.public : 0))
  // Everyone there is answered by other automations, and this one is not written yet: not saved.
  const unsaved = !live && (none || (!!shown && !plan.ready))
  // Only when the owner saw the public reply is it ever sent.
  const publicly = plan.publicOn && !none && (preview || shown.public > 0)
  const stop = plan.stops && !!shown && !none
  const answer = live ? !stop : plan.answer && !unsaved
  const draft =
    live || unsaved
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
    // Comments that arrived since then wait for the next check when nothing here answers them.
    answer,
    ...(stop && { stop: { id: live!.id, revision: live!.revision } }),
    // Nothing here answers the new comment: the owner chose to ask for one anyway.
    ...(publicly && !plan.answer && { elsewhere: true }),
    ...((live || unsaved) && { main: live?.id ?? b.id }),
    ...(shown && {
      expect: { send: shown.send, public: shown.public, at: shown.at },
      only: shown.rules
        .filter((r) => r.revision && !(unsaved && r.id === rule.id))
        .map(({ id, revision }) => ({ id, revision })),
    }),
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
