import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Copy } from 'lucide-react'
import { publicOnly, type Channel, type Rule } from '../supabase/functions/mychats/engine'
import { Dialog } from './shared'
import { PUBLIC_DEFAULTS } from './PublicReply'
import { flowOf, REMIND_TEXT, STARTERS, StepsPreview } from './Steps'

// A new automation starts from one of these, or from a copy of one of yours. Each is a whole
// automation: real messages (as ManyChat's templates have), and only the owner's own things
// left empty: the words to catch and the links. It opens in the editor, off, like any draft.
const base = {
  mode: 'phrase',
  priority: 50,
  keywords: [],
  exclusions: [],
  media: '',
  endings: true,
} satisfies Partial<Rule>
const link = () => [{ label: 'לקישור', url: '' }]
export type Template = {
  id: string
  title: string
  about: string
  steps: string[]
  // The word the preview's comment shows.
  sample: string
  popular?: boolean
  rule: (dm: Channel) => Rule
}
export const TEMPLATES: Template[] = [
  {
    id: 'link',
    title: 'Send a link from comments',
    about: 'Someone comments a word, they get your link in a DM.',
    steps: ['Comment', 'Link'],
    sample: 'מדריך',
    popular: true,
    rule: () => ({
      ...base,
      name: 'Send a link from comments',
      channel: 'instagram',
      trigger: 'comment',
      reply: 'היי, הנה הקישור. אם משהו לא עובד, כתבו לנו כאן',
      steps: { open: null, gate: null, final: { links: link(), nudge: null } },
      public_replies: [...PUBLIC_DEFAULTS],
    }),
  },
  {
    id: 'follow',
    title: 'Followers get the link',
    about: 'Ask them to follow first. Followers get the link right away.',
    steps: ['Comment', 'Opening', 'Follow check', 'Link'],
    sample: 'מדריך',
    rule: () => ({
      ...base,
      name: 'Followers get the link',
      channel: 'instagram',
      trigger: 'comment',
      reply: 'תודה שאתם עוקבים, הנה הקישור',
      steps: {
        open: { text: STARTERS.openText, button: STARTERS.openButton },
        gate: {
          text: STARTERS.followText,
          button: STARTERS.followButton,
          again: STARTERS.again,
          remind: { text: REMIND_TEXT, after: 60 },
        },
        final: { links: link(), nudge: null },
      },
      public_replies: [],
    }),
  },
  {
    id: 'pick',
    title: 'Let them pick',
    about: 'Up to 3 buttons, each sends its own link.',
    steps: ['Comment', 'Opening', '3 buttons', 'Their link'],
    sample: 'מעיינות',
    rule: () => ({
      ...base,
      name: 'Let them pick',
      channel: 'instagram',
      trigger: 'comment',
      reply: 'הנה המעיינות בצפון',
      steps: {
        open: {
          text: 'לאיזה אזור אתם יוצאים?',
          button: 'צפון',
          more: [
            { id: 1, button: 'מרכז', reply: 'הנה המעיינות במרכז', links: link() },
            { id: 2, button: 'דרום', reply: 'הנה המעיינות בדרום', links: link() },
          ],
          last: 2,
        },
        gate: null,
        final: { links: link(), nudge: null },
      },
      public_replies: [],
    }),
  },
  {
    id: 'dm',
    title: 'Answer a word in DMs',
    about: 'Someone sends a word in a DM, you answer with a reply and a link.',
    steps: ['DM', 'Reply'],
    sample: 'מחירים',
    rule: (dm) => ({
      ...base,
      name: 'Answer a word in DMs',
      channel: dm,
      trigger: 'dm',
      reply: 'היי, כל הפרטים בקישור. אם נשארה שאלה, כתבו לנו כאן',
      steps: { open: null, gate: null, final: { links: link(), nudge: null } },
      public_replies: [],
    }),
  },
]
// A copy of one of yours: every message, button, link and follow-up, off and new. Its words and
// post start empty, so it never competes with the original for the same comments.
// Up to `max` UTF-16 units (the server's count), never splitting an emoji in half.
function cut(text: string, max: number) {
  const chars = [...text]
  while (chars.join('').length > max) chars.pop()
  return chars.join('')
}
export function copyOf(r: Rule & { draft?: Partial<Rule> | null }): Rule {
  const from = { ...r, ...(r.draft ?? {}) }
  return {
    name: cut('Copy of ' + from.name, 80),
    channel: from.channel,
    trigger: from.trigger,
    mode: from.mode === 'any' ? 'phrase' : from.mode,
    endings: from.endings,
    priority: from.priority,
    keywords: [],
    exclusions: [...from.exclusions],
    media: '',
    reply: from.reply,
    steps: from.steps ? structuredClone(from.steps) : null,
    public_replies: [...(from.public_replies ?? [])],
    other_replies: [...(from.other_replies ?? [])],
  }
}
type Pick = { kind: 'template'; t: Template } | { kind: 'mine'; r: Rule & { id: string } }
export function TemplatePicker({
  rules,
  dm,
  instagram,
  first,
  close,
  start,
  scratch,
}: {
  rules: (Rule & { id: string; draft?: Partial<Rule> | null })[]
  // The channel a DM template uses: the one connected.
  dm: Channel
  // Whether Instagram is connected: the comment templates need it.
  instagram: boolean
  first?: string
  close: () => void
  // Open the editor with this automation; `from` says where it came from.
  start: (rule: Rule, from: string) => void
  scratch: () => void
}) {
  const [pick, setPick] = useState<Pick>({
    kind: 'template',
    t:
      TEMPLATES.find((t) => t.id === first) ??
      TEMPLATES.find((t) => t.id === (instagram ? 'link' : 'dm'))!,
  })
  // On a phone the list and the preview take turns. A card tapped on the empty list opens on it.
  const [showing, show] = useState(!!first)
  // What they see is the draft, if any: the copy is made from it.
  const mine = rules.map((r) => ({ ...r, ...(r.draft ?? {}), id: r.id }))
  const list = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // When one side hides the other (a phone), keep focus where they are: on the preview's
  // heading, or back on the card they chose.
  useEffect(() => {
    if (!list.current || !heading.current) return
    const listHidden = !list.current.getClientRects().length
    if (showing && listHidden) heading.current.focus()
    if (!showing) list.current.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }, [showing])
  const key = (p: Pick) => (p.kind === 'template' ? 't:' + p.t.id : 'm:' + p.r.id)
  const chosen = (p: Pick) => key(p) === key(pick)
  const choose = (p: Pick) => {
    setPick(p)
    show(true)
  }
  function use() {
    if (pick.kind === 'template')
      return start(pick.t.rule(dm), 'Started from the “' + pick.t.title + '” template.')
    start(copyOf(pick.r), 'Copied from “' + pick.r.name + '”.')
  }
  const rule = pick.kind === 'template' ? pick.t.rule(dm) : copyOf(pick.r)
  const comment = rule.trigger === 'comment'
  const summary = (r: Rule) => {
    if (publicOnly(r)) return 'public reply only'
    const s = r.steps
    const parts = [
      s?.open && 'Opening',
      s?.gate && 'follow check',
      s?.open?.more?.length
        ? s.open.more.length + 1 + ' replies'
        : s?.final.links.length
          ? 'link'
          : 'reply',
    ]
    return parts.filter(Boolean).join(' · ')
  }
  return (
    <Dialog title="New automation" onClose={close} wide>
      <div className={'picker' + (showing ? ' showing' : '')}>
        <div className="pickList" ref={list}>
          <button type="button" className="scratch" onClick={scratch}>
            Start from scratch
          </button>
          <h3>Templates</h3>
          {TEMPLATES.map((t) => (
            <button
              type="button"
              key={t.id}
              className="tplCard"
              aria-pressed={chosen({ kind: 'template', t })}
              onClick={() => choose({ kind: 'template', t })}
            >
              <span className="tplHead">
                <b>{t.title}</b>
                {!instagram && t.id !== 'dm' ? (
                  <span className="tplNeeds">Needs Instagram</span>
                ) : (
                  t.popular && <span className="tplPop">Most used</span>
                )}
              </span>
              <small>{t.about}</small>
              <span className="tplSteps">
                {t.steps.map((s, i) => (
                  <span key={s}>
                    {i > 0 && <i aria-hidden="true">›</i>}
                    <em>{s}</em>
                  </span>
                ))}
              </span>
            </button>
          ))}
          {mine.length > 0 && (
            <>
              <h3>Copy one of yours</h3>
              {mine.map((r) => (
                <button
                  type="button"
                  key={r.id}
                  className="tplMine"
                  aria-pressed={chosen({ kind: 'mine', r })}
                  onClick={() => choose({ kind: 'mine', r })}
                >
                  <span className="grow">
                    <b dir="auto">{r.name}</b>
                    <small>
                      <bdi>{r.keywords.join(', ') || (r.mode === 'any' ? 'Any' : '—')}</bdi> ·{' '}
                      {summary(r)}
                    </small>
                  </span>
                  <Copy size={16} aria-hidden="true" />
                </button>
              ))}
            </>
          )}
        </div>
        <div className="pickSide">
          <div className="pickPreview">
            <button type="button" className="pickBack" onClick={() => show(false)}>
              <ChevronLeft size={16} aria-hidden="true" /> All templates
            </button>
            {pick.kind === 'template' ? (
              <>
                <h3 tabIndex={-1} ref={heading}>
                  {pick.t.title}
                </h3>
                <p>{pick.t.about}</p>
              </>
            ) : (
              <>
                <h3 dir="auto" tabIndex={-1} ref={heading}>
                  {rule.name}
                </h3>
                <p>
                  {publicOnly(rule)
                    ? 'Same public replies, no DM.'
                    : 'Same messages, buttons, links and follow-ups.'}{' '}
                  Pick its post and words in the editor.
                </p>
              </>
            )}
            <StepsPreview
              key={key(pick)}
              flow={flowOf(rule.steps)}
              channel={rule.channel}
              reply={rule.reply}
              sample={pick.kind === 'template' ? pick.t.sample : pick.r.keywords[0] || 'היי'}
              hit
              comment={comment}
              publicReply={rule.public_replies?.[0]}
              only={publicOnly(rule)}
            />
            <p className="note">
              {pick.kind === 'template'
                ? 'Sample texts: you change every word in the editor. You fill in the words to catch and your links.'
                : 'You fill in the words to catch.'}
            </p>
          </div>
          <div className="pickFoot">
            <button type="button" className="primary" onClick={use}>
              {pick.kind === 'template' ? 'Use this template' : 'Copy this automation'}
            </button>
            <small>
              {pick.kind === 'template' && !instagram && pick.t.id !== 'dm'
                ? 'Connect Instagram in Channels to send this one. You can set it up now.'
                : 'Opens the editor. It stays off until you switch it on.'}
            </small>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
