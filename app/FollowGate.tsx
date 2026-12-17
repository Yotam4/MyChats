import { useState } from 'react'
import { ExternalLink, LockKeyhole } from 'lucide-react'
import type { GateLanguage, Rule } from '../supabase/functions/mychats/engine'
import {
  defaultPrompt,
  replyAfterCheck,
  promptIssue,
  promptFor,
  type FinalMessage,
} from '../supabase/functions/mychats/unlock'
import type { Workspace } from './shared'

export const hebrew = /^he\b/i.test(navigator.language)
export const gateTitle = hebrew ? 'שליחה לעוקבים בלבד' : 'Require a follow'

const direction = hebrew ? 'rtl' : 'ltr'
const labels = hebrew
  ? { A: 'כבר עוקבים', B: 'בקשה לעקוב', C: 'התחילו לעקוב', D: 'עדיין לא עוקבים' }
  : {
      A: 'Already follows',
      B: 'Ask to follow',
      C: 'Followed after the request',
      D: 'Still not following',
    }

type Branch = keyof typeof labels
function BranchCard({ branch, children }: { branch: Branch; children: React.ReactNode }) {
  return (
    <section className="gateCard" aria-label={labels[branch]}>
      <h3>
        <b dir="ltr">{branch}</b>
        {labels[branch]}
      </h3>
      {children}
    </section>
  )
}

function Reuse({
  source,
  value,
  original,
  change,
}: {
  source: 'A' | 'B'
  value: string | null | undefined
  original: string
  change: (text: string | null) => void
}) {
  const [draft, remember] = useState(value)
  const label =
    source === 'A'
      ? hebrew
        ? 'שימוש חוזר בהודעה A'
        : 'Reuse message A'
      : hebrew
        ? 'שימוש חוזר בבקשה B'
        : 'Reuse request B'
  return (
    <label className="reuse">
      <input
        type="checkbox"
        checked={value == null}
        onChange={(e) => {
          if (e.target.checked) remember(value)
          change(e.target.checked ? null : (draft ?? original))
        }}
      />
      {label}
    </label>
  )
}

