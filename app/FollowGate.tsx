import { useState } from 'react'
import { LockKeyhole } from 'lucide-react'
import type { GateLanguage } from '../supabase/functions/mychats/engine'
import { promptFor } from '../supabase/functions/mychats/unlock'

export const hebrew = /^he\b/i.test(navigator.language)
export const gateTitle = hebrew ? 'שליחה לעוקבים בלבד' : 'Require a follow'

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

export function GatePreview({ language, reward }: { language: GateLanguage; reward: string }) {
  const [result, select] = useState<'follow' | 'unknown' | 'unlock'>('follow')
  const opening = promptFor(language, 'open', 'A27B50E1')
  const next = result === 'unlock' ? null : promptFor(language, result, '1B93F48A')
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
          {next?.text ?? (reward || (hebrew ? 'ההודעה הסופית' : 'Your final message'))}
        </div>
        {next && (
          <span className="quickExample" dir="auto">
            {next.button.title}
          </span>
        )}
      </div>
      <small>
        {hebrew
          ? 'הכפתורים להמחשה. במחשב אפשר להקליד את הקוד.'
          : 'Sample buttons. On desktop, type the code instead.'}
      </small>
    </div>
  )
}
