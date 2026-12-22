import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, Check, Pencil, Plus, X } from 'lucide-react'
import { api } from './shared'

type List = { saved: { id: string; body: string }[]; suggested: string[] }
type Row = { id: string | null; body: string }

// "Saved replies" under a text box. With `versions` the box holds several texts and picking adds
// or removes one; without it, picking fills the single text. `fits` is the box's own length rule.
// `word`: only "Catch up on everything" fills in {word}; elsewhere it would be sent as written.
export function SavedReplies(props: {
  texts: string[]
  set: (texts: string[]) => void
  versions?: number
  fits?: (text: string) => boolean
  word?: boolean
}) {
  const { texts, set, versions } = props
  const [open, show] = useState(false)
  // A message that was written over, and what replaced it: undo until either changes.
  const [undo, setUndo] = useState<{ from: string; to: string } | null>(null)
  const undoable = !versions && !!undo && undo.to === texts[0]
  return (
    <div className="savedActions">
      <button type="button" className="text" onClick={() => show(true)}>
        <Bookmark size={16} /> Saved replies
      </button>
      {undoable && (
        <button
          type="button"
          className="text"
          onClick={() => {
            set([undo.from])
            setUndo(null)
          }}
        >
          Undo
        </button>
      )}
      {open && (
        <Sheet
          {...props}
          set={(next) => {
            if (!versions)
              setUndo(texts[0].trim() && texts[0] !== next[0] ? { from: texts[0], to: next[0] } : null)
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
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
    }
  }, [])
  // A button that went away (saved, deleted, cancelled) must not drop the focus behind the list.
  const last = useRef('')
  useEffect(() => {
    const sheet = box.current
    if (!sheet?.open || sheet.contains(document.activeElement)) return
    const back = sheet.querySelector<HTMLElement>('[data-edit="' + last.current + '"]')
    ;(back ?? sheet).focus({ preventScroll: !back })
  })

  const mine = texts.map((t) => t.trim())
  const fresh = [...new Set(mine)].filter((t) => t && list && !list.saved.some((s) => s.body === t))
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
            aria-label="Edit saved reply"
            value={editing.body}
            onChange={(e) => edit({ id: editing.id, body: e.target.value })}
          />
          <small>Automations that already use it stay as they are.</small>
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
                disabled={busy || !editing.body.trim()}
                onClick={async () => {
                  if (await ask('saved-edit', { id: r.id, text: editing.body })) edit(null)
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
            setDeleted('')
            if (r.id) {
              last.current = r.id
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
      onClick={(e) => e.target === box.current && box.current?.close()}
    >
      <div className="savedHead">
        <h2>Saved replies</h2>
        <button type="button" className="icon" aria-label="Close" onClick={() => box.current?.close()}>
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
          <button type="button" className="primary" onClick={() => box.current?.close()}>
            Done
          </button>
        </div>
      )}
    </dialog>,
    document.body,
  )
}