export function FollowCopy({
  lang,
  rule,
  change,
  available,
  issue,
  bytes,
}: {
  lang: GateLanguage
  rule: Rule
  change: (r: Partial<Rule>) => void
  available: boolean
  issue?: string
  bytes: number
}) {
  const prompt = rule.follow_prompt ?? defaultPrompt(lang)
  const promptLabel = hebrew ? 'בקשה למי שעדיין לא עוקב' : 'Non-follower prompt'
  const after = rule.after_follow_reply
  const again = rule.still_not_following_prompt
  const afterLabel = hebrew ? 'הודעה אחרי שהתחילו לעקוב' : 'Message after following'
  const againLabel = hebrew ? 'בקשה חוזרת לעקוב' : 'Repeat follow request'
  return (
    <div className="followCopy" dir={direction} lang={hebrew ? 'he' : 'en'}>
      <div className="gateStep">
        {hebrew ? 'אחרי תשובה להודעת הפתיחה' : 'After they reply to the opening DM'}
      </div>
      <BranchCard branch="A">
        <label>
          {hebrew ? 'הודעה אחרי אימות המעקב' : 'Message after verification'}
          <textarea
            aria-label="Private reply"
            required
            rows={3}
            dir="auto"
            placeholder={hebrew ? 'כתבו מה לשלוח לעוקבים' : 'Write the message to send'}
            value={rule.reply}
            onChange={(e) => change({ reply: e.target.value })}
          />
          <span className="line spread wrap">
            <small dir="ltr" className={bytes > 1000 ? 'error' : ''}>
              {bytes} / 1,000 UTF-8 bytes
            </small>
          </span>
        </label>
        <button
          type="button"
          className="link"
          onClick={() =>
            change({
              reply: lang === 'he' ? 'הנה המפה של אל המעיין! 🗺️' : 'Here’s the El Hamaayan map! 🗺️',
              unlock_url: rule.unlock_url ?? '',
              unlock_title: lang === 'he' ? 'לפתיחת המפה' : 'Open the map',
            })
          }
        >
          {hebrew ? 'דוגמת מפה' : 'Use map example'}
        </button>
        <FinalLinkSettings rule={rule} change={change} available={available} />
      </BranchCard>
      <BranchCard branch="B">
        <label>
          {promptLabel}
          <input
            required
            dir="auto"
            aria-label={promptLabel}
            value={prompt}
            onChange={(e) => change({ follow_prompt: e.target.value })}
            aria-invalid={!!promptIssue(rule, hebrew)}
          />
        </label>
        <small>
          {hebrew ? (
            <>
              נוסיף קישור אל <bdi>@ela.maayan</bdi> והוראות לבדיקה חוזרת. פתיחת הפרופיל לבדה לא מפעילה
              בדיקה.
            </>
          ) : (
            'We add the @ela.maayan profile link and recheck instructions. Visiting the profile alone does nothing.'
          )}
        </small>
        <button type="button" className="link" onClick={() => change({ follow_prompt: null })}>
          {hebrew ? 'איפוס הבקשה' : 'Reset prompt'}
        </button>
      </BranchCard>
      <div className="gateStep">
        {hebrew ? 'אחרי בקשה לבדיקה חוזרת' : 'After they ask to check again'}
      </div>
      <BranchCard branch="C">
        <Reuse
          source="A"
          value={after}
          original={rule.reply}
          change={(text) => change({ after_follow_reply: text })}
        />
        {after != null && (
          <label>
            {afterLabel}
            <textarea
              aria-label={afterLabel}
              rows={3}
              required
              dir="auto"
              value={after}
              onChange={(e) => change({ after_follow_reply: e.target.value })}
            />
          </label>
        )}
        <small>
          {hebrew
            ? 'הקישור וכותרת הכפתור משותפים להודעות A ו־C.'
            : 'A and C share the same link format, destination and button label.'}
        </small>
      </BranchCard>
      <BranchCard branch="D">
        <Reuse
          source="B"
          value={again}
          original={prompt}
          change={(text) => change({ still_not_following_prompt: text })}
        />
        {again != null && (
          <label>
            {againLabel}
            <input
              aria-label={againLabel}
              dir="auto"
              value={again}
              required
              aria-invalid={!!promptIssue(rule, hebrew, again)}
              onChange={(e) => change({ still_not_following_prompt: e.target.value })}
            />
          </label>
        )}
        <small>
          {hebrew
            ? 'נוסיף שוב את הפרופיל וקוד בדיקה חדש.'
            : 'Includes the profile link and a new recheck code.'}
        </small>
      </BranchCard>
      <small>
        {hebrew
          ? 'אם לא מתקבלת תשובה מאינסטגרם, נציע בדיקה נוספת בלי לחשוף את הקישור.'
          : 'If Instagram can’t verify a follow, we offer another check and keep the destination private.'}
      </small>
      {issue && (
        <small className="error" role="alert">
          {issue}
        </small>
      )}
    </div>
  )
}
export function GateSettings({
  value,
  change,
  available,
}: {
  value: GateLanguage | 'off'
  change: (value: GateLanguage | 'off') => void
  available: boolean
}) {
  const enabled = value !== 'off'
  return (
    <section className="gateSettings" dir={hebrew ? 'rtl' : 'ltr'} lang={hebrew ? 'he' : 'en'}>
      <div className="line spread">
        <b className="line">
          <LockKeyhole size={16} />
          {gateTitle}
        </b>
        <button
          type="button"
          className="switch"
          role="switch"
          aria-label={gateTitle}
          aria-checked={enabled}
          onClick={() => change(enabled ? 'off' : hebrew ? 'he' : 'en')}
        >
          <i />
        </button>
      </div>
      {enabled && (
        <>
          <small>
            {hebrew
              ? 'כולם יקבלו אותה הודעת פתיחה, גם עוקבים קיימים. נבדוק מעקב רק אחרי תשובה.'
              : 'Everyone gets the same opening DM, including existing followers. We check only after they reply.'}
          </small>
          <div className="line spread">
            <span>{hebrew ? 'שפת ההודעות' : 'Prompt language'}</span>
            <div className="gateChoices">
              <button type="button" aria-pressed={value === 'he'} onClick={() => change('he')}>
                עברית
              </button>
              <button type="button" aria-pressed={value === 'en'} onClick={() => change('en')}>
                English
              </button>
            </div>
          </div>
          {!available && (
            <small className="gateLock">
              {hebrew
                ? 'אפשר לשמור טיוטה. ההפעלה נעולה עד לאימות מול אינסטגרם.'
                : 'Draft only. Activation is locked until Instagram access is verified.'}
            </small>
          )}
        </>
      )}
    </section>
  )
}

