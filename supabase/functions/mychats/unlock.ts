import type { GateLanguage, Inbound, MessageAction, QuickReply, Rule } from './engine.ts'
import { instagramHandle } from './providers.ts'

export type PromptStage = 'open' | 'follow' | 'unknown'
export const profileUrl = 'https://www.instagram.com/' + instagramHandle + '/'

// Null URL keeps existing free-form messages intact. Only a title selects
// the button template. A plain destination is part of the same text DM.
export type FinalMessage = Pick<
  Rule,
  | 'reply'
  | 'unlock_url'
  | 'unlock_title'
  | 'follow_prompt'
  | 'after_follow_reply'
  | 'still_not_following_prompt'
>
export function defaultPrompt(lang: GateLanguage) {
  return lang === 'he'
    ? 'כדי לקבל את הפרטים, נשאר רק לעקוב אחרינו.'
    : 'One more step to get the details. Please follow us.'
}
export function promptIssue(message: FinalMessage, he = false, custom = message.follow_prompt) {
  if (custom == null) return
  const text = custom.trim().normalize('NFKC')
  const finals = [message.reply, message.after_follow_reply].map((value) =>
    value?.trim().normalize('NFKC').toLowerCase(),
  )
  if (
    !text ||
    [...text].length > 160 ||
    new TextEncoder().encode(text).length > 600 ||
    /[\p{Cf}\p{Cc}@\/\\:。]|\.[\p{L}\p{N}]|\bwww\b/iu.test(text) ||
    finals.some(
      (final) =>
        final &&
        (text.toLowerCase() === final || (final.length >= 8 && text.toLowerCase().includes(final))),
    )
  )
    return he
      ? 'כתבו עד 160 תווים בשורה אחת, ללא כתובות, שמות משתמש או ההודעה הסופית.'
      : 'Use up to 160 characters on one line. Leave out links, handles and the final message.'
}
export function finalText({ reply, unlock_url: url, unlock_title: title }: FinalMessage) {
  return url && title == null ? reply + '\n' + url : reply
}
export function finalIssue(message: FinalMessage, he = false) {
  const issue = promptIssue(message, he) ?? promptIssue(message, he, message.still_not_following_prompt)
  if (issue) return issue
  if (message.after_follow_reply != null) {
    if (!message.after_follow_reply.trim())
      return he
        ? 'הוסיפו הודעה לאחר המעקב או השתמשו בהודעה A.'
        : 'Enter a message after following or reuse A.'
    const afterIssue = deliveryIssue({ ...message, reply: message.after_follow_reply }, he)
    if (afterIssue) return 'C · ' + afterIssue
  }
  return deliveryIssue(message, he)
}
function deliveryIssue(message: FinalMessage, he: boolean) {
  const { reply, unlock_url: url, unlock_title: title } = message
  if (url == null && title == null) {
    if (new TextEncoder().encode(reply).length > 1000)
      return he ? 'יש לקצר את ההודעה ל־1,000 בתים.' : 'Keep the message within 1,000 bytes.'
    return
  }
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
export function promptFor(
  language: GateLanguage,
  stage: PromptStage,
  nonce: string,
  custom?: string | null,
) {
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
      : stage === 'unknown'
        ? he
          ? 'בדקו שוב'
          : 'Check again'
        : he
          ? 'עקבתי, בדקו שוב'
          : 'I followed, recheck',
    payload: 'mc:follow:1:' + stage + ':' + nonce,
  }
  const intro = {
    open: he
      ? 'הפרטים שמורים לעוקבים שלנו. לבדוק אם אתם עוקבים ולשלוח לכם אותם?'
      : 'These details are for followers. Can we check your follow status and send them to you?',
    follow:
      (custom?.trim() || defaultPrompt(language)) +
      '\n' +
      (he
        ? 'עקבו אחרי \u200e@' + instagramHandle + ' ואז בחרו ״עקבתי, בדקו שוב״.'
        : 'Follow @' + instagramHandle + ' and choose “I followed, recheck”.') +
      '\n' +
      profileUrl,
    unknown: he
      ? 'לא הצלחנו לאמת אם אתם עוקבים. אפשר לבקש בדיקה נוספת.'
      : 'We couldn’t verify whether you follow us. You can ask us to check again.',
  }[stage]
  const text = intro + '\n' + (he ? 'אפשר להשיב עם הקוד הבא' : 'Reply with this code') + '\n' + typed
  return { text, button, typed }
}

export const checksPerMinute = 4
export const maxChecks = 8
type CheckedMessage = {
  branch: 'A' | 'B' | 'C' | 'D' | 'unknown'
  stage: 'unlock' | 'follow' | 'unknown'
  nonce: string | null
  text: string
  action?: MessageAction
}

// One renderer for the preview and outbox. "asked" is evidence of a prior
// accepted request to follow, never a cached answer to the profile GET.
export function replyAfterCheck(
  language: GateLanguage,
  rule: FinalMessage,
  follows: boolean | null,
  asked: boolean,
  nonce: string,
  limit?: 'wait' | 'end',
): CheckedMessage {
  if (follows === true) {
    const reply = asked ? (rule.after_follow_reply ?? rule.reply) : rule.reply
    return {
      branch: asked ? 'C' : 'A',
      stage: 'unlock',
      nonce: null,
      text: finalText({ ...rule, reply }),
      action:
        rule.unlock_title != null && rule.unlock_url
          ? { type: 'web_url', title: rule.unlock_title, url: rule.unlock_url }
          : undefined,
    }
  }
  const stage = follows === false ? 'follow' : 'unknown'
  const branch = follows === false ? (asked ? 'D' : 'B') : 'unknown'
  const custom = asked ? (rule.still_not_following_prompt ?? rule.follow_prompt) : rule.follow_prompt
  const he = language === 'he'
  if (limit === 'end')
    return {
      branch,
      stage,
      nonce: null,
      text: he
        ? 'הגענו למגבלת הבדיקות לבקשה הזו. אפשר לפנות אלינו בהודעה.'
        : 'This request has reached its check limit. You can message our team for help.',
    }
  const prompt = promptFor(language, stage, nonce, promptIssue(rule, he, custom) ? null : custom)
  const wait =
    limit === 'wait'
      ? he
        ? 'המתינו דקה לפני הבדיקה הבאה.\n'
        : 'Wait a minute before checking again.\n'
      : ''
  return { branch, stage, nonce, text: wait + prompt.text, action: prompt.button }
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
