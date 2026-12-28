import { useId } from 'react'
import { X } from 'lucide-react'
import { Switch } from './Steps'
import { SavedReplies } from './SavedReplies'

// What the editor holds: the switch and every version, so turning it off and on keeps them.
export type Public = { on: boolean; texts: string[] }
export const PUBLIC_MAX = 300
export const PUBLIC_VERSIONS = 20
export const PUBLIC_DEFAULTS = ['אצלך בפרטי 🏞️', 'בדרך אלייך 🫡', 'אצלך בהודעות 🇮🇱', 'שלחנו לך בפרטי 💙']
// For an automation without a DM: none of these may promise one.
export const ONLY_DEFAULTS = ['תודה שכתבת לנו 💙', 'כיף שאתם איתנו 🙏', 'נתראה בשטח 🏞️']
// For comments that asked for nothing: a thank you, never a DM.
export const OTHER_DEFAULTS = ['תודה רבה 💙', 'איזה כיף שאתם פה 🏞️', 'תודה, נתראה בשביל 🥾']
const length = (s: string) => [...s].length
export function publicOf(saved: string[] | undefined, defaults = PUBLIC_DEFAULTS): Public {
  return saved?.length ? { on: true, texts: [...saved] } : { on: false, texts: [...defaults] }
}
// What is saved: the written versions, or none when it is off.
export const publicReplies = (p: Public, comment: boolean) =>
  comment && p.on ? p.texts.map((t) => t.trim()).filter(Boolean) : []
export function publicProblem(p: Public, comment: boolean, only = false) {
  if (!comment || !p.on) return ''
  if (!publicReplies(p, comment).length)
    return only ? 'Write a public reply.' : 'Write a public reply, or turn it off.'
  if (p.texts.some((t) => length(t.trim()) > PUBLIC_MAX))
    return 'Public replies: up to ' + PUBLIC_MAX + ' characters.'
  return ''
}
export function otherProblem(p: Public, asked: boolean) {
  if (!asked || !p.on) return ''
  if (!publicReplies(p, asked).length) return 'Write a reply for other comments, or turn it off.'
  if (p.texts.some((t) => length(t.trim()) > PUBLIC_MAX))
    return 'Replies to other comments: up to ' + PUBLIC_MAX + ' characters.'
  return ''
}
// The versions themselves: write, remove, add, or pick a saved one.
function Versions({
  value,
  set,
  name = 'Public reply',
}: {
  value: Public
  set: (p: Public) => void
  name?: string
}) {
  const id = useId()
  const edit = (i: number, text: string) =>
    set({ ...value, texts: value.texts.map((t, j) => (j === i ? text : t)) })
  return (
    <>
      {value.texts.map((t, i) => (
        <div className="versionRow" key={i}>
          <textarea
            rows={1}
            dir="auto"
            aria-label={name + ' ' + (i + 1)}
            aria-describedby={id + i}
            placeholder="Write a public reply"
            value={t}
            onChange={(e) => edit(i, e.target.value)}
          />
          <small id={id + i} className={length(t) > PUBLIC_MAX ? 'error' : ''}>
            {length(t)} / {PUBLIC_MAX}
          </small>
          {value.texts.length > 1 && (
            <button
              type="button"
              className="icon"
              aria-label={'Remove ' + name.toLowerCase() + ' ' + (i + 1)}
              onClick={() => set({ ...value, texts: value.texts.filter((_, j) => j !== i) })}
            >
              <X size={16} />
            </button>
          )}
        </div>
      ))}
      <div className="savedRow">
        {value.texts.length < PUBLIC_VERSIONS ? (
          <button
            type="button"
            className="text"
            aria-label={name === 'Public reply' ? undefined : '+ Add a version: ' + name.toLowerCase()}
            onClick={() => set({ ...value, texts: [...value.texts, ''] })}
          >
            + Add a version
          </button>
        ) : (
          <small>Up to {PUBLIC_VERSIONS} versions.</small>
        )}
        <SavedReplies
          texts={value.texts}
          set={(texts) => set({ ...value, texts })}
          versions={PUBLIC_VERSIONS}
          fits={(t) => length(t) <= PUBLIC_MAX}
        />
      </div>
    </>
  )
}
// "Reply publicly too": under their comment, next to the DM.
export function PublicReplyCard({ value, set }: { value: Public; set: (p: Public) => void }) {
  return (
    <section className="step">
      <div className="partRow">
        <div>
          <h3>Reply publicly too</h3>
          <small>Under their comment, next to the DM. Each comment gets one version at random.</small>
        </div>
        <Switch
          on={value.on}
          label="Reply publicly too"
          toggle={() => set({ ...value, on: !value.on })}
        />
      </div>
      {value.on && (
        <div className="links">
          <Versions value={value} set={set} />
          <p className="note">
            Only with the DM: not on a repeat comment or for someone who opted out. It goes out once the
            DM is accepted. Up to 750 an hour; if Instagram slows them down, they pause on their own and
            DMs keep going.
          </p>
        </div>
      )}
    </section>
  )
}
// "Reply to other comments too": the ones without the keywords, in the same automation.
export function OtherCommentsCard({
  value,
  set,
  all,
}: {
  value: Public
  set: (p: Public) => void
  // The automation answers every post.
  all: boolean
}) {
  return (
    <section className="step">
      <div className="partRow">
        <div>
          <h3>Reply to other comments too</h3>
          <small>Comments without your keywords. A public reply only, no DM.</small>
        </div>
        <Switch
          on={value.on}
          label="Reply to other comments too"
          toggle={() => set({ ...value, on: !value.on })}
        />
      </div>
      {value.on && (
        <div className="links">
          <Versions value={value} set={set} name="Reply to other comments" />
          <p className="note">
            One public reply per person on {all ? 'each' : 'this'} post. Comments with a question mark
            are left for you to answer: they show in Activity.
            {all &&
              ' Posts with an automation of their own go by that one. Recovery won’t list people who got this reply.'}
          </p>
        </div>
      )}
    </section>
  )
}
// What a comment gets: a DM, or only a reply under it.
export function ReplyKind({ only, set }: { only: boolean; set: (only: boolean) => void }) {
  const option = (value: boolean, name: string, about: string) => (
    <label className="kind">
      <input type="radio" name="reply-kind" checked={only === value} onChange={() => set(value)} />
      <span>
        <b>{name}</b>
        <small>{about}</small>
      </span>
    </label>
  )
  return (
    <section className="step">
      <h3 id="reply-kind">What do they get?</h3>
      <div className="kinds" role="radiogroup" aria-labelledby="reply-kind">
        {option(false, 'A DM', 'With your link or message. A public reply is optional.')}
        {option(true, 'Only a public reply', 'Under their comment. No DM is sent.')}
      </div>
    </section>
  )
}
export function OnlyPublicCard({ value, set }: { value: Public; set: (p: Public) => void }) {
  return (
    <section className="step">
      <h3>Public reply</h3>
      <small>Each comment gets one version at random.</small>
      <div className="links">
        <Versions value={value} set={set} />
        <p className="note">
          One reply per person on each post. Keyword automations go first: a comment one of them catches
          gets its DM, not a reply to any comment. Up to 750 an hour; if Instagram slows them down, they
          pause on their own.
        </p>
      </div>
    </section>
  )
}
