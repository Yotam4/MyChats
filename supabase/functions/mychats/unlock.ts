import type { GateLanguage, Inbound, QuickReply, Rule } from './engine.ts'
import { instagramHandle } from './providers.ts'

export type PromptStage = 'open' | 'follow' | 'unknown'
export const profileUrl = 'https://www.instagram.com/' + instagramHandle + '/'

// Null URL keeps existing free-form messages intact. Only a title selects
// the button template. A plain destination is part of the same text DM.
export type FinalMessage = Pick<Rule, 'reply' | 'unlock_url' | 'unlock_title'>
export function finalText({ reply, unlock_url: url, unlock_title: title }: FinalMessage) {
  return url && title == null ? reply + '\n' + url : reply
}
export function finalIssue(message: FinalMessage, he = false) {
  const { reply, unlock_url: url, unlock_title: title } = message
  if (url == null && title == null) return
  const parsed = url && URL.parse(url)
  if (
    !url ||
    !parsed ||
    !/^https:\/\/[^/?#]/i.test(url) ||
    url.length > 2048 ||
    parsed.username ||
    parsed.password ||
    /[\s\\\p{Cc}\p{Cf}]/u.test(url)
  )
    return he
      ? 'יש להזין כתובת HTTPS מלאה ללא פרטי התחברות.'
      : 'Enter a full HTTPS URL without credentials.'
  if (title != null) {
    if (!title.trim() || [...title].length > 20 || /[\p{Cc}\p{Cf}]/u.test(title))
      return he
        ? 'יש להזין כותרת של עד 20 תווים בשורה אחת.'
        : 'Enter a single-line button label of 1–20 characters.'
    if ([...reply].length > 640)
      return he ? 'הודעה עם כפתור מוגבלת ל־640 תווים.' : 'Keep the button message within 640 characters.'
  }
  if (new TextEncoder().encode(finalText(message)).length > 1000)
    return he
      ? 'יש לקצר את ההודעה והקישור ל־1,000 בתים יחד.'
      : 'Keep the entire message within 1,000 bytes.'
}

// Shared by the simulator and outbox. The configured reward is deliberately
// not an argument here. A code is valid for just one prompt in one thread.
export function promptFor(language: GateLanguage, stage: PromptStage, nonce: string) {
  const he = language === 'he'
  const opening = stage === 'open'
  const code = nonce.slice(0, 8).toUpperCase()
  const verb = opening ? (he ? 'כן' : 'YES') : he ? 'בדיקה' : 'CHECK'
  const typed = verb + ' ' + code
  const button: QuickReply = {
    content_type: 'text',
    title: opening
      ? he
        ? 'כן, שלחו לי'
        : 'Yes, send it'
      : he
        ? 'עקבתי, בדקו שוב'
        : 'I followed, recheck',
    payload: 'mc:follow:1:' + stage + ':' + nonce,
  }
  const intro = {
    open: he
      ? 'הפרטים שמורים לעוקבים שלנו. לבדוק אם אתם עוקבים ולשלוח לכם אותם?'
      : 'These details are for followers. Can we check your follow status and send them to you?',
    follow: he
      ? 'כדי לקבל את הפרטים, עקבו אחרי \u200e@' +
        instagramHandle +
        ' ואז בקשו בדיקה נוספת.\n' +
        profileUrl
      : 'Follow @' + instagramHandle + ' to get the details, then ask us to check again.\n' + profileUrl,
    unknown: he
      ? 'לא הצלחנו לאמת אם אתם עוקבים. אפשר לבקש בדיקה נוספת.'
      : 'We couldn’t verify whether you follow us. You can ask us to check again.',
  }[stage]
  const text = intro + '\n' + (he ? 'אפשר להשיב עם הקוד הבא' : 'Reply with this code') + '\n' + typed
  return { text, button, typed }
}

// Only an exact text response or the actual quick_reply envelope may resolve
// a prompt. A button title, ordinary keyword, link or postback is insufficient.
export function gateResponse(event: Inbound) {
  if (event.kind !== 'dm' || event.channel !== 'instagram') return
  const typed = event.body.trim().toUpperCase()
  const textCode = /^(?:YES|CHECK|כן|בדיקה) ([0-9A-F]{8})$/.exec(typed)?.[1]
  if (event.quickReply === undefined) {
    if (textCode) return { code: textCode.toLowerCase(), typed }
    return
  }
  const payload = event.quickReply ?? ''
  if (!payload.startsWith('mc:follow:') && !textCode) return
  const code = /^mc:follow:1:(?:open|follow|unknown):([0-9a-f]{8})-/.exec(payload)?.[1]
  return { code, payload }
}
