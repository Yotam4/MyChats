import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, Check, Pencil, Plus, X } from 'lucide-react'
import { api } from './shared'

type List = { saved: { id: string; body: string }[]; suggested: string[] }
type Row = { id: string | null; body: string }
// The server's limit for one saved reply.
const tooLong = (t: string) => new TextEncoder().encode(t.trim()).length > 1000

// "Saved replies" under a text box. With `versions` the box holds several texts and picking adds
// or removes one; without it, picking fills the single text. `fits` is the box's own length rule.
// `word`: only "Catch up on everything" fills in {word}; elsewhere it would be sent as written.
export function SavedReplies(props: {
  texts: string[]
  set: (texts: string[]) => void
  versions?: number
  fits?: (text: string) => boolean
  word?: boolean
  // Next to a chat's field: a picture of a button, and no undo.
  icon?: boolean
}) {
  const { texts, set, versions, icon } = props
  const [open, show] = useState(false)
  // A message that was written over, and what replaced it: undo until either changes.
  const [undo, setUndo] = useState<{ from: string; to: string } | null>(null)
  const undoable = !versions && !!undo && undo.to === texts[0]
  const opener = useRef<HTMLButtonElement>(null)
  return (
    <div className="savedActions">
      <button
        ref={opener}
        type="button"
        className={icon ? 'icon' : 'text'}
        aria-label="Saved replies"
        onClick={() => show(true)}
      >
        <Bookmark size={icon ? 20 : 16} /> {!icon && 'Saved replies'}
      </button>
      {undoable && !icon && (
        <button
          type="button"
          className="text"
          onClick={() => {
            set([undo.from])
            setUndo(null)
            opener.current?.focus()
          }}
        >
          Undo
        </button>
      )}
      {open && (
        <Sheet
          {...props}
          set={(next) => {
            if (!versions && texts[0] !== next[0]) {
              // A second pick still undoes to what they wrote, not to the first pick.
              const from = undoable ? undo.from : texts[0]
              setUndo(from.trim() && from !== next[0] ? { from, to: next[0] } : null)
            }
            set(next)
          }}
          close={() => show(false)}
        />
      )}
    </div>
  )
}

