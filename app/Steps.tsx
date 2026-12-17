import { useEffect, useState } from 'react'
import { TriangleAlert, X, ExternalLink, Timer } from 'lucide-react'
import {
  plainText,
  FOLLOW_UP_DELAYS,
  type Channel,
  type Steps,
  type FollowUp,
} from '../supabase/functions/mychats/engine'
import type { Link } from './shared'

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
  // The two follow-ups: kept while switched off, so turning one back on brings its text back.
  remind: Later
  nudge: Later
}
export type Later = { on: boolean; after: number; text: string }
export const REMIND_TEXT = 'רק מזכירים 🙂 עקבו אחרינו ולחצו על הכפתור, ונשלח לכם את הקישור'
export const NUDGE_TEXT = 'הקישור עדיין מחכה לך 👇'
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
    remind: laterOf(steps?.gate?.remind, REMIND_TEXT),
    nudge: laterOf(steps?.final.nudge, NUDGE_TEXT),
  }
}
// Which steps a channel can run: TikTok has no buttons, and only Instagram shows who
// follows you. The editor keeps the rest, so switching back brings them back.
export function stepsFor(f: Flow, channel: Channel) {
  const gate = channel === 'instagram' && f.gate
  return { gate, open: channel !== 'tiktok' && (f.open || gate) }
}
// Which follow-ups can go out: a reminder needs the follow check, a nudge needs the opening
// (their tap is what lets us message them again) and a link to nudge about.
export function followUpsFor(f: Flow, channel: Channel) {
  const { gate, open } = stepsFor(f, channel)
  return { remind: gate, nudge: open && f.links.length > 0 }
}
// TikTok has no buttons: only the links are kept, and they go into the text.
export function stepsOf(f: Flow, channel: Channel): Steps | null {
  const { gate, open } = stepsFor(f, channel)
  const can = followUpsFor(f, channel)
  const links = f.links.map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
  if (!open && !links.length) return null
  const later = (l: Later, ok: boolean) => (ok && l.on ? { text: l.text, after: l.after } : null)
  return {
    open: open ? { text: f.openText, button: f.openButton.trim() } : null,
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
  const final = plainText({
    text: reply,
    buttons: steps?.final.links.map((l) => ({ title: l.label, url: l.url })),
  })
  const tap = (text: string, title: string) => plainText({ text, buttons: [{ title, payload: '' }] })
  const open = steps?.open ? tap(steps.open.text, steps.open.button) : ''
  const remind = steps?.gate?.remind ? tap(steps.gate.remind.text, steps.gate.button) : ''
  const nudge = steps?.final.nudge
    ? plainText({
        text: steps.final.nudge.text,
        buttons: steps.final.links.map((l) => ({ title: l.label, url: l.url })),
      })
    : ''
  return {
    final: bytes(final) > 1000,
    open: bytes(open) > 1000,
    remind: bytes(remind) > 1000,
    nudge: bytes(nudge) > 1000,
  }
}
// The server's rule for a link button.
const HTTPS = /^https:\/\/[^\s]+$/
// Why the server would refuse these steps, in words for the footer; '' when they're fine.
export function problem(steps: Steps | null, reply: string) {
  if (!steps) return ''
  const texts = [
    ...(steps.open ? [steps.open.text] : []),
    ...(steps.gate ? [steps.gate.text, steps.gate.again] : []),
    ...(steps.gate?.remind ? [steps.gate.remind.text] : []),
    ...(steps.final.nudge ? [steps.final.nudge.text] : []),
    reply,
  ]
  const titles = [
    ...(steps.open ? [steps.open.button] : []),
    ...(steps.gate ? [steps.gate.button] : []),
    ...steps.final.links.map((l) => l.label),
  ]
  const long = tooLong(steps, reply)
  if (texts.some((t) => !t.trim())) return 'Write every message before saving.'
  if (titles.some((t) => !t.trim())) return 'Give every button a label.'
  if (steps.final.links.some((l) => !HTTPS.test(l.url)))
    return 'Each link button needs a full https:// link.'
  if (titles.some((t) => length(t) > BUTTON_MAX))
    return 'Button labels: up to ' + BUTTON_MAX + ' characters.'
  if (texts.some((t) => length(t) > MESSAGE_MAX || bytes(t) > 1000) || Object.values(long).some(Boolean))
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
  const link = (i: number, d: Partial<Flow['links'][number]>) =>
    change({ links: flow.links.map((l, j) => (j === i ? { ...l, ...d } : l)) })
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
                  toggle={() => change({ open: !flow.open })}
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
                  <label>
                    Message
                    <textarea
                      required
                      rows={3}
                      dir="auto"
                      aria-label="Opening message text"
                      aria-describedby="open-text-count"
                      value={flow.openText}
                      onChange={(e) => change({ openText: e.target.value })}
                      placeholder="Hi! Tap below and I’ll send you the link"
                    />
                    <Count id="open-text-count" value={flow.openText} max={MESSAGE_MAX} />
                    {long.open && (
                      <small className="error">
                        With “Reply … to get it” added for when buttons don’t show, this passes 1,000
                        bytes. Shorten it.
                      </small>
                    )}
                  </label>
                  <label>
                    Button
                    <input
                      required
                      dir="auto"
                      aria-label="Opening button"
                      aria-describedby="open-button-count"
                      value={flow.openButton}
                      onChange={(e) => change({ openButton: e.target.value })}
                      placeholder="Send me the link"
                    />
                    <Count id="open-button-count" value={flow.openButton} max={BUTTON_MAX} />
                  </label>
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
                    toggle={() => change(gate ? { gate: false } : { gate: true, open: true })}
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
                    <label>
                      Follow message
                      <textarea
                        required
                        rows={3}
                        dir="auto"
                        aria-label="Follow message"
                        aria-describedby="follow-text-count"
                        value={flow.followText}
                        onChange={(e) => change({ followText: e.target.value })}
                        placeholder="Almost there! Follow us, then tap below"
                      />
                      <Count id="follow-text-count" value={flow.followText} max={MESSAGE_MAX} />
                    </label>
                    <label>
                      Button
                      <input
                        required
                        dir="auto"
                        aria-label="Follow button"
                        aria-describedby="follow-button-count"
                        value={flow.followButton}
                        onChange={(e) => change({ followButton: e.target.value })}
                        placeholder="I followed"
                      />
                      <Count id="follow-button-count" value={flow.followButton} max={BUTTON_MAX} />
                    </label>
                    <label>
                      If they tap but don’t follow yet
                      <textarea
                        required
                        rows={2}
                        dir="auto"
                        aria-label="If they tap but don’t follow yet"
                        aria-describedby="again-count"
                        value={flow.again}
                        onChange={(e) => change({ again: e.target.value })}
                        placeholder="We don’t see the follow yet. Follow us and try again"
                      />
                      <Count id="again-count" value={flow.again} max={MESSAGE_MAX} />
                    </label>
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
        <h3>{open ? 'And then they get' : 'Then they get'}</h3>
        <label>
          {flow.links.length ? 'Message with the link' : 'Message'}
          <textarea
            aria-label="Private reply"
            aria-describedby={buttons ? 'final-count' : undefined}
            required
            rows={4}
            dir="auto"
            placeholder="Write the message to send"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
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
        </label>
        <div className="links">
          {flow.links.map((l, i) => (
            <div className="linkRow" key={i}>
              <input
                required
                dir="auto"
                aria-label={'Button ' + (i + 1) + ' label'}
                placeholder="Button label"
                value={l.label}
                onChange={(e) => link(i, { label: e.target.value })}
              />
              <input
                required
                type="url"
                pattern="https://\S+"
                title="A full https:// link"
                aria-label={'Button ' + (i + 1) + ' link'}
                placeholder="https://"
                value={l.url}
                onChange={(e) => link(i, { url: e.target.value })}
              />
              <button
                type="button"
                className="icon"
                aria-label={'Remove button ' + (i + 1)}
                onClick={() => change({ links: flow.links.filter((_, j) => j !== i) })}
              >
                <X size={16} />
              </button>
            </div>
          ))}
          {flow.links.some((l) => length(l.label) > BUTTON_MAX) && (
            <small className="error">Button labels: up to {BUTTON_MAX} characters.</small>
          )}
          {flow.links.length < 3 ? (
            <button
              type="button"
              className="text"
              onClick={() => change({ links: [...flow.links, { label: '', url: '' }] })}
            >
              + Add a link button
            </button>
          ) : (
            <small>Up to 3 buttons.</small>
          )}
          {long.final && flow.links.length > 0 && (
            <small className="error">
              With the links in the text this passes 1,000 bytes. Shorten it.
            </small>
          )}
        </div>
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
          note="Sent with the same link buttons."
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
      links?: Flow['links']
      note?: string
    }
// What the person did in the preview, in order: a tap (and whether they followed at that
// moment), a click on a link, or time passing until the waiting follow-up.
export type Act = { t: 'tap' | 'skip'; follows: boolean } | { t: 'click' }
type Pending = 'remind' | 'nudge' | null
// Replays the acts into the chat, the way the server would answer them.
export function replay(
  flow: Flow,
  channel: Channel,
  reply: string,
  acts: Act[],
): { lines: Line[]; pending: Pending; clicked: boolean } {
  const tiktok = channel === 'tiktok'
  const { gate, open } = stepsFor(flow, channel)
  const can = followUpsFor(flow, channel)
  const remindOn = can.remind && flow.remind.on
  const nudgeOn = can.nudge && flow.nudge.on
  const final: Line = tiktok
    ? {
        kind: 'bot',
        text: plainText({
          text: reply || 'Write your message',
          buttons: flow.links.map((l) => ({ title: l.label, url: l.url })),
        }),
      }
    : { kind: 'card', text: reply || 'Write your message', links: flow.links }
  const button = flow.followButton || 'Button'
  const lines: Line[] = []
  // opening: waits for the opening tap; gating: waits for "I followed"; done: link sent.
  let stage = (open ? 'opening' : 'done') as 'opening' | 'gating' | 'done' | 'stopped'
  let taps = 0
  let pending = null as Pending
  let clicked = false
  const used = { remind: false, nudge: false }
  // Each follow-up goes once per path; the newest message decides which one waits.
  const sendFinal = () => {
    lines.push(final)
    stage = 'done'
    pending = nudgeOn && !used.nudge ? 'nudge' : null
  }
  const ask = (text: string, note?: string) => {
    lines.push({ kind: 'card', text, tap: { title: button, live: false }, note })
    pending = remindOn && !used.remind ? 'remind' : null
  }
  if (open)
    lines.push({
      kind: 'card',
      text: flow.openText || 'Write the opening message',
      tap: { title: flow.openButton || 'Button', live: false },
    })
  else sendFinal()
  for (const a of acts) {
    if (a.t === 'click') clicked = true
    else if (a.t === 'tap') {
      if (stage === 'opening') {
        lines.push({ kind: 'me', text: flow.openButton || 'Button' })
        if (!gate || a.follows) sendFinal()
        else {
          stage = 'gating'
          ask(flow.followText || 'Write the follow message')
        }
      } else if (stage === 'gating') {
        taps++
        lines.push({ kind: 'me', text: button })
        if (taps > 5) {
          lines.push({
            kind: 'quiet',
            text: 'No reply: stopped after 5 taps. A new comment starts over.',
          })
          stage = 'stopped'
          pending = null
        } else if (a.follows) sendFinal()
        else
          ask(
            flow.again || 'Write what they get if they don’t follow yet',
            taps === 5 ? '5th tap: the next tap gets no reply' : undefined,
          )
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
          sendFinal()
        } else ask(flow.remind.text || 'Write the reminder')
      } else if (clicked) lines.push({ kind: 'quiet', text: 'Nudge skipped: they clicked the link' })
      else lines.push({ kind: 'card', text: flow.nudge.text || 'Write the nudge', links: flow.links })
    }
  }
  // Only the newest tap button can still be tapped.
  if (stage === 'opening' || stage === 'gating') {
    const last = lines.findLast((l) => l.kind === 'card' && l.tap)
    if (last?.kind === 'card' && last.tap) last.tap.live = true
  }
  return { lines, pending, clicked }
}
// The live preview: a chat you can tap through. Nothing is sent.
export function StepsPreview({
  flow,
  channel,
  reply,
  sample,
  hit,
  comment,
  publicReply,
}: {
  flow: Flow
  channel: Channel
  reply: string
  sample: string
  hit: boolean
  comment: boolean
  // The first public reply version, shown under the comment.
  publicReply?: string
}) {
  const { gate, open } = stepsFor(flow, channel)
  const can = followUpsFor(flow, channel)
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
  useEffect(restart, [open, gate, sample, hit, remindOn, nudgeOn])
  const played = replay(flow, channel, reply, acts)
  const lines: Line[] = [
    { kind: 'meta', text: comment ? 'Comment' : 'Incoming DM' },
    { kind: 'them', text: sample || 'Add a keyword to try a message' },
  ]
  if (!hit)
    lines.push({ kind: 'quiet', text: sample ? 'No reply for this message' : 'Waiting for a match' })
  else {
    if (comment && publicReply)
      lines.push({ kind: 'meta', text: 'Public reply under the comment' }, { kind: 'bot', text: publicReply })
    if (comment) lines.push({ kind: 'meta', text: 'Private reply' })
    lines.push(...played.lines)
  }
  const pending = hit ? played.pending : null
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
      <div className="simBar">
        {gate && hit ? (
          <div className="who">
            This person
            <span className="seg">
              <button type="button" aria-pressed={!follows} onClick={() => setFollows(false)}>
                doesn’t follow
              </button>
              <button type="button" aria-pressed={follows} onClick={() => setFollows(true)}>
                follows
              </button>
            </span>
          </div>
        ) : (
          <span />
        )}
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
