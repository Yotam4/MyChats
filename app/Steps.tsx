import { useEffect, useId, useState } from 'react'
import { TriangleAlert, ExternalLink, Timer, Trash2, Link2 } from 'lucide-react'
import {
  buttonWords,
  plainText,
  FOLLOW_UP_DELAYS,
  type Choice,
  type Channel,
  type Steps,
  type FollowUp,
} from '../supabase/functions/mychats/engine'
import type { Link } from './shared'
import { SavedReplies } from './SavedReplies'

// What the editor holds: switch states plus every text, so turning a step off and on
// again keeps what was written. `stepsOf` turns it into what is saved.
export type Flow = {
  open: boolean
  gate: boolean
  openText: string
  openButton: string
  followText: string
  followButton: string
  again: string
  links: { label: string; url: string }[]
  // "Give them a choice": more buttons on the opening message, each with its own reply.
  // Kept while switched off, like every other step.
  multi: boolean
  more: Choice[]
  // The highest choice id used so far: a new choice takes the next one.
  last: number
  // The two follow-ups: kept while switched off, so turning one back on brings its text back.
  remind: Later
  nudge: Later
}
export type Later = { on: boolean; after: number; text: string }
export const REMIND_TEXT = 'עדיין רוצים את הקישור? עקבו אחרינו, לחצו על הכפתור ונשלח אותו'
export const NUDGE_TEXT = 'שלחנו לכם קישור קודם. הנה הוא שוב, אם פספסתם'
export const DEFAULT_AFTER = 60
// The wait menu, in the words the editor shows.
export const delayLabel = (m: number) => (m < 60 ? m + ' min' : m / 60 + ' h')
const laterOf = (f: FollowUp | null | undefined, text: string): Later => ({
  on: !!f,
  after: f?.after ?? DEFAULT_AFTER,
  text: f?.text ?? text,
})
export function flowOf(steps: Steps | null | undefined): Flow {
  return {
    // An automation from before steps keeps working as one message: both switches off.
    open: !!steps?.open,
    gate: !!steps?.gate,
    openText: steps?.open?.text ?? '',
    openButton: steps?.open?.button ?? '',
    followText: steps?.gate?.text ?? '',
    followButton: steps?.gate?.button ?? '',
    again: steps?.gate?.again ?? '',
    links: steps?.final.links.map((l) => ({ ...l })) ?? [],
    multi: !!steps?.open?.more?.length,
    more: steps?.open?.more?.map((c) => ({ ...c, links: c.links.map((l) => ({ ...l })) })) ?? [],
    last: Math.max(steps?.open?.last ?? 0, ...(steps?.open?.more ?? []).map((c) => c.id)),
    remind: laterOf(steps?.gate?.remind, REMIND_TEXT),
    nudge: laterOf(steps?.final.nudge, NUDGE_TEXT),
  }
}
// Which steps a channel can run: TikTok has no buttons, and only Instagram shows who
// follows you. The editor keeps the rest, so switching back brings them back.
export function stepsFor(f: Flow, channel: Channel) {
  const gate = channel === 'instagram' && f.gate
  const open = channel !== 'tiktok' && (f.open || gate)
  return { gate, open, multi: open && f.multi }
}
// Starting text for a step switched on, as ManyChat does: real words, not grey hints that
// look filled in. Only empty fields get it, so switching off and on keeps what was written.
export const STARTERS = {
  openText: 'היי, לשלוח לכם את הקישור?',
  openButton: 'כן, שלחו לי',
  followText: 'את הקישור אנחנו שולחים לעוקבים שלנו. עקבו אחרינו ולחצו על הכפתור',
  followButton: 'עקבתי',
  again: 'אנחנו עוד לא רואים שעקבתם. לפעמים זה לוקח כמה שניות, נסו ללחוץ שוב',
}
export function startersFor(f: Flow, keys: (keyof typeof STARTERS)[]): Partial<Flow> {
  return Object.fromEntries(keys.filter((k) => !f[k].trim()).map((k) => [k, STARTERS[k]]))
}
const trim = (links: Flow['links']) => links.map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
// What each opening button sends, as saved: the first button, then the more choices.
export function choicesFor(f: Flow, channel: Channel, reply: string): Choice[] {
  const first = { id: 0, button: f.openButton.trim(), reply, links: trim(f.links) }
  if (!stepsFor(f, channel).multi) return [first]
  return [first, ...f.more.map((c) => ({ ...c, button: c.button.trim(), links: trim(c.links) }))]
}
// A new choice takes an id never used in this automation, so an old button in someone's inbox
// never gets the reply of a choice added later. Only after id 9 is a free one reused.
export function freeChoiceId(more: Choice[], last: number) {
  const top = Math.max(last, ...more.map((c) => c.id))
  if (top < 9) return top + 1
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].find((id) => !more.some((c) => c.id === id))!
}
// Which follow-ups can go out: a reminder needs the follow check, a nudge needs the opening
// (their tap is what lets us message them again) and a link to nudge about.
export function followUpsFor(f: Flow, channel: Channel) {
  const { gate, open } = stepsFor(f, channel)
  // A nudge carries the links of the reply they got: some reply needs links.
  const links = choicesFor(f, channel, '').some((c) => c.links.length > 0)
  return { remind: gate, nudge: open && links }
}
// TikTok has no buttons: only the links are kept, and they go into the text.
export function stepsOf(f: Flow, channel: Channel): Steps | null {
  const { gate, open, multi } = stepsFor(f, channel)
  const can = followUpsFor(f, channel)
  const links = trim(f.links)
  if (!open && !links.length) return null
  const later = (l: Later, ok: boolean) => (ok && l.on ? { text: l.text, after: l.after } : null)
  const more = multi ? choicesFor(f, channel, '').slice(1) : []
  // Saved even with choices off: ids stay unused by any later choice.
  const last = Math.max(f.last, ...f.more.map((c) => c.id))
  return {
    open: open
      ? {
          text: f.openText,
          button: f.openButton.trim(),
          ...(more.length ? { more } : {}),
          ...(last ? { last } : {}),
        }
      : null,
    gate: gate
      ? {
          text: f.followText,
          button: f.followButton.trim(),
          again: f.again,
          remind: later(f.remind, can.remind),
        }
      : null,
    final: { links, nudge: later(f.nudge, can.nudge) },
  }
}
const length = (s: string) => [...s].length
const bytes = (s: string) => new TextEncoder().encode(s).length
export const BUTTON_MAX = 20
export const MESSAGE_MAX = 640
// The 1,000-byte limit, counted the way each message goes out without buttons.
export function tooLong(steps: Steps | null, reply: string) {
  const withLinks = (text: string, links: Flow['links']) =>
    plainText({ text, buttons: links.map((l) => ({ title: l.label, url: l.url })) })
  const final = withLinks(reply, steps?.final.links ?? [])
  const tap = (text: string, titles: string[]) =>
    plainText({ text, buttons: titles.map((title) => ({ title, payload: '' })) })
  const more = steps?.open?.more ?? []
  const open = steps?.open ? tap(steps.open.text, [steps.open.button, ...more.map((c) => c.button)]) : ''
  const remind = steps?.gate?.remind ? tap(steps.gate.remind.text, [steps.gate.button]) : ''
  const nudge = steps?.final.nudge
    ? plainText({
        text: steps.final.nudge.text,
        buttons: steps.final.links.map((l) => ({ title: l.label, url: l.url })),
      })
    : ''
  // Each more choice: its reply with its links, and the nudge that carries them.
  const choices = more.map(
    (c) =>
      bytes(withLinks(c.reply, c.links)) > 1000 ||
      (!!steps?.final.nudge && bytes(withLinks(steps.final.nudge.text, c.links)) > 1000),
  )
  return {
    final: bytes(final) > 1000,
    open: bytes(open) > 1000,
    remind: bytes(remind) > 1000,
    nudge: bytes(nudge) > 1000,
    choices,
  }
}
// "maayan.app/map" as people type it: the https:// is added for them.
const fullLink = (typed: string) => {
  const url = typed.trim()
  return url && !/^[a-z][a-z\d+.-]*:/i.test(url) && /^[^\s/]+\.[^\s]+$/.test(url)
    ? 'https://' + url
    : url
}
// The server's rule for a link button.
const HTTPS = /^https:\/\/[^\s]+$/
// Why the server would refuse these steps, in words for the footer; '' when they're fine.
// `typed`: only what was typed wrong, not what is still empty.
export function problem(steps: Steps | null, reply: string, typed = false) {
  if (!steps) return ''
  const more = steps.open?.more ?? []
  const texts = [
    ...(steps.open ? [steps.open.text] : []),
    ...(steps.gate ? [steps.gate.text, steps.gate.again] : []),
    ...(steps.gate?.remind ? [steps.gate.remind.text] : []),
    ...(steps.final.nudge ? [steps.final.nudge.text] : []),
    reply,
    ...more.map((c) => c.reply),
  ]
  const links = [...steps.final.links, ...more.flatMap((c) => c.links)]
  const opening = steps.open ? [steps.open.button, ...more.map((c) => c.button)] : []
  const titles = [...opening, ...(steps.gate ? [steps.gate.button] : []), ...links.map((l) => l.label)]
  const long = tooLong(steps, reply)
  if (!typed && texts.some((t) => !t.trim())) return 'Write every message before saving.'
  if (!typed && titles.some((t) => !t.trim())) return 'Give every button a label.'
  if (!typed && links.some((l) => !HTTPS.test(l.url)))
    return 'Each link button needs a full https:// link.'
  // Someone may type a button instead of tapping it: each must name one choice.
  // With choices, "I followed" too: while they're asked to follow, any of these may be typed.
  const answers = [...opening, ...(more.length && steps.gate ? [steps.gate.button] : [])]
  const named = answers.map(buttonWords).filter(Boolean)
  if (new Set(named).size < named.length) return 'Give each button different words.'
  if (titles.some((t) => length(t) > BUTTON_MAX))
    return 'Button labels: up to ' + BUTTON_MAX + ' characters.'
  if (
    texts.some((t) => length(t) > MESSAGE_MAX || bytes(t) > 1000) ||
    Object.values(long).some((v) => v === true || (Array.isArray(v) && v.some(Boolean)))
  )
    return 'A message is too long to send. Shorten it.'
  return ''
}
function Count({ value, max, id }: { value: string; max: number; id: string }) {
  const n = length(value)
  // Hebrew and emoji take more than one byte: Instagram stops at 1,000.
  const heavy = bytes(value) > 1000
  return (
    <small id={id} className={n > max || heavy ? 'error' : ''}>
      {n} / {max}
      {heavy && n <= max ? ' · too long to send' : ''}
    </small>
  )
}
export function Switch({
  on,
  label,
  disabled,
  why,
  toggle,
}: {
  on: boolean
  label: string
  disabled?: boolean
  // The id of the text saying why it is off: the switch stays focusable so it is heard.
  why?: string
  toggle: () => void
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled && !why}
      aria-disabled={disabled && why ? true : undefined}
      aria-describedby={disabled ? why : undefined}
      onClick={() => {
        if (!disabled) toggle()
      }}
    >
      <i />
    </button>
  )
}
function Issue({ children }: { children: React.ReactNode }) {
  return (
    <p className="issue">
      <TriangleAlert size={16} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
// A follow-up hangs under the message it follows: a switch, the wait, and its own text.
function FollowUpCard({
  id,
  title,
  what,
  hint,
  why,
  allowed,
  value,
  set,
  note,
  long,
}: {
  id: string
  title: string
  what: string
  hint: string
  why: string
  allowed: boolean
  value: Later
  set: (v: Partial<Later>) => void
  note: string
  long: boolean
}) {
  const on = allowed && value.on
  return (
    <div className="follow" data-on={on}>
      <div className="partRow">
        <div>
          <strong>{title}</strong>
          {allowed && <small>{hint}</small>}
        </div>
        <Switch
          on={on}
          disabled={!allowed}
          why={id + '-why'}
          label={title}
          toggle={() => set({ on: !value.on })}
        />
      </div>
      {!allowed && (
        <p className="why" id={id + '-why'}>
          {why}
        </p>
      )}
      {on && (
        <>
          <div className="wait">
            <span>If they don’t {what}, wait</span>
            <span className="pill">
              <Timer size={15} aria-hidden="true" />
              <select
                aria-label={title + ': wait'}
                value={value.after}
                onChange={(e) => set({ after: Number(e.target.value) })}
              >
                {FOLLOW_UP_DELAYS.map((m) => (
                  <option key={m} value={m}>
                    {delayLabel(m)}
                  </option>
                ))}
              </select>
            </span>
            <span>then send:</span>
          </div>
          <textarea
            required
            rows={2}
            dir="auto"
            aria-label={title + ': text'}
            aria-describedby={id + '-count'}
            value={value.text}
            onChange={(e) => set({ text: e.target.value })}
          />
          <div className="count">
            <small>{note}</small>
            <Count id={id + '-count'} value={value.text} max={MESSAGE_MAX} />
          </div>
          {long && (
            <small className="error">
              With its buttons in the text this passes 1,000 bytes. Shorten it.
            </small>
          )}
        </>
      )}
    </div>
  )
}
// A message as one card: its text (children), then its link buttons as rows, up to 3.
// Each row reads like the button they will see, with its link on a slim line below.
function LinkList({
  links,
  set,
  name,
  long,
  children,
}: {
  links: Flow['links']
  set: (links: Flow['links']) => void
  // How each button is named for screen readers: "Button 1", "Reply 2 button 1".
  name: (i: number) => string
  long: boolean
  children: React.ReactNode
}) {
  const edit = (i: number, d: Partial<Flow['links'][number]>) =>
    set(links.map((l, j) => (j === i ? { ...l, ...d } : l)))
  const add = useId()
  return (
    <>
      <div className="msgEdit">
        {children}
        {links.map((l, i) => (
          <div className="linkBtn" key={i}>
            <input
              required
              dir="auto"
              aria-label={name(i) + ' label'}
              placeholder="Button title"
              value={l.label}
              onChange={(e) => edit(i, { label: e.target.value })}
            />
            <button
              type="button"
              className="del"
              aria-label={'Remove ' + name(i).toLowerCase()}
              onClick={() => {
                set(links.filter((_, j) => j !== i))
                // The row and its button are gone: keep keyboard focus nearby.
                requestAnimationFrame(() => document.getElementById(add)?.focus())
              }}
            >
              <Trash2 size={17} aria-hidden="true" />
            </button>
            <div className="linkUrl">
              <Link2 size={14} aria-hidden="true" />
              <input
                required
                type="url"
                pattern="https://\S+"
                title="A full https:// link"
                aria-label={name(i) + ' link'}
                placeholder="https://"
                value={l.url}
                onChange={(e) => edit(i, { url: e.target.value })}
                onBlur={(e) => {
                  const url = fullLink(e.target.value)
                  if (url !== l.url) edit(i, { url })
                }}
              />
            </div>
          </div>
        ))}
        {links.length < 3 ? (
          <button
            type="button"
            id={add}
            className="addRow"
            onClick={() => set([...links, { label: '', url: '' }])}
          >
            + Add a link button
          </button>
        ) : (
          <p className="limit">Instagram allows 3 buttons on a message.</p>
        )}
      </div>
      {links.some((l) => length(l.label) > BUTTON_MAX) && (
        <small className="error">Button labels: up to {BUTTON_MAX} characters.</small>
      )}
      {long && links.length > 0 && (
        <small className="error">With the links in the text this passes 1,000 bytes. Shorten it.</small>
      )}
    </>
  )
}
const recently = (at: string | null | undefined) => !!at && Date.now() - Date.parse(at) < 7 * 86400000
// "They will get" and "Then they get": the automation's messages.
export function StepsEditor({
  flow,
  change,
  channel,
  reply,
  setReply,
  account,
  comment,
}: {
  flow: Flow
  change: (f: Partial<Flow>) => void
  channel: Channel
  reply: string
  setReply: (v: string) => void
  account?: Link
  comment: boolean
}) {
  const tiktok = channel === 'tiktok'
  const { gate, open } = stepsFor(flow, channel)
  const steps = stepsOf(flow, channel)
  const can = followUpsFor(flow, channel)
  const long = tooLong(steps, reply)
  const buttons = !!steps
  const replyBytes = bytes(reply)
  const reconnect =
    open &&
    account?.connected &&
    !String(account.fields ?? '')
      .split(',')
      .includes('messaging_postbacks')
  const { multi } = stepsFor(flow, channel)
  const setChoice = (id: number, d: Partial<Choice>) =>
    change({ more: flow.more.map((c) => (c.id === id ? { ...c, ...d } : c)) })
  const add = (more: Choice[]) => {
    const id = freeChoiceId(more, flow.last)
    return { more: [...more, { id, button: '', reply: '', links: [] }], last: Math.max(flow.last, id) }
  }
  const addChoice = () => change(add(flow.more))
  // Turning choices on offers a second button right away; off keeps them for later.
  const toggleMulti = () =>
    change(flow.multi ? { multi: false } : { multi: true, ...(flow.more.length ? {} : add([])) })
  return (
    <>
      {reconnect && (
        <Issue>
          <b>Button taps need one more permission.</b> Reconnect{' '}
          {channel === 'facebook' ? 'Facebook' : 'Instagram'} once in Channels so MyChats hears the taps.
        </Issue>
      )}
      <section className="step">
        <h3>They will get</h3>
        {tiktok ? (
          <p className="note">
            TikTok has no buttons and no follow check, so this automation sends one message. Link buttons
            are added to the text.
          </p>
        ) : (
          <>
            <div className="part">
              <div className="partRow">
                <div>
                  <strong>An opening message</strong>
                  <small>
                    {gate
                      ? 'Needed for the follow check: their tap lets us see if they follow.'
                      : 'A first message with a button. The link comes after they tap.'}
                  </small>
                </div>
                <Switch
                  on={open}
                  disabled={gate}
                  label="Opening message"
                  toggle={() =>
                    change(
                      flow.open
                        ? { open: false }
                        : { open: true, ...startersFor(flow, ['openText', 'openButton']) },
                    )
                  }
                />
              </div>
              {open && comment && recently(account?.buttons_rejected) && (
                <Issue>
                  <b>Instagram didn’t accept buttons in a private reply.</b> We sent the opening message
                  with “Reply … to get it” instead, so it still works.
                </Issue>
              )}
              {open && (
                <div className="inset">
                  <div className="partRow">
                    <div>
                      <strong>Give them a choice</strong>
                      <small>Up to 3 buttons, each with its own reply.</small>
                    </div>
                    <Switch on={multi} label="Give them a choice" toggle={toggleMulti} />
                  </div>
                  {/* The message as one card: its text, then its buttons as rows (ManyChat's block). */}
                  <div className="msgEdit">
                    <textarea
                      required
                      rows={3}
                      dir="auto"
                      aria-label="Opening message text"
                      aria-describedby="open-text-count"
                      value={flow.openText}
                      onChange={(e) => change({ openText: e.target.value })}
                      placeholder="Write the opening message"
                    />
                    <div className="btnRow">
                      <input
                        required
                        dir="auto"
                        aria-label="Opening button"
                        aria-describedby="open-button-count"
                        value={flow.openButton}
                        onChange={(e) => change({ openButton: e.target.value })}
                        placeholder="Button title"
                      />
                      <Count id="open-button-count" value={flow.openButton} max={BUTTON_MAX} />
                      <span />
                    </div>
                    {multi &&
                      flow.more.map((c, i) => (
                        <div className="btnRow" key={c.id}>
                          <input
                            required
                            dir="auto"
                            aria-label={'Button ' + (i + 2) + ' on the opening message'}
                            aria-describedby={'choice-' + c.id + '-count'}
                            value={c.button}
                            onChange={(e) => setChoice(c.id, { button: e.target.value })}
                            placeholder="Button title"
                          />
                          <Count id={'choice-' + c.id + '-count'} value={c.button} max={BUTTON_MAX} />
                          <button
                            type="button"
                            className="del"
                            aria-label={'Remove button “' + (c.button.trim() || i + 2) + '”'}
                            onClick={() => {
                              change({ more: flow.more.filter((x) => x.id !== c.id) })
                              // The row and its button are gone: keep keyboard focus nearby.
                              requestAnimationFrame(() => document.getElementById('add-choice')?.focus())
                            }}
                          >
                            <Trash2 size={17} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    {multi &&
                      (flow.more.length < 2 ? (
                        <button type="button" id="add-choice" className="addRow" onClick={addChoice}>
                          + Add button
                        </button>
                      ) : (
                        <p className="limit">Instagram allows 3 buttons on a message.</p>
                      ))}
                  </div>
                  <Count id="open-text-count" value={flow.openText} max={MESSAGE_MAX} />
                  {long.open && (
                    <small className="error">
                      With “Reply … to get it” added for when buttons don’t show, this passes 1,000
                      bytes. Shorten it.
                    </small>
                  )}
                </div>
              )}
            </div>
            {channel === 'instagram' && (
              <div className="part">
                <div className="partRow">
                  <div>
                    <strong>Ask them to follow first</strong>
                    <small>They get the link only after they follow you.</small>
                  </div>
                  <Switch
                    on={gate}
                    label="Ask to follow first"
                    toggle={() =>
                      change(
                        gate
                          ? { gate: false }
                          : {
                              gate: true,
                              open: true,
                              ...startersFor(flow, [
                                'openText',
                                'openButton',
                                'followText',
                                'followButton',
                                'again',
                              ]),
                            },
                      )
                    }
                  />
                </div>
                {gate && account?.follow_issue && (
                  <Issue>
                    <b>We can’t read who follows you right now</b> ({account.follow_issue}). Until it’s
                    fixed, everyone gets the follow message. Reconnect Instagram in Channels.
                  </Issue>
                )}
                {gate && (
                  <div className="inset">
                    {/* The follow message as one card, its button inside it (ManyChat's block). */}
                    <div className="msgField">
                      <label htmlFor="follow-text">Follow message</label>
                      <div className="msgEdit">
                        <textarea
                          id="follow-text"
                          required
                          rows={2}
                          dir="auto"
                          aria-label="Follow message"
                          aria-describedby="follow-text-count"
                          value={flow.followText}
                          onChange={(e) => change({ followText: e.target.value })}
                          placeholder="Write the follow message"
                        />
                        <div className="btnRow">
                          <input
                            required
                            dir="auto"
                            aria-label="Follow button"
                            aria-describedby="follow-button-count"
                            value={flow.followButton}
                            onChange={(e) => change({ followButton: e.target.value })}
                            placeholder="Button title"
                          />
                          <Count id="follow-button-count" value={flow.followButton} max={BUTTON_MAX} />
                          <span />
                        </div>
                      </div>
                      <Count id="follow-text-count" value={flow.followText} max={MESSAGE_MAX} />
                    </div>
                    <div className="msgField">
                      <label htmlFor="again-text">If they tap but don’t follow yet</label>
                      <div className="msgEdit soft">
                        <textarea
                          id="again-text"
                          required
                          rows={2}
                          dir="auto"
                          aria-label="If they tap but don’t follow yet"
                          aria-describedby="again-count"
                          value={flow.again}
                          onChange={(e) => change({ again: e.target.value })}
                          placeholder="Write what they get if they don’t follow yet"
                        />
                      </div>
                      <Count id="again-count" value={flow.again} max={MESSAGE_MAX} />
                    </div>
                    <p className="note">
                      Each tap checks again. After 5 taps we stop answering; a new comment starts over.
                    </p>
                    <FollowUpCard
                      id="remind"
                      title="Remind them if they don’t follow"
                      what="follow"
                      hint="Once, within 24 h of their last tap. If they follow by then, they get the link instead."
                      why=""
                      allowed={can.remind}
                      value={flow.remind}
                      set={(v) => change({ remind: { ...flow.remind, ...v } })}
                      note={
                        'Sent with your “' + (flow.followButton.trim() || 'I followed') + '” button.'
                      }
                      long={long.remind}
                    />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
      <section className="step">
        <h3>
          {multi ? 'Each button gets its own reply' : open ? 'And then they get' : 'Then they get'}
        </h3>
        <div className={multi ? 'choice' : 'part'}>
          {multi && (
            <h4>
              When they tap{' '}
              <span className="tag" dir="auto">
                {flow.openButton.trim() || 'Button 1'}
              </span>
            </h4>
          )}
          <div className="msgField">
            <label htmlFor="final-text">{flow.links.length ? 'Message with the link' : 'Message'}</label>
            <LinkList
              links={flow.links}
              set={(links) => change({ links })}
              name={(i) => 'Button ' + (i + 1)}
              long={long.final}
            >
              <textarea
                id="final-text"
                aria-label="Private reply"
                aria-describedby={buttons ? 'final-count' : undefined}
                required
                rows={3}
                dir="auto"
                placeholder="Write the message to send"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
              />
            </LinkList>
            <div className="savedRow">
              <SavedReplies
                texts={[reply]}
                set={([t]) => setReply(t)}
                fits={(t) => !buttons || length(t) <= MESSAGE_MAX}
              />
              {buttons ? (
                <Count id="final-count" value={reply} max={MESSAGE_MAX} />
              ) : (
                <small className={replyBytes > 1000 ? 'error' : ''}>
                  {replyBytes > 1000
                    ? 'Too long to send. Shorten the message.'
                    : length(reply) + (length(reply) === 1 ? ' character' : ' characters')}
                </small>
              )}
            </div>
          </div>
        </div>
        {multi &&
          flow.more.map((c, i) => (
            <div className="choice" key={c.id}>
              <h4>
                When they tap{' '}
                <span className="tag" dir="auto">
                  {c.button.trim() || 'Button ' + (i + 2)}
                </span>
              </h4>
              <div className="msgField">
                <label htmlFor={'choice-' + c.id + '-text'}>
                  {c.links.length ? 'Message with the link' : 'Message'}
                </label>
                <LinkList
                  links={c.links}
                  set={(links) => setChoice(c.id, { links })}
                  name={(j) => 'Reply ' + (i + 2) + ' button ' + (j + 1)}
                  long={!!long.choices[i]}
                >
                  <textarea
                    id={'choice-' + c.id + '-text'}
                    required
                    rows={3}
                    dir="auto"
                    aria-label={'Reply to button ' + (i + 2)}
                    aria-describedby={'choice-' + c.id + '-reply-count'}
                    placeholder="Write the message to send"
                    value={c.reply}
                    onChange={(e) => setChoice(c.id, { reply: e.target.value })}
                  />
                </LinkList>
                <div className="savedRow">
                  <SavedReplies
                    texts={[c.reply]}
                    set={([t]) => setChoice(c.id, { reply: t })}
                    fits={(t) => length(t) <= MESSAGE_MAX}
                  />
                  <Count id={'choice-' + c.id + '-reply-count'} value={c.reply} max={MESSAGE_MAX} />
                </div>
              </div>
            </div>
          ))}
        {multi && (
          <p className="note">
            Each reply goes once per person. Tapping the same button again gets no reply; another button
            gets its own.
          </p>
        )}
        <FollowUpCard
          id="nudge"
          title="Nudge them if they don’t open the link"
          what="open the link"
          hint="Once, within 24 h of their last tap. Skipped if they’ve clicked."
          why={
            tiktok
              ? 'Not on TikTok: without a first message nobody taps, so TikTok won’t let us message them again.'
              : !open
                ? 'Turn on the opening message: their tap is what lets us message them again.'
                : 'Add a link button: the nudge sends the same links again.'
          }
          allowed={can.nudge}
          value={flow.nudge}
          set={(v) => change({ nudge: { ...flow.nudge, ...v } })}
          note={
            multi
              ? 'Sent with the link buttons of the last reply they got.'
              : 'Sent with the same link buttons.'
          }
          long={long.nudge}
        />
      </section>
    </>
  )
}
type Line =
  | { kind: 'them' | 'me' | 'bot' | 'meta' | 'quiet' | 'later'; text: string }
  | {
      kind: 'card'
      text: string
      tap?: { title: string; live: boolean }
      // The opening message's buttons: one per choice.
      choices?: { title: string; id: number; live: boolean }[]
      links?: Flow['links']
      note?: string
    }
// What the person did in the preview, in order: a tap (and whether they followed at that
// moment; `choice` for an opening button), a click on a link, or time passing until the
// waiting follow-up.
export type Act = { t: 'tap' | 'skip'; follows: boolean; choice?: number } | { t: 'click' }
type Pending = 'remind' | 'nudge' | null
// Replays the acts into the chat, the way the server would answer them.
export function replay(
  flow: Flow,
  channel: Channel,
  reply: string,
  acts: Act[],
): { lines: Line[]; pending: Pending; clicked: boolean } {
  const tiktok = channel === 'tiktok'
  const { gate, open, multi } = stepsFor(flow, channel)
  const can = followUpsFor(flow, channel)
  const remindOn = can.remind && flow.remind.on
  const nudgeOn = can.nudge && flow.nudge.on
  const choices = choicesFor(flow, channel, reply)
  const title = (c: Choice, i: number) => c.button || 'Button' + (multi ? ' ' + (i + 1) : '')
  const finalOf = (id: number): Line => {
    const c = choices.find((x) => x.id === id) ?? choices[0]
    const text = c.reply || 'Write your message'
    return tiktok
      ? {
          kind: 'bot',
          text: plainText({ text, buttons: c.links.map((l) => ({ title: l.label, url: l.url })) }),
        }
      : { kind: 'card', text, links: c.links }
  }
  const button = flow.followButton || 'Button'
  const lines: Line[] = []
  // opening: waits for the opening tap; gating: waits for "I followed"; done: link sent.
  let stage = (open ? 'opening' : 'done') as 'opening' | 'gating' | 'done' | 'stopped'
  let taps = 0
  let pending = null as Pending
  let clicked = false
  // Choices already sent, the one waiting on the follow, and the links the nudge carries.
  const got = new Set<number>()
  let waiting = 0
  let nudgeLinks: Flow['links'] = []
  const used = { remind: false, nudge: false }
  // Each follow-up goes once per path; the newest message decides which one waits.
  const sendFinal = (id: number) => {
    const line = finalOf(id)
    lines.push(line)
    got.add(id)
    stage = 'done'
    const links = (choices.find((x) => x.id === id) ?? choices[0]).links
    if (links.length) nudgeLinks = links
    pending = nudgeOn && !used.nudge && nudgeLinks.length ? 'nudge' : null
  }
  const ask = (text: string, note?: string) => {
    lines.push({ kind: 'card', text, tap: { title: button, live: false }, note })
    pending = remindOn && !used.remind ? 'remind' : null
  }
  // "I followed", or another opening button while the follow check waits.
  const followed = (a: { follows: boolean }) => {
    taps++
    if (taps > 5) {
      lines.push({ kind: 'quiet', text: 'No reply: stopped after 5 taps. A new comment starts over.' })
      stage = 'stopped'
      pending = null
    } else if (a.follows) sendFinal(waiting)
    else
      ask(
        flow.again || 'Write what they get if they don’t follow yet',
        taps === 5 ? '5th tap: the next tap gets no reply' : undefined,
      )
  }
  if (open)
    lines.push({
      kind: 'card',
      text: flow.openText || 'Write the opening message',
      choices: choices.map((c, i) => ({ title: title(c, i), id: c.id, live: false })),
    })
  else sendFinal(0)
  for (const a of acts) {
    if (a.t === 'click') clicked = true
    else if (a.t === 'tap') {
      const index = choices.findIndex((c) => c.id === a.choice)
      // An opening button (a tap without a choice on the opening is its first button).
      if (a.choice !== undefined || stage === 'opening') {
        const id = index < 0 ? 0 : a.choice!
        lines.push({ kind: 'me', text: title(choices[Math.max(index, 0)], Math.max(index, 0)) })
        if (stage === 'stopped') lines.push({ kind: 'quiet', text: 'No reply: stopped after 5 taps.' })
        else if (got.has(id)) lines.push({ kind: 'quiet', text: 'No reply: they already got this one.' })
        else if (stage === 'done' || !gate) sendFinal(id)
        else if (stage === 'opening') {
          waiting = id
          if (a.follows) sendFinal(id)
          else {
            stage = 'gating'
            ask(flow.followText || 'Write the follow message')
          }
        } else {
          // While the follow check waits, another button counts like "I followed", for it.
          waiting = id
          followed(a)
        }
      } else if (stage === 'gating') {
        lines.push({ kind: 'me', text: button })
        followed(a)
      }
    } else if (pending) {
      const k = pending
      used[k] = true
      pending = null
      lines.push({ kind: 'later', text: delayLabel(flow[k].after) + ' later' })
      if (k === 'remind') {
        // The follow is checked again before the reminder goes.
        if (a.follows) {
          lines.push({
            kind: 'quiet',
            text: 'They follow now, so the link goes instead of the reminder',
          })
          sendFinal(waiting)
        } else ask(flow.remind.text || 'Write the reminder')
      } else if (clicked) lines.push({ kind: 'quiet', text: 'Nudge skipped: they clicked the link' })
      else lines.push({ kind: 'card', text: flow.nudge.text || 'Write the nudge', links: nudgeLinks })
    }
  }
  // Only the newest tap button can still be tapped; with choices, the opening's other
  // buttons stay live.
  const opening = lines.find((l) => l.kind === 'card' && l.choices)
  if (opening?.kind === 'card' && opening.choices && stage !== 'stopped')
    for (const c of opening.choices)
      c.live = stage === 'opening' || (multi && (stage === 'gating' || !got.has(c.id)))
  if (stage === 'gating') {
    const last = lines.findLast((l) => l.kind === 'card' && l.tap)
    if (last?.kind === 'card' && last.tap) last.tap.live = true
  }
  return { lines, pending, clicked }
}
// The live preview: a chat you can tap through. Nothing is sent.
type Other = { reply?: string; note: string }
export function StepsPreview({
  flow,
  channel,
  reply,
  sample,
  hit,
  comment,
  publicReply,
  only = false,
  other,
  examples = [],
}: {
  flow: Flow
  channel: Channel
  reply: string
  sample: string
  hit: boolean
  comment: boolean
  // The first public reply version, shown under the comment.
  publicReply?: string
  // Only the public reply: there is no chat after it.
  only?: boolean
  // What this comment gets when it has none of the keywords.
  other?: Other
  // Such comments, shown after the chat.
  examples?: (Other & { body: string })[]
}) {
  const steps = stepsFor(flow, channel)
  const gate = steps.gate && !only
  const open = steps.open && !only
  const can = only ? { remind: false, nudge: false } : followUpsFor(flow, channel)
  const [follows, setFollows] = useState(false)
  const [acts, setActs] = useState<Act[]>([])
  // Which link buttons were opened, by message and button: only those show "Clicked".
  const [opened, setOpened] = useState<string[]>([])
  // What a screen reader hears after a tap: the chat itself is not a live region, so
  // typing in the editor is not read out.
  const [said, say] = useState('')
  const restart = () => {
    setActs([])
    setOpened([])
    say('')
  }
  const remindOn = can.remind && flow.remind.on
  const nudgeOn = can.nudge && flow.nudge.on
  // A choice added or removed changes the buttons: start the chat over.
  const { multi } = stepsFor(flow, channel)
  const ids = multi ? flow.more.map((c) => c.id).join() : ''
  useEffect(restart, [open, gate, sample, hit, remindOn, nudgeOn, ids])
  const played = replay(flow, channel, reply, acts)
  const lines: Line[] = [
    { kind: 'meta', text: comment ? 'Comment' : 'Incoming DM' },
    { kind: 'them', text: sample || 'Add a keyword to try a message' },
  ]
  const under = (o: Other) => {
    if (o.reply)
      lines.push(
        { kind: 'meta', text: 'Public reply under the comment' },
        { kind: 'bot', text: o.reply },
      )
    lines.push({ kind: 'quiet', text: o.note })
  }
  if (!hit && other) under(other)
  else if (!hit)
    lines.push({ kind: 'quiet', text: sample ? 'No reply for this message' : 'Waiting for a match' })
  else {
    if (comment && publicReply)
      lines.push(
        { kind: 'meta', text: 'Public reply under the comment' },
        { kind: 'bot', text: publicReply },
      )
    if (only) lines.push({ kind: 'quiet', text: 'No DM is sent' })
    else {
      if (comment) lines.push({ kind: 'meta', text: 'Private reply' })
      lines.push(...played.lines)
    }
  }
  for (const e of examples) {
    lines.push({ kind: 'meta', text: 'Another comment' }, { kind: 'them', text: e.body })
    under(e)
  }
  const pending = hit && !only ? played.pending : null
  const taps = acts.filter((a) => a.t === 'tap').length
  const act = (a: Act) => setActs((x) => [...x, a])
  return (
    <>
      <p className="srOnly" aria-live="polite">
        {said}
      </p>
      <div className="chat">
        {lines.map((m, i) =>
          m.kind === 'meta' ? (
            <small key={i} className="meta">
              {m.text}
            </small>
          ) : m.kind === 'later' ? (
            <p key={i} className="later">
              <Timer size={13} aria-hidden="true" /> {m.text}
            </p>
          ) : m.kind === 'quiet' ? (
            <p key={i} className="meta">
              {m.text}
            </p>
          ) : m.kind === 'card' ? (
            <div key={i} className="cardWrap">
              <div className="msgCard">
                <p dir="auto">{m.text}</p>
                {m.choices?.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    dir="auto"
                    disabled={!c.live}
                    onClick={() => {
                      act({ t: 'tap', follows, choice: c.id })
                      say('Tap ' + (taps + 1) + ': “' + c.title + '”. The reply is below.')
                    }}
                  >
                    {c.title}
                  </button>
                ))}
                {m.tap && (
                  <button
                    type="button"
                    dir="auto"
                    disabled={!m.tap.live}
                    onClick={() => {
                      act({ t: 'tap', follows })
                      say('Tap ' + (taps + 1) + ': “' + m.tap!.title + '”. The reply is below.')
                    }}
                  >
                    {m.tap.title}
                  </button>
                )}
                {m.links?.map((l, j) => (
                  <a
                    key={j}
                    href={/^https:\/\//.test(l.url) ? l.url : undefined}
                    target="_blank"
                    rel="noreferrer"
                    dir="auto"
                    onClick={() => {
                      if (!played.clicked) act({ t: 'click' })
                      setOpened((o) => [...o, i + ':' + j])
                      say('Opened the link. Counted as a click.')
                    }}
                  >
                    {l.label || 'Button'} <ExternalLink size={13} aria-hidden="true" />
                    {opened.includes(i + ':' + j) && <span className="clicked">Clicked</span>}
                  </a>
                ))}
              </div>
              {m.note && <p className="meta">{m.note}</p>}
            </div>
          ) : (
            <div
              key={i}
              dir="auto"
              className={'bubble' + (m.kind === 'me' ? ' sent' : m.kind === 'them' ? ' them' : '')}
            >
              {m.text}
            </div>
          ),
        )}
      </div>
      {gate && hit && (
        // Who the preview plays: one small switch under the chat, like ManyChat's preview tabs.
        <div className="seg" role="group" aria-label="Preview as">
          <button type="button" aria-pressed={!follows} onClick={() => setFollows(false)}>
            Not following
          </button>
          <button type="button" aria-pressed={follows} onClick={() => setFollows(true)}>
            Following
          </button>
        </div>
      )}
      <div className="simBar">
        <span />
        {(remindOn || nudgeOn) && hit && (
          <button
            type="button"
            className="skip"
            disabled={!pending}
            onClick={() => {
              const next: Act = { t: 'skip', follows }
              // Say what actually happened: the follow-up, the link instead, or a skip.
              const added = replay(flow, channel, reply, [...acts, next]).lines.slice(
                played.lines.length,
              )
              const quiet = added.find((l) => l.kind === 'quiet')
              const card = added.some((l) => l.kind === 'card')
              const what = quiet
                ? quiet.text + (card ? '. The link is below.' : '.')
                : (pending === 'remind' ? 'The reminder' : 'The nudge') + ' is below.'
              act(next)
              say('Skipped ahead ' + delayLabel(flow[pending!].after) + '. ' + what)
            }}
          >
            {pending
              ? 'Skip ahead ' +
                delayLabel(flow[pending].after) +
                ' → ' +
                (pending === 'remind' ? 'reminder' : 'nudge')
              : 'No follow-up waiting'}
          </button>
        )}
        {open && hit && (
          <button type="button" className="text" onClick={restart}>
            Start over
          </button>
        )}
      </div>
    </>
  )
}