function Sheet({
  texts,
  set,
  versions,
  fits,
  word,
  close,
}: {
  texts: string[]
  set: (texts: string[]) => void
  versions?: number
  fits?: (text: string) => boolean
  word?: boolean
  close: () => void
}) {
  const box = useRef<HTMLDialogElement>(null)
  const [list, setList] = useState<List | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [find, setFind] = useState('')
  const [editing, edit] = useState<{ id: string; body: string } | null>(null)
  const [deleted, setDeleted] = useState('')
  async function ask(action: string, body: unknown = {}) {
    setBusy(true)
    setError('')
    try {
      setList(await api<List>(action, body))
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to reach MyChats.')
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    // Native modal: it keeps focus inside, and sits above the editor's own dialog.
    box.current?.showModal()
    void ask('saved')
  }, [])
  // A button that went away (saved, deleted, cancelled) must not drop the focus behind the list.
  const last = useRef('')
  useEffect(() => {
    const sheet = box.current
    if (!sheet?.open || sheet.contains(document.activeElement)) return
    const back = sheet.querySelector<HTMLElement>('[data-edit="' + last.current + '"]')
    ;(back ?? sheet).focus({ preventScroll: !back })
  })

  const unsaved = !!editing && editing.body !== list?.saved.find((s) => s.id === editing.id)?.body
  // An edit on its way to the server: stay until it lands, so a refusal can be seen.
  const saving = useRef(false)
  const sure = () =>
    !saving.current && (!unsaved || window.confirm('Discard your edit to this saved reply?'))
  const leave = () => sure() && box.current?.close()
  // A click outside closes; a text selection dragged out of the sheet doesn't.
  const outside = useRef(false)

  const mine = texts.map((t) => t.trim())
  const fresh = [...new Set(mine)].filter(
    (t) => t && !tooLong(t) && list && !list.saved.some((s) => s.body === t),
  )
  // Why a text can't go in this box, if it can't.
  const misfit = (t: string) =>
    !word && t.includes('{word}')
      ? '{word} only works in Catch up on everything'
      : fits && !fits(t)
        ? 'Too long to use here'
        : ''
  const full = !!versions && mine.filter(Boolean).length >= versions
  const shown = (rows: Row[]) =>
    rows
      .filter((r) => r.body.toLowerCase().includes(find.trim().toLowerCase()))
      // The ones that don't fit here go last.
      .sort((a, b) => Number(!!misfit(a.body)) - Number(!!misfit(b.body)))
  const saved = shown(list?.saved ?? [])
  // What this box already says is offered by the save button, not listed again.
  const suggested = shown(
    (list?.suggested ?? []).filter((t) => !fresh.includes(t)).map((body) => ({ id: null, body })),
  )
  const total = (list?.saved.length ?? 0) + (list?.suggested.length ?? 0)

  function pick(r: Row) {
    if (!versions && !sure()) return
    const on = !!versions && mine.includes(r.body)
    // Its place in the list is only a convenience: a failed update changes nothing here.
    if (r.id && !on) void api('saved-used', { id: r.id }).catch(() => {})
    if (!versions) {
      set([r.body])
      return box.current?.close()
    }
    const rest = texts.filter((t) => t.trim() && !(on && t.trim() === r.body))
    const next = on ? rest : [...rest, r.body]
    set(next.length ? next : [''])
  }
  const row = (r: Row) => {
    if (r.id && editing?.id === r.id)
      return (
        <li key={r.id} className="savedEdit">
          <textarea
            autoFocus
            dir="auto"
            rows={3}
            readOnly={busy}
            aria-label="Edit saved reply"
            value={editing.body}
            onChange={(e) => edit({ id: editing.id, body: e.target.value })}
          />
          <small>
            {tooLong(editing.body)
              ? 'Too long to save. Shorten it a little.'
              : 'Automations that already use it stay as they are.'}
          </small>
          <div className="savedRow">
            <button
              type="button"
              className="text danger"
              disabled={busy}
              onClick={async () => {
                if (!(await ask('saved-delete', { id: r.id }))) return
                edit(null)
                setDeleted(r.body)
              }}
            >
              Delete
            </button>
            <div className="savedActions">
              <button type="button" className="text" onClick={() => edit(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !editing.body.trim() || tooLong(editing.body)}
                onClick={async () => {
                  saving.current = true
                  const done = await ask('saved-edit', { id: r.id, text: editing.body })
                  saving.current = false
                  if (done) edit(null)
                }}
              >
                Save
              </button>
            </div>
          </div>
        </li>
      )
    const on = !!versions && mine.includes(r.body)
    const why = misfit(r.body)
    const off = !on && (!!why || full)
    return (
      <li key={r.id ?? r.body} className="savedItem">
        <button
          type="button"
          className={'savedPick' + (versions ? ' many' : '')}
          aria-pressed={versions ? on : undefined}
          disabled={off}
          onClick={() => pick(r)}
        >
          {!!versions && (off ? <span /> : on ? <Check size={18} /> : <Plus size={18} />)}
          <span>
            <span className="savedText">{r.body}</span>
            {why && <small>{why}</small>}
          </span>
        </button>
        <button
          type="button"
          className="icon"
          data-edit={r.id ?? undefined}
          disabled={busy}
          aria-label={(r.id ? 'Edit' : 'Save') + ': ' + r.body.slice(0, 60)}
          onClick={() => {
            if (r.id && !sure()) return
            setDeleted('')
            last.current = r.id ?? ''
            if (r.id) {
              edit({ id: r.id, body: r.body })
            } else void ask('saved-add', { texts: [r.body] })
          }}
        >
          {r.id ? <Pencil size={17} /> : <Bookmark size={17} />}
        </button>
      </li>
    )
  }
  return createPortal(
    <dialog
      ref={box}
      className="savedSheet"
      aria-label="Saved replies"
      tabIndex={-1}
      onClose={(e) => {
        e.stopPropagation()
        close()
      }}
      onKeyDown={(e) => {
        // Not left to `cancel`: Chrome closes on a repeated Escape even when it is refused.
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        leave()
      }}
      onCancel={(e) => {
        if (!sure()) e.preventDefault()
      }}
      onPointerDown={(e) => (outside.current = e.target === box.current)}
      onClick={(e) => e.target === box.current && outside.current && leave()}
    >
      <div className="savedHead">
        <h2>Saved replies</h2>
        <button type="button" className="icon" aria-label="Close" onClick={leave}>
          <X size={20} />
        </button>
      </div>
      <div className="savedBody">
        {!list && !error && <p role="status">Loading…</p>}
        {saved.length + suggested.length > 0 && (
          <p>
            {!versions
              ? 'Tap a reply to use it as the message.'
              : full
                ? 'That’s all ' + versions + ' versions. Remove one to add another.'
                : 'Tap a reply to add it as a version.'}
          </p>
        )}
        {fresh.length > 0 && (
          <button
            type="button"
            className="savedAdd"
            disabled={busy}
            onClick={() => {
              setDeleted('')
              last.current = ''
              void ask('saved-add', { texts: fresh })
            }}
          >
            <Bookmark size={17} />
            <span>
              {fresh.length > 1 ? (
                'Save the ' + fresh.length + ' new replies you wrote'
              ) : (
                <>
                  Save “<bdi>{fresh[0]}</bdi>”
                </>
              )}
            </span>
          </button>
        )}
        {(total > 6 || find) && (
          <input
            type="search"
            dir="auto"
            placeholder="Search"
            aria-label="Search saved replies"
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        )}
        {saved.length > 0 && <ul>{saved.map(row)}</ul>}
        {suggested.length > 0 && (
          <section>
            <h3>From your automations</h3>
            <ul>{suggested.map(row)}</ul>
          </section>
        )}
        {list && !saved.length && !suggested.length && (
          <p className="savedEmpty">
            {total && find
              ? 'No reply matches.'
              : fresh.length
                ? 'Nothing else saved yet.'
                : 'Nothing saved yet. Write a reply, then save it here.'}
          </p>
        )}
      </div>
      {(error || deleted) && (
        <div className="savedNote">
          {error && (
            <p className="error" role="alert">
              {error}{' '}
              {!list && (
                <button type="button" className="link" onClick={() => void ask('saved')}>
                  Try again
                </button>
              )}
            </p>
          )}
          {deleted && (
            <p className="savedRow" role="status">
              Saved reply deleted.
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={async () => {
                  if (await ask('saved-add', { texts: [deleted] })) setDeleted('')
                }}
              >
                Undo
              </button>
            </p>
          )}
        </div>
      )}
      {!!versions && (
        <div className="savedFoot">
          <button type="button" className="primary" onClick={leave}>
            Done
          </button>
        </div>
      )}
    </dialog>,
    document.body,
  )
}