export function gateLocked(r: Rule, ws: Workspace) {
  return (
    !!r.follow_gate &&
    r.follow_gate !== 'off' &&
    (!ws.followUnlock || (r.unlock_title != null && !ws.followWebsiteButton))
  )
}

function FinalLinkSettings({
  rule,
  change,
  available,
}: {
  rule: FinalMessage
  change: (value: Partial<FinalMessage>) => void
  available: boolean
}) {
  const mode = rule.unlock_title != null ? 'button' : rule.unlock_url != null ? 'url' : 'text'
  const format = hebrew ? 'אופן הצגת הקישור' : 'Link format'
  const label = hebrew ? 'כותרת הכפתור' : 'Button label'
  return (
    <div className="finalLink" dir={hebrew ? 'rtl' : 'ltr'} lang={hebrew ? 'he' : 'en'}>
      <label>
        {format}
        <select
          aria-label={format}
          value={mode}
          onChange={(e) =>
            change({
              unlock_url: e.target.value === 'text' ? null : (rule.unlock_url ?? ''),
              unlock_title: e.target.value === 'button' ? '' : null,
            })
          }
        >
          <option value="text">{hebrew ? 'טקסט בלבד' : 'Text only'}</option>
          <option value="url">{hebrew ? 'קישור גלוי' : 'Plain URL'}</option>
          <option value="button">{hebrew ? 'כפתור לאתר' : 'Website button'}</option>
        </select>
      </label>
      {mode !== 'text' && (
        <label>
          {hebrew ? 'כתובת האתר' : 'Website URL'}
          <input
            type="url"
            required
            dir="ltr"
            placeholder="https://…"
            maxLength={2048}
            value={rule.unlock_url ?? ''}
            onChange={(e) => change({ unlock_url: e.target.value })}
          />
        </label>
      )}
      {mode === 'button' && (
        <>
          <label>
            <span className="line spread">
              {label}
              <small dir="ltr">{[...(rule.unlock_title ?? '')].length} / 20</small>
            </span>
            <input
              required
              dir="auto"
              aria-label={label}
              placeholder={hebrew ? 'לפתיחת המפה' : 'Open the map'}
              value={rule.unlock_title ?? ''}
              onChange={(e) => change({ unlock_title: e.target.value })}
            />
          </label>
          <small>
            {hebrew
              ? 'אינסטגרם בדפדפן אינה מציגה כפתורי אתר. לקהל שמשתמש גם במחשב, בחרו קישור גלוי. לא יישלח קישור נוסף אוטומטית.'
              : 'Instagram on the web doesn’t show website buttons. Choose Plain URL for desktop readers. No second message is sent automatically.'}
          </small>
          {!available && (
            <small className="gateLock">
              {hebrew
                ? 'אפשר לשמור טיוטה. הפעלת הכפתור נעולה עד לבדיקתו בחשבון המחובר.'
                : 'Draft only. Button delivery is locked until tested on the connected account.'}
            </small>
          )}
        </>
      )}
      {mode === 'url' && (
        <small>
          {hebrew
            ? 'הקישור יופיע בשורה נפרדת באותה הודעה, גם במחשב.'
            : 'The URL appears on a new line in the same message, including on desktop.'}
        </small>
      )}
    </div>
  )
}

