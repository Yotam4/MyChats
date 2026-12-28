import { Fragment, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  CirclePlay,
  ChevronRight,
  Plus,
  Search,
  Trash2,
  Workflow,
  ArrowRight,
  SlidersHorizontal,
  Pencil,
  RefreshCw,
  Check,
} from 'lucide-react'
import {
  channels,
  answersOthers,
  explain,
  isQuestion,
  command,
  normalize,
  publicOnly,
  type Channel,
  type Rule,
  type Verdict,
} from '../supabase/functions/mychats/engine'
import { api, Dialog, Empty, Icon, names, usable, type Task, type Workspace } from './shared'
import { flowOf, problem as stepsProblem, stepsOf, StepsEditor, StepsPreview, type Flow } from './Steps'
import { alsoCatches, Chips, dedupe } from './Chips'
import { RuleRow, RuleSheet, usePhotos } from './RuleList'
import { StatsDialog, useOverview } from './Stats'
import { copyOf, TEMPLATES, TemplatePicker } from './Templates'
import {
  ONLY_DEFAULTS,
  OTHER_DEFAULTS,
  OtherCommentsCard,
  otherProblem,
  OnlyPublicCard,
  publicOf,
  PUBLIC_MAX,
  publicProblem,
  publicReplies,
  PublicReplyCard,
  ReplyKind,
  type Public,
} from './PublicReply'
const fresh: Rule = {
  name: '',
  mode: 'phrase',
  channel: 'instagram',
  trigger: 'comment',
  priority: 50,
  keywords: [],
  exclusions: [],
  media: '',
  reply: '',
  // New automations catch other forms of a word (יפה, יפים, יפות) unless switched off.
  endings: true,
}
// What going live does, in one sentence, before it happens.
function ask(r: Rule, caption = '') {
  const comment = r.trigger === 'comment'
  const what = (comment ? 'comment' : 'message') + (r.mode === 'exact' ? ' that is exactly' : '')
  const words = r.keywords
    .slice(0, 3)
    .map((k) => '“' + k + '”')
    .join(', ')
  return (
    (r.mode === 'any'
      ? 'Every ' + what
      : 'Every ' +
        what +
        (r.mode === 'exact' ? ' ' : ' with ') +
        words +
        (r.keywords.length > 3 ? ' and more' : '')) +
    (!comment
      ? ''
      : !r.media
        ? ' on every post, new posts too,'
        : caption
          ? ' on “' + caption.slice(0, 40) + (caption.length > 40 ? '…' : '') + '”'
          : ' on the post you picked') +
    ' will get a real ' +
    (publicOnly(r) ? 'public reply' : 'DM') +
    ' on ' +
    names[r.channel] +
    '.' +
    (r.other_replies?.length
      ? ' Other comments ' + (r.media ? 'there' : 'on every post') + ' will get a public reply.'
      : '')
  )
}
// Another live automation that answers the same words in the same place: only one of the two
// would reply. One for a single post, or for a word, wins over a wider one on purpose.
export function clash(r: Rule, rules: Rule[]) {
  for (const o of rules) {
    if (!o.enabled || o.id === r.id || o.channel !== r.channel || o.trigger !== r.trigger) continue
    if ((o.media || '') !== (r.media || '') || (o.mode === 'any') !== (r.mode === 'any')) continue
    const word =
      r.mode === 'any'
        ? ''
        : (r.keywords.find((k) => explain(o, k).matched) ??
          o.keywords.find((k) => explain(r, k).matched))
    if (word === undefined) continue
    return (
      '“' +
      o.name +
      '” is live and already answers ' +
      (word ? '“' + word + '”' : 'everything') +
      (r.trigger === 'dm' ? '' : r.media ? ' on this post' : ' on all posts') +
      '. Each person gets a reply from only one of them. Turn the other one off if this one replaces it.'
    )
  }
  return ''
}
function describe(v: Verdict) {
  if (v.excludedBy) return 'Blocked by exclusion “' + v.excludedBy + '”'
  if (!v.matched) return 'No match'
  if (v.via === 'any') return 'Matches: this automation replies to everything'
  const how =
    v.via === 'prefix'
      ? ' (with a Hebrew prefix)'
      : v.via === 'ending' || v.via === 'form'
        ? ' (another form of the word)'
        : v.via === 'spelling'
          ? ' (spelled another way)'
          : v.via === 'exact'
            ? ' (exact)'
            : ''
  return 'Matched “' + v.keyword + '” in “' + v.token + '”' + how
}
type Media = { id: string; caption: string; date: string; url: string; thumbnail?: string }
// Take them to what blocks saving: mark the fields the message is about, then go to the first.
// Works from the message, since "required" lets a field of spaces through and some problems
// (two buttons with the same words) are no field's own.
const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const PICK_POST = 'Choose a post, or all posts.'
function showProblem(form: HTMLFormElement | null, message: string) {
  if (!form) return
  form.querySelectorAll('[data-bad]').forEach((e) => e.removeAttribute('data-bad'))
  form.classList.add('showErrors')
  // Only the messages and public replies: the name and keywords are checked on their own.
  const fields = [
    ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.step input, .step textarea'),
  ].filter((f) => f.getClientRects().length > 0)
  const empty = (f: HTMLInputElement | HTMLTextAreaElement) => !f.value.trim()
  let bad: HTMLElement[] = []
  if (message === PICK_POST) {
    bad = [...form.querySelectorAll<HTMLElement>('select[aria-label="Post or Reel"]')]
  } else if (message.startsWith('Give each button different words')) {
    const typed = fields.filter(
      (f) => f.closest('.btnRow') || f.getAttribute('aria-label') === 'Follow button',
    )
    bad = typed.filter(
      (f) => words(f.value) && typed.some((g) => g !== f && words(g.value) === words(f.value)),
    )
  } else if (message.includes('other comments')) {
    bad = fields.filter(
      (f) =>
        f.getAttribute('aria-label')?.startsWith('Reply to other comments ') &&
        (empty(f) || [...f.value.trim()].length > PUBLIC_MAX),
    )
  } else if (message.includes('public reply')) {
    bad = fields.filter((f) => f.getAttribute('aria-label')?.startsWith('Public reply ') && empty(f))
  } else if (message.startsWith('Give every button')) {
    bad = fields.filter(
      (f) => f instanceof HTMLInputElement && f.required && f.type !== 'url' && empty(f),
    )
  } else if (message.startsWith('Button labels: up to')) {
    const max = Number(message.match(/\d+/)?.[0] ?? 20)
    bad = fields.filter(
      (f) => f instanceof HTMLInputElement && f.type !== 'url' && [...f.value.trim()].length > max,
    )
  } else if (message.startsWith('Write every message')) {
    bad = fields.filter((f) => f instanceof HTMLTextAreaElement && f.required && empty(f))
  }
  // Otherwise a count or note in red (too long) names it: go to the field it belongs to.
  // Only a line on the open step: the others are hidden.
  const line = bad.length
    ? null
    : ([...form.querySelectorAll<HTMLElement>('.step small.error')].find(
        (e) => e.getClientRects().length > 0,
      ) ?? null)
  const owner = line
    ? (line.id && form.querySelector<HTMLElement>(`[aria-describedby~="${CSS.escape(line.id)}"]`)) ||
      line
        .closest('.msgField, .choice, .part, label, .step')
        ?.querySelector<HTMLElement>('textarea, input')
    : null
  if (!bad.length && !line) bad = fields.filter((f) => f.matches(':invalid') || (f.required && empty(f)))
  bad.forEach((e) => e.setAttribute('data-bad', ''))
  const target = bad[0] ?? owner ?? line
  if (!target) return
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  target.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' })
  if (target.matches('input, textarea, select')) target.focus({ preventScroll: true })
}

