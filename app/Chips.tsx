import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { explain, normalize, type Rule } from '../supabase/functions/mychats/engine'

// Commas (also the Arabic one) and new lines split what is typed or pasted into chips.
const SEP = /[,،\n]/
export const splitWords = (s: string) =>
  s
    .split(SEP)
    .map((x) => x.trim())
    .filter(Boolean)
// Two chips are the same when the matcher reads them the same (case, marks, spacing).
const same = (a: string, b: string) => normalize(a) === normalize(b)
// The server's limits (index.ts): 50 words of up to 80 characters.
const MAX_CHIPS = 50
const MAX_LENGTH = 80
// Saved rules from the comma field may hold a word twice: keep the first.
export const dedupe = (list: string[]) => list.filter((k, i) => list.findIndex((x) => same(x, k)) === i)

// Words a keyword also catches, each one checked with the real matcher: shown, not explained.
export function alsoCatches(rule: Rule, kw: string) {
  const words = kw.trim().split(/\s+/)
  const last = words.at(-1) ?? ''
  const head = words.slice(0, -1).join(' ')
  const put = (w: string) => (head ? head + ' ' : '') + w
  const out: string[] = []
  if (/^[\u05d0-\u05ea]/.test(last)) {
    // One ו/י reads as two, and two as one.
    if (/([וי])\1/.test(last)) out.push(put(last.replace(/([וי])\1/, '$1')))
    else if (/.[וי]./.test(last)) out.push(put(last.replace(/(?<=.)([וי])(?=.)/, '$1$1')))
    if (words.length === 1) out.push('ה' + last, 'ל' + last)
    const regular = (w: string) =>
      w.replace(/[ךםןףץ]$/, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' })[c]!)
    // יפה ↔ יפים, יפות; a bare word shows only its plain plural (קורס → קורסים), never a guess.
    if (/(ה|ים|ות)$/.test(last)) {
      const core = regular(last.replace(/(ה|ים|ות)$/, ''))
      out.push(put(core + 'ים'), put(core + 'ות'), put(core + 'ה'))
    } else out.push(put(regular(last) + 'ים'))
  } else if (/^\p{L}+$/u.test(last)) {
    out.push(put(last.endsWith('s') ? last.slice(0, -1) : last + 's'))
    if (/[^aeiou]y$/.test(last)) out.push(put(last.slice(0, -1) + 'ies'))
  }
  const test: Rule = { ...rule, mode: 'phrase', keywords: [kw], exclusions: [] }
  return [...new Set(out)].filter((w) => !same(w, kw) && explain(test, w).matched).slice(0, 4)
}

// A chip box: each word or phrase is a chip; Enter, a comma or leaving the field adds what was typed.
export function Chips({
  label,
  values,
  change,
  placeholder,
  empty,
  required,
  tone,
  describedBy,
  current,
  pick,
}: {
  label: string
  values: string[]
  change: (v: string[]) => void
  placeholder: string
  empty: string
  required?: boolean
  tone?: 'block'
  describedBy?: string
  current?: string
  pick?: (k: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  // A keyboard still composing a word (an IME, Android's word suggestions) owns Enter and commas.
  const composing = useRef(false)
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  // Backspace on an empty field marks the last chip; a second press removes it.
  const [marked, mark] = useState(false)
  const [lit, light] = useState('')
  const [said, setSaid] = useState('')
  // The same words twice in a row are read again: they alternate with an invisible mark.
  const say = (t: string) => setSaid((old) => (old.endsWith('\u200b') ? t : t + '\u200b'))
  function add(raw: string) {
    const next = [...values]
    let added = ''
    let dup = ''
    let problem = ''
    for (const p of splitWords(raw)) {
      if (!normalize(p)) continue
      const there = next.find((k) => same(k, p))
      if (there) dup ||= there
      else if (p.length > MAX_LENGTH) problem ||= 'Keep each one to ' + MAX_LENGTH + ' characters.'
      else if (next.length >= MAX_CHIPS) problem ||= 'Up to ' + MAX_CHIPS + ' here.'
      else next.push((added = p))
    }
    setText('')
    mark(false)
    const message = problem || (dup ? '“' + dup + '” is already there.' : '')
    setNote(message)
    if (message) say(message)
    if (dup) {
      // Light up the chip that is already there.
      light('')
      requestAnimationFrame(() => light(dup))
    }
    if (!added) return
    change(next)
    pick?.(added)
    if (!message) say('Added ' + added)
  }
  function remove(at: number) {
    const k = values[at]
    change(values.filter((_, i) => i !== at))
    mark(false)
    setNote('')
    say('Removed ' + k)
    input.current?.focus()
  }
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && text) {
      // Clears what was typed; the editor itself closes on the next Escape.
      e.stopPropagation()
      e.nativeEvent.stopImmediatePropagation()
      setText('')
      setNote('')
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (text.trim()) add(text)
    } else if (e.key === 'Backspace' && !text && values.length) {
      const last = values.at(-1)!
      if (marked) remove(values.length - 1)
      else {
        mark(true)
        say('Press Backspace again to remove ' + last)
      }
    } else if (marked) mark(false)
  }
  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const t = e.clipboardData.getData('text')
    if (!SEP.test(t)) return
    e.preventDefault()
    // The paste goes where the cursor is, in place of any selected text.
    const el = e.currentTarget
    add(text.slice(0, el.selectionStart ?? text.length) + t + text.slice(el.selectionEnd ?? text.length))
  }
  const hint = note || (values.length ? '' : empty)
  return (
    <div className="chipField">
      <label className="kwLabel" htmlFor={id}>
        {label}
      </label>
      <div
        className={'chipBox' + (tone ? ' ' + tone : '')}
        onClick={(e) => {
          if (e.target === e.currentTarget) input.current?.focus()
        }}
      >
        <ul aria-label={label + ': added'}>
          {values.map((k, i) => (
            <li
              key={k}
              className="kwChip"
              data-marked={marked && i === values.length - 1 ? '' : undefined}
              data-lit={lit === k ? '' : undefined}
              data-current={current === k ? '' : undefined}
              onAnimationEnd={() => lit === k && light('')}
            >
              {pick ? (
                <button
                  type="button"
                  className="kwText"
                  dir="auto"
                  aria-pressed={current === undefined ? undefined : current === k}
                  onClick={() => pick(k)}
                >
                  {k}
                </button>
              ) : (
                <span className="kwText" dir="auto">
                  {k}
                </span>
              )}
              <button type="button" className="kwX" aria-label={'Remove ' + k} onClick={() => remove(i)}>
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <div className="kwTyping">
          <input
            ref={input}
            id={id}
            aria-describedby={[describedBy, hint && id + '-hint'].filter(Boolean).join(' ') || undefined}
            maxLength={MAX_LENGTH}
            required={required && !values.length}
            title={required ? 'Add at least one keyword.' : undefined}
            dir="auto"
            enterKeyHint="done"
            value={text}
            placeholder={values.length ? 'Add another' : placeholder}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={(e) => {
              composing.current = false
              const v = e.currentTarget.value
              if (SEP.test(v)) add(v)
            }}
            onChange={(e) => {
              const v = e.target.value
              // A comma (typed or filled in) finishes a chip, once the keyboard has finished the word.
              if (SEP.test(v) && !composing.current) add(v)
              else {
                setText(v)
                if (note) setNote('')
              }
            }}
            onKeyDown={key}
            onPaste={paste}
            // Typed but not added: leaving the field keeps it as a chip, so nothing is lost on save.
            // Switching to another app or window is not leaving it.
            onBlur={() => {
              if (text.trim() && document.hasFocus()) add(text)
            }}
          />
          {text.trim() && (
            <button
              type="button"
              className="kwAdd"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(text)}
            >
              + Add
            </button>
          )}
        </div>
      </div>
      {hint && (
        <small id={id + '-hint'} className={note ? 'kwNote bad' : 'kwNote'}>
          {hint}
        </small>
      )}
      <span className="srOnly" aria-live="polite">
        {said}
      </span>
    </div>
  )
}
