import { useState } from 'react'
import { ChevronLeft, Copy } from 'lucide-react'
import type { Channel, Rule } from '../supabase/functions/mychats/engine'
import { Dialog } from './shared'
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
      reply: 'היי! הנה הקישור שביקשת 👇',
      steps: { open: null, gate: null, final: { links: link(), nudge: null } },
      public_replies: ['שלחנו לך הודעה 💌'],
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
      reply: 'תודה! הנה הקישור 👇',
      steps: {
        open: { text: 'היי! רוצה את הקישור? 👇', button: 'שלחו לי' },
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
      reply: 'הנה המעיינות בצפון 👇',
      steps: {
        open: {
          text: 'איזה אזור מעניין אותך?',
          button: 'צפון',
          more: [
            { id: 1, button: 'מרכז', reply: 'הנה המעיינות במרכז 👇', links: link() },
            { id: 2, button: 'דרום', reply: 'הנה המעיינות בדרום 👇', links: link() },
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
      reply: 'היי! כל המידע כאן 👇',
      steps: { open: null, gate: null, final: { links: link(), nudge: null } },
      public_replies: [],
    }),
  },
]
// A copy of one of yours: every message, button, link and follow-up, off and new. Its words and
// post start empty, so it never competes with the original for the same comments.
export function copyOf(r: Rule & { draft?: Partial<Rule> | null }): Rule {
  const from = { ...r, ...(r.draft ?? {}) }
  return {
    name: ('Copy of ' + from.name).slice(0, 80),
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
  }
}
type Pick = { kind: 'template'; t: Template } | { kind: 'mine'; r: Rule & { id: string } }
export function TemplatePicker({
  rules,
  dm,
  first,
  close,
  start,
  scratch,
}: {
  rules: (Rule & { id: string })[]
  // The channel a DM template uses: the one connected.
  dm: Channel
  first?: string
  close: () => void
  // Open the editor with this automation; `from` says where it came from.
  start: (rule: Rule, from: string) => void
  scratch: () => void
}) {
  const [pick, setPick] = useState<Pick>({
    kind: 'template',
    t: TEMPLATES.find((t) => t.id === first) ?? TEMPLATES[0],
  })
  // On a phone the list and the preview take turns.
  const [showing, show] = useState(false)
  const key = (p: Pick) => (p.kind === 'template' ? 't:' + p.t.id : 'm:' + p.r.id)
  const chosen = (p: Pick) => key(p) === key(pick)
  const choose = (p: Pick) => {
    setPick(p)
    show(true)
  }
  function use() {
    if (pick.kind === 'template')
      return start(pick.t.rule(dm), 'Started from the “' + pick.t.title + '” template.')
    start(copyOf(pick.r), 'Copied from ' + pick.r.name + '.')
  }
  const rule = pick.kind === 'template' ? pick.t.rule(dm) : copyOf(pick.r)
  const comment = rule.trigger === 'comment'
  const summary = (r: Rule) => {
    const s = r.steps
    const parts = [
      s?.open && 'Opening',
      s?.gate && 'follow check',
      s?.open?.more?.length ? s.open.more.length + 1 + ' replies' : 'link',
    ]
    return parts.filter(Boolean).join(' · ')
  }
  return (
    <Dialog title="New automation" onClose={close} wide>
      <div className={'picker' + (showing ? ' showing' : '')}>
        <div className="pickList">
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
                {t.popular && <span className="tplPop">Most used</span>}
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
          {rules.length > 0 && (
            <>
              <h3>Copy one of yours</h3>
              {rules.map((r) => (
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
                <h3>{pick.t.title}</h3>
                <p>{pick.t.about}</p>
              </>
            ) : (
              <>
                <h3 dir="auto">{'Copy of ' + pick.r.name}</h3>
                <p>
                  Same messages, buttons, links and follow-ups. Pick its post and words in the editor.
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
            <small>Opens the editor. It stays off until you switch it on.</small>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