function Editor({
  initial,
  hasDraft,
  ws,
  close,
  run,
  origin,
}: {
  initial: Rule
  hasDraft: boolean
  // Where a new automation came from (a template, a copy): said once at the top.
  origin?: string
  ws: Workspace
  close: () => void
  run: Task
}) {
  const [r, set] = useState(initial)
  const [flow, setFlow] = useState(() => flowOf(initial.steps))
  // Only a public reply, no DM. Each kind keeps its own versions: one without a DM promises none.
  const [noDm, setNoDm] = useState(() => publicOnly(initial))
  const [pub, setPub] = useState<Public>(() =>
    publicOf(publicOnly(initial) ? [] : initial.public_replies),
  )
  const [others, setOthers] = useState<Public>(() => publicOf(initial.other_replies, OTHER_DEFAULTS))
  const [alone, setAlone] = useState<Public>(() => ({
    on: true,
    texts: publicOnly(initial) ? [...initial.public_replies!] : [...ONLY_DEFAULTS],
  }))
  const [keys, setKeys] = useState(() => dedupe(initial.keywords))
  const [exclude, setExclude] = useState(() => dedupe(initial.exclusions))
  // The keyword whose other forms show under the chips: the last one added or tapped.
  const [shown, show] = useState(() => dedupe(initial.keywords).at(-1) ?? '')
  const [test, setTest] = useState('')
  const [items, setItems] = useState<Media[]>([])
  const [problem, warn] = useState('')
  // Three steps, one screen each. A saved rule opens on the last one: its summary, one tap from publishing.
  const [step, setStep] = useState(initial.id ? 2 : 0)
  // Steps they have been through: what is missing on one is no mistake before that.
  const [been, setBeen] = useState<number[]>([])
  // A new automation starts with no post, so that answering all of them is always a choice.
  const [placed, place] = useState(!!initial.id || !!initial.media)
  const scroller = useRef<HTMLDivElement>(null)
  const account = ws.connections.find((c) => c.channel === r.channel)
  const ready = usable(account)
  const selected = items.find((i) => i.id === r.media)
  const comment = r.trigger === 'comment'
  const only = comment && noDm
  useEffect(() => {
    if (!comment || !ready) return
    let current = true
    warn('')
    setItems([])
    api<{ items: Media[] }>('media')
      .then((v) => {
        if (current) setItems(v.items)
      })
      .catch((e) => {
        if (current) warn(e.message)
      })
    return () => {
      current = false
    }
  }, [comment, ready, account?.account])
  function patch(d: Partial<Rule>) {
    set({ ...r, ...d })
  }
  const any = r.mode === 'any'
  // Comments without the keywords: only next to a DM for those that have them.
  const rest = comment && !only && !any
  const rule = {
    ...r,
    keywords: r.mode === 'any' ? [] : keys,
    exclusions: exclude,
    // Without a DM the messages stay in the editor, so switching back brings them back.
    reply: only ? '' : r.reply,
    steps: only ? null : stepsOf(flow, r.channel),
    public_replies: publicReplies(only ? alone : pub, comment),
    other_replies: publicReplies(others, rest),
  }
  const bytes = new TextEncoder().encode(r.reply).length
  const messagesBad = only
    ? publicProblem(alone, comment, true)
    : rule.steps
      ? stepsProblem(rule.steps, r.reply)
      : !r.reply.trim()
        ? 'Write every message before saving.'
        : bytes > 1000
          ? 'The message is too long to send. Shorten it.'
          : ''
  const publicBad = only ? '' : publicProblem(pub, comment) || otherProblem(others, rest)
  const triggerBad = comment && ready && !placed ? PICK_POST : ''
  const invalid = triggerBad || messagesBad || publicBad
  const STEPS = [
    { name: 'Trigger', short: 'Trigger' },
    only ? { name: 'Reply', short: 'Reply' } : { name: 'Messages', short: 'Messages' },
    {
      name: (comment && !only ? 'Public reply & ' : '') + (initial.enabled ? 'publish' : 'go live'),
      short: initial.enabled ? 'Publish' : 'Go live',
    },
  ]
  const last = step === STEPS.length - 1
  const judged = (i: number) => last || !!initial.id || been.includes(i)
  // Something typed wrong shows at once; something not filled in yet waits until they move on.
  const wrote = judged(1)
    ? messagesBad
    : rule.steps
      ? stepsProblem(rule.steps, r.reply, true)
      : r.reply.trim()
        ? messagesBad
        : ''
  const said = (judged(0) && triggerBad) || wrote || (judged(2) && publicBad) || ''
  // What each step still needs: a red dot on its tab.
  const needs = [(!any && !rule.keywords.length) || !!triggerBad, !!messagesBad, !!publicBad]
  const marked = [judged(0) && needs[0], !!wrote, judged(2) && needs[2]]
  // Move to a step: open it at its top, or hand over to `then` (which goes to a field).
  function go(i: number, then?: () => void) {
    const back = i < step
    const moved = i !== step
    flushSync(() => {
      setBeen([...been, step])
      setStep(i)
    })
    const pane = scroller.current?.querySelector<HTMLElement>(`[data-step="${i}"]`)
    if (pane && moved) {
      pane.classList.remove('enter', 'back')
      void pane.offsetWidth
      pane.classList.add('enter', ...(back ? ['back'] : []))
    }
    if (then) return then()
    scroller.current?.scrollTo({ top: 0 })
    pane?.focus({ preventScroll: true })
  }
  // A field the browser would refuse may sit on a hidden step: open that step first.
  function check(form: HTMLFormElement | null) {
    if (!form) return false
    const bad = form.querySelector<HTMLElement>('input:invalid, select:invalid, textarea:invalid')
    const at = bad?.closest<HTMLElement>('[data-step]')
    if (at?.hidden) go(Number(at.dataset.step), () => {})
    return form.reportValidity()
  }
  const plural = (n: number) => n + (n === 1 ? ' version' : ' versions')
  const messages = {
    label: 'Messages',
    // From what is saved, not the switches: a step the channel can't send is left out.
    parts: rule.steps
      ? [
          [
            rule.steps.open && 'Opening',
            rule.steps.gate && 'follow check',
            rule.steps.open?.more?.length ? rule.steps.open.more.length + 1 + ' replies' : 'reply',
          ]
            .filter(Boolean)
            .join(' → '),
          ...(rule.steps.gate?.remind || rule.steps.final.nudge ? ['follow-up'] : []),
        ]
      : ['One message'],
  }
  const summary = [
    {
      label: 'Trigger',
      // Each part on its own, so Hebrew keywords and an English post name keep their order.
      parts: [
        any ? (comment ? 'Any comment' : 'Any message') : rule.keywords.join(', ') || 'No words yet',
        ...(comment
          ? [r.media ? selected?.caption || 'One post' : triggerBad ? 'No post yet' : 'All posts']
          : []),
      ],
    },
    ...(only
      ? [
          {
            label: 'Reply',
            parts: ['Public only', plural(rule.public_replies.length)],
          },
        ]
      : [messages]),
    ...(comment && !only ? [{ label: 'Public reply', parts: [pub.on ? 'On' : 'Off'] }] : []),
    ...(rest ? [{ label: 'Other comments', parts: [others.on ? 'Public reply' : 'No reply'] }] : []),
  ]
  // An any-comment automation has no word to show: an ordinary comment instead.
  const sample = test || rule.keywords[0] || (any ? (comment ? 'איזה יופי של מקום' : 'היי') : '')
  // Nothing blocks saving any more: drop the marks from "Show me".
  useEffect(() => {
    if (invalid) return
    document.querySelectorAll('form.showErrors').forEach((f) => {
      f.classList.remove('showErrors')
      f.querySelectorAll('[data-bad]').forEach((e) => e.removeAttribute('data-bad'))
    })
  }, [invalid])
  const verdict = explain(rule, sample)
  const hit = verdict.matched && (comment || !command(sample))
  // What a comment without the keywords gets.
  const elsewhere = (body: string) =>
    !answersOthers(rule, body)
      ? undefined
      : isQuestion(body)
        ? { note: 'A question: left for you' }
        : { reply: rule.other_replies[0], note: 'Public reply only, no DM' }
  const editable = (x: Rule) =>
    JSON.stringify([
      x.name,
      x.channel,
      x.trigger,
      x.media,
      x.mode,
      !!x.endings,
      x.keywords,
      x.exclusions,
      x.reply,
      x.priority,
      // Saved steps come back with their keys reordered: compare them as the editor builds them.
      stepsOf(flowOf(x.steps), x.channel),
      x.trigger === 'comment' ? (x.public_replies ?? []) : [],
      x.other_replies ?? [],
    ])
  const dirty =
    editable(rule) !==
    editable({ ...initial, keywords: dedupe(initial.keywords), exclusions: dedupe(initial.exclusions) })
  const live = !!r.enabled
  // Closing the tab or reloading asks first too.
  useEffect(() => {
    if (!dirty) return
    const stay = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', stay)
    return () => window.removeEventListener('beforeunload', stay)
  }, [dirty])
  function leave() {
    if (!dirty || confirm('Discard unsaved changes?')) close()
  }
  type Next = 'stay' | 'publish' | 'live'
  function save(next: Next = 'stay') {
    const twice = next === 'stay' ? '' : clash(rule, ws.rules)
    if (next === 'live') {
      const parts = [
        'Go live with ' + (r.name || 'this automation') + '?',
        ask(rule, selected?.caption),
        twice,
      ]
      if (!confirm(parts.filter(Boolean).join('\n\n'))) return
    } else if (next === 'publish') {
      // A live one that would now answer other people, or in another way, says so, like going live does.
      const now = ws.rules.find((x) => x.id === rule.id)
      const others =
        now &&
        (now.trigger !== rule.trigger ||
          (now.media || '') !== (rule.media || '') ||
          (now.mode !== rule.mode && rule.mode !== 'exact') ||
          publicOnly(now) !== publicOnly(rule) ||
          (!now.other_replies?.length && rule.other_replies.length > 0))
      const parts = [others && ask(rule, selected?.caption), twice].filter(Boolean)
      if (parts.length && !confirm(['Publish these changes?', ...parts].join('\n\n'))) return
    }
    void run(
      async () => {
        if (!any && !rule.keywords.length)
          throw Error('Enter at least one keyword, or choose any comment.')
        if (![...rule.keywords, ...rule.exclusions].every((s) => normalize(s)))
          throw Error('Enter valid keywords.')
        const saved = await api<{ id: string; revision: string }>('save', { rule })
        // If the next step fails, a retry must update this saved rule, not insert another.
        patch(saved)
        if (next === 'publish') await api('publish', saved)
        if (next === 'live') await api('toggle', { ...saved, enabled: true })
        close()
      },
      next === 'publish'
        ? 'Changes published. The automation stayed live.'
        : next === 'live'
          ? 'Automation is live.'
          : live
            ? 'Draft saved. The live version keeps running until you publish.'
            : 'Automation saved. Go live when you’re ready.',
    )
  }
  function discard() {
    if (!confirm('Discard the draft? The live version stays as it is.')) return
    void run(async () => {
      await api('discard', { id: r.id, revision: r.revision })
      close()
    }, 'Draft discarded.')
  }
  return (
    <Dialog title={r.id ? 'Edit automation' : 'New automation'} onClose={leave} wide>
      <form
        // A marked field is fixed as soon as they type in it.
        onInput={(e) => (e.target as HTMLElement).removeAttribute('data-bad')}
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="editTop">
          <input
            className="nameField"
            aria-label="Automation name"
            // A saved one opens on its summary: no keyboard over it.
            autoFocus={!initial.id}
            required
            maxLength={80}
            dir="auto"
            value={r.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="Name this automation"
          />
          <nav className="stepBar" aria-label="Steps">
            {STEPS.map((s, i) => {
              const done = i < step && !needs[i]
              return (
                <Fragment key={s.name}>
                  {i > 0 && <span className="stepLine" />}
                  <button
                    type="button"
                    className={'stepTab' + (done ? ' done' : '')}
                    aria-current={i === step ? 'step' : undefined}
                    aria-label={s.name + (marked[i] ? ', needs a fix' : done ? ', done' : '')}
                    onClick={() => go(i)}
                  >
                    <b>{done ? <Check size={14} /> : i + 1}</b>
                    <span className="full">{s.name}</span>
                    <span className="brief">{s.short}</span>
                    {marked[i] && <i className="stepDot" />}
                  </button>
                </Fragment>
              )
            })}
          </nav>
        </div>
        <div className="builder" ref={scroller}>
          <div className="stack">
            {origin && (
              <p className="origin">
                {origin} Add the words to catch and your links, then save. It stays off until you switch
                it on.
              </p>
            )}
            <div
              className="stepPane"
              data-step={0}
              hidden={step !== 0}
              tabIndex={-1}
              role="group"
              aria-label="Trigger"
            >
              <section className="step">
                <h3>Choose a trigger</h3>
                <div className="pair">
                  <label>
                    Channel
                    <select
                      aria-label="Channel"
                      disabled={live}
                      title={live ? 'Turn the automation off to change its channel' : undefined}
                      value={r.channel}
                      onChange={(e) => {
                        // The post goes with the old choice: ask for it again.
                        place(false)
                        patch({
                          channel: e.target.value as Channel,
                          trigger: e.target.value === 'instagram' ? 'comment' : 'dm',
                          media: '',
                        })
                      }}
                    >
                      {channels.map((k) => (
                        <option key={k} value={k}>
                          {names[k]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    When someone
                    <select
                      aria-label="When someone"
                      value={r.trigger}
                      onChange={(e) => {
                        place(false)
                        patch({ trigger: e.target.value as Rule['trigger'], media: '' })
                      }}
                    >
                      {r.channel === 'instagram' && <option value="comment">Comments on a post</option>}
                      <option value="dm">Sends a DM</option>
                    </select>
                  </label>
                </div>
                {comment && (
                  <label>
                    Post or Reel
                    <select
                      aria-label="Post or Reel"
                      value={triggerBad ? 'none' : r.media}
                      onChange={(e) => {
                        place(true)
                        patch({ media: e.target.value })
                      }}
                    >
                      {triggerBad && (
                        <option value="none" disabled>
                          Choose a post
                        </option>
                      )}
                      <option value="">All posts and Reels</option>
                      {r.media && !items.some((i) => i.id === r.media) && (
                        <option value={r.media}>{r.media}</option>
                      )}
                      {items.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.date?.slice(0, 10)} · {i.caption || i.id}
                        </option>
                      ))}
                    </select>
                    <small>
                      {problem ||
                        (!ready
                          ? 'Connect Instagram to pick a specific post.'
                          : r.media
                            ? 'Only comments on the selected post will match.'
                            : triggerBad
                              ? 'Pick the post people will comment on. All posts is in the list too.'
                              : 'Comments on every post match, also posts you add later.')}
                    </small>
                  </label>
                )}
                {comment && ready && items.some((i) => i.thumbnail) && (
                  <div className="mediaStrip">
                    {items
                      .filter((i) => i.thumbnail)
                      .slice(0, 8)
                      .map((i) => (
                        <button
                          type="button"
                          key={i.id}
                          aria-pressed={r.media === i.id}
                          aria-label={'Choose ' + (i.caption || i.id)}
                          onClick={() => {
                            place(true)
                            patch({ media: i.id })
                          }}
                        >
                          <img
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            src={i.thumbnail}
                            onError={(e) => {
                              e.currentTarget.parentElement!.hidden = true
                            }}
                            alt=""
                          />
                        </button>
                      ))}
                  </div>
                )}
              </section>
              <section className="step">
                <h3>{comment ? 'Which comments' : 'Which messages'}</h3>
                <label>
                  Reply to
                  <select
                    aria-describedby={r.mode === 'any' ? 'any-hint' : undefined}
                    value={r.mode}
                    onChange={(e) => patch({ mode: e.target.value as Rule['mode'] })}
                  >
                    <option value="phrase">
                      {comment ? 'Comments with keywords' : 'Messages with keywords'}
                    </option>
                    <option value="any">{comment ? 'Any comment' : 'Any message'}</option>
                    <option value="exact">{comment ? 'Exact comment' : 'Exact message'}</option>
                  </select>
                  {any && (
                    <small id="any-hint">
                      {only
                        ? 'Keyword automations win over this one, also those for all posts.'
                        : `Keyword automations on the same ${comment ? 'post' : 'channel'} win over this one.`}
                    </small>
                  )}
                </label>
                {!any && (
                  <div className="kwGroup">
                    <Chips
                      label="Keywords"
                      values={keys}
                      change={setKeys}
                      required
                      placeholder="Type a word, press Enter"
                      empty="Add at least one keyword."
                      describedBy="keyword-hint"
                      current={r.mode === 'phrase' ? shown : undefined}
                      pick={show}
                    />
                    {r.mode === 'phrase' && keys.includes(shown) && (
                      <AlsoCatches rule={rule} kw={shown} />
                    )}
                    <small id="keyword-hint">
                      One word or phrase per chip. Hebrew prefixes count: <bdi>מדריך</bdi> also matches{' '}
                      <bdi>המדריך</bdi> and <bdi>למדריך</bdi>.
                    </small>
                  </div>
                )}
                {r.mode === 'phrase' && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!r.endings}
                      onChange={(e) => patch({ endings: e.target.checked })}
                    />
                    <span>
                      Also match other forms of the word: <bdi>יפה</bdi> also catches <bdi>יפים</bdi> and{' '}
                      <bdi>יפות</bdi>
                    </span>
                  </label>
                )}
                <details open={!!r.exclusions.length || r.priority !== 50}>
                  <summary>
                    <SlidersHorizontal size={15} />
                    Matching options
                  </summary>
                  <div className="pair">
                    <label>
                      Priority · highest wins
                      <input
                        required
                        type="number"
                        min={0}
                        max={100}
                        value={r.priority}
                        onChange={(e) => patch({ priority: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div className="kwGroup">
                    <Chips
                      label="Don’t reply when it has"
                      values={exclude}
                      change={setExclude}
                      tone="block"
                      placeholder="Optional, e.g. price"
                      empty={(comment ? 'A comment' : 'A message') + ' with any of these gets no reply.'}
                    />
                  </div>
                </details>
              </section>
            </div>
            <div
              className="stepPane"
              data-step={1}
              hidden={step !== 1}
              tabIndex={-1}
              role="group"
              aria-label={STEPS[1].name}
            >
              {comment && <ReplyKind only={only} set={setNoDm} />}
              {only ? (
                <OnlyPublicCard value={alone} set={setAlone} />
              ) : (
                <StepsEditor
                  flow={flow}
                  change={(d: Partial<Flow>) => setFlow({ ...flow, ...d })}
                  channel={r.channel}
                  reply={r.reply}
                  setReply={(reply) => patch({ reply })}
                  account={account}
                  comment={comment}
                />
              )}
            </div>
            <div
              className="stepPane"
              data-step={2}
              hidden={step !== 2}
              tabIndex={-1}
              role="group"
              aria-label={STEPS[2].name}
            >
              {comment && !only && <PublicReplyCard value={pub} set={setPub} />}
              {rest && <OtherCommentsCard value={others} set={setOthers} all={!r.media} />}
              <section className="step">
                <h3>{invalid || needs[0] ? 'Not ready yet' : 'Ready to go'}</h3>
                <dl className="summary">
                  {summary.map((x, i) => (
                    <div key={x.label}>
                      <dt>{x.label}</dt>
                      <dd>
                        {x.parts.map((t, j) => (
                          <Fragment key={j}>
                            {j > 0 && ' · '}
                            <bdi>{t}</bdi>
                          </Fragment>
                        ))}
                      </dd>
                      <button
                        type="button"
                        className="text"
                        aria-label={'Edit ' + x.label.toLowerCase()}
                        onClick={() => go(Math.min(i, 2))}
                      >
                        Edit
                      </button>
                    </div>
                  ))}
                </dl>
                {(hasDraft || r.id) && (
                  <div className="line manage">
                    {hasDraft && (
                      <button type="button" onClick={discard}>
                        Discard draft
                      </button>
                    )}
                    {r.id && !r.enabled && (
                      <button
                        type="button"
                        className="danger"
                        onClick={() => {
                          if (confirm('Delete this automation?'))
                            void run(async () => {
                              await api('delete', r)
                              close()
                            }, 'Automation deleted.')
                        }}
                      >
                        <Trash2 size={16} /> Delete
                      </button>
                    )}
                    {live && <small>To delete it, turn it off first.</small>}
                  </div>
                )}
              </section>
            </div>
          </div>
          <aside className="preview">
            <div className="testPanel stack">
              <div className="line">
                <CirclePlay size={19} />
                <h3>Live preview</h3>
              </div>
              <div className="panel simulator">
                <header>
                  <Icon channel={r.channel} />
                  <div className="grow">
                    <strong>{account?.label || names[r.channel]}</strong>
                    <small>
                      {comment
                        ? r.media
                          ? selected?.caption || 'Post ' + r.media
                          : triggerBad
                            ? 'No post chosen yet'
                            : 'All posts and Reels'
                        : 'Direct messages'}
                    </small>
                  </div>
                </header>
                <StepsPreview
                  flow={flow}
                  channel={r.channel}
                  reply={r.reply}
                  sample={sample}
                  hit={hit}
                  comment={comment}
                  publicReply={rule.public_replies[0]}
                  only={only}
                  other={elsewhere(sample)}
                  // On the last step, next to their switch: what two ordinary comments get.
                  examples={
                    last && !test
                      ? ['מלכים', 'כמה ימים זה לוקח?'].flatMap((body) => {
                          const got = elsewhere(body)
                          return got ? [{ body, ...got }] : []
                        })
                      : []
                  }
                />
              </div>
              <label>
                {comment ? 'Try a comment' : 'Try a message'}
                <input
                  aria-label="Test input"
                  placeholder={comment ? 'Type a comment' : 'Type a DM'}
                  dir="auto"
                  value={test}
                  onChange={(e) => setTest(e.target.value)}
                />
                <small aria-live="polite">
                  {sample
                    ? !comment && command(sample)
                      ? 'Inbox command takes priority'
                      : (elsewhere(sample)?.note ?? describe(verdict))
                    : 'Nothing is sent during a test.'}
                </small>
              </label>
              <p className="note">
                {only
                  ? 'One public reply per person and post. No DM is sent.'
                  : comment
                    ? 'One private reply per person and post. Further DMs require a response.'
                    : 'Only eligible inbound messages can trigger a reply. Handled or opted-out contacts stay paused.'}
              </p>
            </div>
          </aside>
        </div>
        <footer className="stepFoot">
          <span className={said ? 'error' : undefined} role={said ? 'alert' : undefined}>
            {said && (
              <>
                {said}{' '}
                <button
                  type="button"
                  className="text showMe"
                  aria-label="Show the problem"
                  onClick={(e) => {
                    const form = e.currentTarget.form
                    go(said === triggerBad ? 0 : said === wrote ? 1 : 2, () => showProblem(form, said))
                  }}
                >
                  Show me
                </button>
              </>
            )}
            {!said &&
              (!ready
                ? 'Connect ' + names[r.channel] + ' before going live.'
                : live
                  ? 'Live. Edits wait as a draft until you publish.'
                  : 'Off. Nothing is sent until it goes live.')}
          </span>
          {step > 0 && (
            <button type="button" className="stepBack" onClick={() => go(step - 1)}>
              ← {STEPS[step - 1].short}
            </button>
          )}
          <div className="stepNext">
            {last ? (
              <>
                {/* Keys: Next must never turn into this submit button under the same click. */}
                <button
                  key="save"
                  disabled={!!invalid}
                  onClick={(e) => {
                    if (!check(e.currentTarget.form)) e.preventDefault()
                  }}
                >
                  {live ? 'Save draft' : 'Save'}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!!invalid || !ready || (live && !dirty && !hasDraft)}
                  onClick={(e) => {
                    if (!check(e.currentTarget.form)) return
                    save(live ? 'publish' : 'live')
                  }}
                >
                  {live ? 'Publish changes' : 'Go live'}
                </button>
              </>
            ) : (
              <button key="next" type="button" className="primary" onClick={() => go(step + 1)}>
                Next: {STEPS[step + 1].short} →
              </button>
            )}
          </div>
        </footer>
      </form>
    </Dialog>
  )
}
function draft(channel: Channel): Rule {
  return { ...fresh, channel, trigger: channel === 'instagram' ? 'comment' : 'dm' }
}
export default function Rules({
  ws,
  run,
  setup,
  starter,
  editing,
  refresh,
}: {
  ws: Workspace
  run: Task
  setup: (c: Channel) => void
  starter?: Channel
  // The automation to open, by id.
  editing?: string
  refresh: () => void
}) {
  const [edit, set] = useState<Rule | null>(starter ? draft(starter) : null)
  // The template picker, open on this template ('' for the first); and where the editor's rule came from.
  const [picking, pickFrom] = useState<string | null>(null)
  const [origin, setOrigin] = useState('')
  const open = (r: Rule | null, from = '') => {
    setOrigin(from)
    set(r)
  }
  // Opened for a change, with what was not published yet.
  const change = (r: Workspace['rules'][number]) => open(r.draft ? { ...r, ...r.draft } : r)
  const [stats, showStats] = useState<Rule | null>(null)
  // The automation whose panel is open.
  const [looking, look] = useState('')
  const looked = ws.rules.find((r) => r.id === looking)
  const photos = usePhotos(ws)
  const many = new Set(ws.rules.map((r) => r.channel)).size > 1
  const latest = useRef(ws.rules)
  latest.current = ws.rules
  function toggle(r: Workspace['rules'][number]) {
    if (!r.enabled && !connected.some((c) => c.channel === r.channel)) return setup(r.channel)
    if (
      !r.enabled &&
      !confirm(['Turn on ' + r.name + '?', ask(r), clash(r, ws.rules)].filter(Boolean).join('\n\n'))
    )
      return
    const set = (enabled: boolean) => async () => {
      // Every change gives it a new revision.
      const revision = latest.current.find((x) => x.id === r.id)?.revision ?? r.revision
      await api('toggle', { id: r.id, revision, enabled })
    }
    if (r.enabled)
      void run(
        set(false),
        'Turned off. It answers nobody until you turn it on.',
        () => void run(set(true), 'Automation is on.'),
      )
    else void run(set(true), 'Automation is on.')
  }
  useEffect(() => {
    const r = editing && ws.rules.find((x) => x.id === editing)
    if (r) change(r)
  }, [editing])
  const overview = useOverview(ws.rules)
  const numbers = (id: string) =>
    overview && (overview[id] ?? { id, commented: 0, dm: 0, replied: 0, clicked: 0 })
  const [search, find] = useState('')
  const [filter, select] = useState('')
  const list = ws.rules.filter(
    (r) =>
      (!filter || r.channel === filter) &&
      [r.name, ...r.keywords].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const connected = ws.connections.filter((c) => usable(c))
  const preferred = connected.some((c) => c.channel === 'instagram')
    ? 'instagram'
    : (connected[0]?.channel ?? 'instagram')
  const defaultChannel = (filter as Channel) || preferred
  return (
    <div className="stack">
      <div className="line spread pageTop">
        <h1>Automations</h1>
        <div className="line">
          <button className="icon wideOnly" aria-label="Refresh" onClick={refresh}>
            <RefreshCw size={18} />
          </button>
          <button
            className={connected.length ? 'primary' : ''}
            aria-label="New automation"
            onClick={() => pickFrom('')}
          >
            <Plus size={18} />
            New
          </button>
        </div>
      </div>
      {!connected.length && (
        <div className="callout">
          <div>
            <strong>Connect your first account</strong>
            <p>You can draft a reply now and enable it once your account is connected.</p>
          </div>
          <button className="primary" onClick={() => setup('instagram')}>
            Set up channels <ArrowRight size={16} />
          </button>
        </div>
      )}
      {!ws.rules.length && (
        <>
          <h2>Start from a template</h2>
          <div className="templates">
            {TEMPLATES.map((t) => (
              <button className="panel" key={t.id} onClick={() => pickFrom(t.id)}>
                <span className="grow">
                  <strong>{t.title}</strong>
                  <small>{t.about}</small>
                </span>
                <ChevronRight size={17} />
              </button>
            ))}
          </div>
        </>
      )}
      {(ws.rules.length > 6 || many) && (
        <div className="line toolbar">
          <div className="search">
            <Search size={17} />
            <input
              type="search"
              dir="auto"
              aria-label="Search automations"
              placeholder="Name or word"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
          </div>
          {many && (
            <select aria-label="Filter channel" value={filter} onChange={(e) => select(e.target.value)}>
              <option value="">All channels</option>
              {channels.map((c) => (
                <option key={c} value={c}>
                  {names[c]}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {!list.length ? (
        <Empty
          icon={<Workflow />}
          title={ws.rules.length ? 'No matching automations' : 'No saved automations'}
        >
          <p>
            {ws.rules.length
              ? 'Try another search or channel.'
              : 'Save a draft to test and enable it here.'}
          </p>
        </Empty>
      ) : (
        [true, false].map((on) => {
          const rows = list.filter((r) => !!r.enabled === on)
          return (
            !!rows.length && (
              <section key={String(on)} className="autoList">
                <h2>{on ? 'On, last 30 days' : 'Off'}</h2>
                {rows.map((r) => (
                  <RuleRow
                    key={r.id}
                    rule={r}
                    o={numbers(r.id)}
                    photo={photos[r.media]}
                    open={() => look(r.id)}
                    edit={() => change(r)}
                    toggle={() => toggle(r)}
                  />
                ))}
              </section>
            )
          )
        })
      )}
      {looked && (
        <RuleSheet
          rule={looked}
          o={numbers(looked.id)}
          photo={photos[looked.media]}
          close={() => look('')}
          edit={() => {
            look('')
            change(looked)
          }}
          stats={() => {
            look('')
            showStats(looked)
          }}
          copy={() => {
            look('')
            open(copyOf(looked), 'Copied from “' + looked.name + '”.')
          }}
          remove={() => {
            if (!confirm('Delete this automation?')) return
            look('')
            void run(async () => {
              await api('delete', { id: looked.id, revision: looked.revision })
            }, 'Automation deleted.')
          }}
        />
      )}
      {stats && <StatsDialog rule={stats} close={() => showStats(null)} />}
      {picking !== null && (
        <TemplatePicker
          rules={ws.rules}
          dm={defaultChannel}
          instagram={connected.some((c) => c.channel === 'instagram')}
          first={picking}
          close={() => pickFrom(null)}
          scratch={() => {
            pickFrom(null)
            open(draft(defaultChannel))
          }}
          start={(r, from) => {
            pickFrom(null)
            open(r, from)
          }}
        />
      )}
      {edit && (
        <Editor
          initial={edit}
          origin={edit.id ? undefined : origin}
          hasDraft={!!ws.rules.find((x) => x.id === edit.id)?.draft}
          run={run}
          close={() => open(null)}
          ws={ws}
        />
      )}
    </div>
  )
}

// A few words the chosen keyword also catches, each checked with the real matcher.
function AlsoCatches({ rule, kw }: { rule: Rule; kw: string }) {
  const words = alsoCatches(rule, kw)
  if (!words.length) return null
  return (
    <div className="kwAlso">
      <span>
        <b dir="auto">{kw}</b> also catches
      </span>
      <div>
        {words.map((w) => (
          <i key={w} dir="auto">
            {w}
          </i>
        ))}
      </div>
    </div>
  )
}
