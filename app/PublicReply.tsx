import { X } from 'lucide-react'
import { Switch } from './Steps'
import { SavedReplies } from './SavedReplies'

// What the editor holds: the switch and every version, so turning it off and on keeps them.
export type Public = { on: boolean; texts: string[] }
export const PUBLIC_MAX = 300
export const PUBLIC_VERSIONS = 20
export const PUBLIC_DEFAULTS = ['אצלך בפרטי 🏞️', 'בדרך אלייך 🫡', 'אצלך בהודעות 🇮🇱', 'שלחנו לך בפרטי 💙']
const length = (s: string) => [...s].length
export function publicOf(saved: string[] | undefined): Public {
  return saved?.length ? { on: true, texts: [...saved] } : { on: false, texts: [...PUBLIC_DEFAULTS] }
}
// What is saved: the written versions, or none when it is off.
export const publicReplies = (p: Public, comment: boolean) =>
  comment && p.on ? p.texts.map((t) => t.trim()).filter(Boolean) : []
export function publicProblem(p: Public, comment: boolean) {
  if (!comment || !p.on) return ''
  if (!publicReplies(p, comment).length) return 'Write a public reply, or turn it off.'
  if (p.texts.some((t) => length(t.trim()) > PUBLIC_MAX))
    return 'Public replies: up to ' + PUBLIC_MAX + ' characters.'
  return ''
}
// "Reply publicly too": under their comment, next to the DM.
export function PublicReplyCard({ value, set }: { value: Public; set: (p: Public) => void }) {
  const edit = (i: number, text: string) =>
    set({ ...value, texts: value.texts.map((t, j) => (j === i ? text : t)) })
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
          {value.texts.map((t, i) => (
            <div className="versionRow" key={i}>
              <textarea
                rows={1}
                dir="auto"
                aria-label={'Public reply ' + (i + 1)}
                aria-describedby={'public-count-' + i}
                placeholder="Write a public reply"
                value={t}
                onChange={(e) => edit(i, e.target.value)}
              />
              <small id={'public-count-' + i} className={length(t) > PUBLIC_MAX ? 'error' : ''}>
                {length(t)} / {PUBLIC_MAX}
              </small>
              {value.texts.length > 1 && (
                <button
                  type="button"
                  className="icon"
                  aria-label={'Remove public reply ' + (i + 1)}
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
