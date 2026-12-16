import { useState } from 'react'
import { ExternalLink, LockKeyhole } from 'lucide-react'
import type { GateLanguage, Rule } from '../supabase/functions/mychats/engine'
import {
  defaultPrompt,
  finalText,
  promptIssue,
  promptFor,
  type FinalMessage,
} from '../supabase/functions/mychats/unlock'
import type { Workspace } from './shared'

export const hebrew = /^he\b/i.test(navigator.language)
export const gateTitle = hebrew ? 'שליחה לעוקבים בלבד' : 'Require a follow'

export function FollowCopy({
  lang,
  rule,
  change,
}: {
  lang: GateLanguage
  rule: Rule
  change: (r: Partial<Rule>) => void
}) {
  const issue = promptIssue(rule, hebrew)
  const label = hebrew ? 'בקשה למי שעדיין לא עוקב' : 'Non-follower prompt'
  return (
    <div className="followCopy" dir={hebrew ? 'rtl' : 'ltr'}>
      <label>
        {label}
        <input
          dir="auto"
          aria-label={label}
          value={rule.follow_prompt ?? defaultPrompt(lang)}
          onChange={(e) => change({ follow_prompt: e.target.value })}
          aria-invalid={!!issue}
        />
      </label>
      {issue && (
        <small role="alert" className="error">
          {issue}
        </small>
      )}
      <small>
        {hebrew
          ? 'נוסיף את הפרופיל ואת הוראות הבדיקה. אם אי אפשר לאמת מעקב, הקישור נשאר חסוי.'
          : 'The profile and recheck instructions are added automatically. If verification fails, the link stays private.'}
      </small>
      <div className="line wrap">
        <button type="button" onClick={() => change({ follow_prompt: null })}>
          {hebrew ? 'איפוס הבקשה' : 'Reset prompt'}
        </button>
        <button
          type="button"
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
      </div>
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
              ? 'נבקש אישור בהודעה פרטית. ההודעה הסופית תישלח פעם אחת רק אחרי שאינסטגרם תאשר את המעקב.'
              : 'Ask for a reply first. Send the final message once, only after Instagram confirms the follow.'}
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

export function FinalLinkSettings({
  rule,
  change,
  available,
  issue,
}: {
  rule: FinalMessage
  change: (value: Partial<FinalMessage>) => void
  available: boolean
  issue?: string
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
      {issue && (
        <small className="error" aria-live="polite">
          {issue}
        </small>
      )}
    </div>
  )
}

export function GatePreview({ language, reward }: { language: GateLanguage; reward: FinalMessage }) {
  const [result, select] = useState<'follow' | 'unknown' | 'unlock'>('follow')
  const opening = promptFor(language, 'open', 'A27B50E1')
  const next =
    result === 'unlock'
      ? null
      : promptFor(language, result, '1B93F48A', promptIssue(reward) ? null : reward.follow_prompt)
  const labels = hebrew
    ? { follow: 'לא עוקב', unknown: 'לא ניתן לאמת', unlock: 'עוקב' }
    : { follow: 'Not following', unknown: 'Unknown', unlock: 'Follows' }
  return (
    <div className="gatePreview">
      <small>{hebrew ? 'הודעת פתיחה' : 'Opening DM'}</small>
      <div className="bubble sent" dir="auto">
        {opening.text}
      </div>
      <span className="quickExample" dir="auto">
        {opening.button.title}
      </span>
      <small>{hebrew ? 'מצב המעקב אחרי תשובה' : 'Follow status after a reply'}</small>
      <div className="gateChoices" dir={hebrew ? 'rtl' : 'ltr'}>
        {(['follow', 'unknown', 'unlock'] as const).map((state) => (
          <button
            type="button"
            key={state}
            onClick={() => select(state)}
            aria-pressed={result === state}
          >
            {labels[state]}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        <div className="bubble sent" dir="auto">
          {next?.text ?? (finalText(reward) || (hebrew ? 'ההודעה הסופית' : 'Your final message'))}
        </div>
        {!next && reward.unlock_title != null && (
          <div className="websiteExample">
            <ExternalLink size={15} aria-hidden />
            <bdi>{reward.unlock_title || (hebrew ? 'כותרת הכפתור' : 'Button label')}</bdi>
          </div>
        )}
        {next && (
          <span className="quickExample" dir="auto">
            {next.button.title}
          </span>
        )}
      </div>
      <small>
        {hebrew
          ? 'הכפתורים להמחשה. במחשב אפשר להשיב לבקשת האימות עם הקוד.'
          : 'Sample buttons. On desktop, type the code to request verification.'}
      </small>
    </div>
  )
}
