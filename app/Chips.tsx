import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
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
    const core = last
      .replace(/(ה|ים|ות)$/, '')
      .replace(/[ךםןףץ]$/, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' })[c]!)
    out.push(put(core + 'ים'), put(core + 'ות'), put(core + 'ה'))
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
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  // Backspace on an empty field marks the last chip; a second press removes it.
  const [marked, mark] = useState(false)
  const [lit, light] = useState('')
  const [said, say] = useState('')
  function add(raw: string) {
    const next = [...values]
    let added = ''
    let dup = ''
    for (const p of splitWords(raw)) {
      if (!normalize(p)) continue
      const there = next.find((k) => same(k, p))
      if (there) dup ||= there
      else next.push((added = p))
    }
    setText('')
    mark(false)
    setNote(dup ? '“' + dup + '” is already there.' : '')
    if (dup) {
      // Light up the chip that is already there.
      light('')
      requestAnimationFrame(() => light(dup))
    }
    if (!added) return
    change(next)
    pick?.(added)
    say('Added ' + added)
  }
  function remove(k: string) {
    change(values.filter((x) => x !== k))
    mark(false)
    setNote('')
    say('Removed ' + k)
    input.current?.focus()
  }
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (text.trim()) add(text)
    } else if (e.key === 'Backspace' && !text && values.length) {
      const last = values.at(-1)!
      if (marked) remove(last)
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
    add(text + t)
  }
  const hint = note || (values.length ? '' : empty)
  return (
    <div className="chipField">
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
              aria-current={current === k ? 'true' : undefined}
            >
              {pick ? (
                <button type="button" className="kwText" dir="auto" onClick={() => pick(k)}>
                  {k}
                </button>
              ) : (
                <span className="kwText" dir="auto">
                  {k}
                </span>
              )}
              <button type="button" className="kwX" aria-label={'Remove ' + k} onClick={() => remove(k)}>
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <div className="kwTyping">
          <input
            ref={input}
            aria-label={label}
            aria-describedby={describedBy}
            required={required && !values.length}
            title={required ? 'Add at least one keyword.' : undefined}
            dir="auto"
            enterKeyHint="done"
            value={text}
            placeholder={values.length ? 'Add another' : placeholder}
            onChange={(e) => {
              const v = e.target.value
              // A comma (typed or filled in) finishes a chip.
              if (SEP.test(v)) add(v)
              else {
                setText(v)
                if (note) setNote('')
              }
            }}
            onKeyDown={key}
            onPaste={paste}
            // Typed but not added: leaving the field keeps it as a chip, so nothing is lost on save.
            onBlur={() => {
              if (text.trim()) add(text)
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
      {hint && <small className={note || required ? 'kwNote bad' : 'kwNote'}>{hint}</small>}
      <span className="srOnly" aria-live="polite">
        {said}
      </span>
    </div>
  )
}