const paths = hebrew
  ? {
      open: 'הודעת פתיחה',
      A: 'עוקב',
      B: 'לא עוקב',
      C: 'התחיל לעקוב',
      D: 'עדיין לא עוקב',
      unknown: 'לא ניתן לאמת',
    }
  : {
      open: 'Opening DM',
      A: 'Follows',
      B: 'Not following',
      C: 'Now follows',
      D: 'Still not following',
      unknown: 'Unknown',
    }
type Path = keyof typeof paths

export function GatePreview({
  language,
  reward,
  openingButton,
}: {
  language: GateLanguage
  reward: FinalMessage
  openingButton: boolean
}) {
  const [path, select] = useState<Path>('open')
  const opening = promptFor(language, 'open', 'A27B50E1')
  const recheck = path === 'C' || path === 'D'
  const outcome = path === 'unknown' ? null : path === 'A' || path === 'C'
  const steps =
    path === 'open'
      ? []
      : [
          ...(recheck ? [replyAfterCheck(language, reward, false, false, '1B93F48A')] : []),
          replyAfterCheck(language, reward, outcome, recheck, recheck ? '8E12F35C' : '1B93F48A'),
        ]
  return (
    <div className="gatePreview">
      <div
        className="gateChoices gatePaths"
        dir={direction}
        role="group"
        aria-label={hebrew ? 'הדמיית שיחה' : 'Simulate a conversation'}
      >
        {(['open', 'unknown', 'A', 'B', 'C', 'D'] as const).map((state) => (
          <button
            type="button"
            key={state}
            aria-label={paths[state]}
            aria-pressed={path === state}
            onClick={() => select(state)}
          >
            {state !== 'open' && state !== 'unknown' && (
              <b dir="ltr">
                {state === 'C' || state === 'D' ? 'B → ' : ''}
                {state}
              </b>
            )}
            {paths[state]}
          </button>
        ))}
      </div>
      <small className="gateCaption" dir={direction}>
        {hebrew ? 'אותה הודעת פתיחה לכולם' : 'Everyone gets the same opening DM'}
      </small>
      <div className="gateOpening bubble sent" dir="auto">
        {opening.text}
      </div>
      {openingButton && (
        <span className="quickExample" dir="auto">
          {opening.button.title}
        </span>
      )}
      <div aria-live="polite" className="pathSteps">
        {steps.map((step, i) => (
          <div key={step.branch}>
            <small className="gateCaption" dir={direction}>
              {i === 0
                ? hebrew
                  ? 'אחרי תשובה'
                  : 'After their reply'
                : hebrew
                  ? 'אחרי בדיקה חוזרת'
                  : 'After their recheck'}
              {' · '}
              <bdi>{step.branch === 'unknown' ? paths.unknown : step.branch}</bdi>
            </small>
            <div className="bubble sent" dir="auto">
              {step.text || (hebrew ? 'ההודעה הסופית' : 'Your final message')}
            </div>
            {step.action &&
              ('payload' in step.action ? (
                <span className="quickExample" dir="auto">
                  {step.action.title}
                </span>
              ) : (
                <div className="websiteExample">
                  <ExternalLink size={15} aria-hidden />
                  <bdi>{step.action.title || (hebrew ? 'כותרת הכפתור' : 'Button label')}</bdi>
                </div>
              ))}
          </div>
        ))}
      </div>
      <small dir={direction}>
        {hebrew
          ? 'בדיקה מתחילה רק אחרי תשובה. במחשב אפשר להקליד את הקוד.'
          : 'Checks start only after a reply. On desktop, type the code.'}
      </small>
    </div>
  )
}
