import { useEffect, useState } from 'react'
import { TriangleAlert, X, ExternalLink } from 'lucide-react'
import { plainText, type Channel, type Steps } from '../supabase/functions/mychats/engine'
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
}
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
  }
}
// Which steps a channel can run: TikTok has no buttons, and only Instagram shows who
// follows you. The editor keeps the rest, so switching back brings them back.
export function stepsFor(f: Flow, channel: Channel) {
  const gate = channel === 'instagram' && f.gate
  return { gate, open: channel !== 'tiktok' && (f.open || gate) }
}
// TikTok has no buttons: only the links are kept, and they go into the text.
export function stepsOf(f: Flow, channel: Channel): Steps | null {
  const { gate, open } = stepsFor(f, channel)
  const links = f.links.map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
  if (!open && !links.length) return null
  return {
    open: open ? { text: f.openText, button: f.openButton.trim() } : null,
    gate: gate ? { text: f.followText, button: f.followButton.trim(), again: f.again } : null,
    final: { links },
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
  const open = steps?.open
    ? plainText({ text: steps.open.text, buttons: [{ title: steps.open.button, payload: '' }] })
    : ''
  return { final: bytes(final) > 1000, open: bytes(open) > 1000 }
}
// The server's rule for a link button.
const HTTPS = /^https:\/\/[^\s]+$/
// Why the server would refuse these steps, in words for the footer; '' when they're fine.
export function problem(steps: Steps | null, reply: string) {
  if (!steps) return ''
  const texts = [
    ...(steps.open ? [steps.open.text] : []),
    ...(steps.gate ? [steps.gate.text, steps.gate.again] : []),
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
  if (texts.some((t) => length(t) > MESSAGE_MAX || bytes(t) > 1000) || long.open || long.final)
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
function Switch({
  on,
  label,
  disabled,
  toggle,
}: {
  on: boolean
  label: string
  disabled?: boolean
  toggle: () => void
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={toggle}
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
                    {tooLong(steps, reply).open && (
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
          {tooLong(steps, reply).final && flow.links.length > 0 && (
            <small className="error">
              With the links in the text this passes 1,000 bytes. Shorten it.
            </small>
          )}
        </div>
      </section>
    </>
  )
}
type Line =
  | { kind: 'them' | 'me' | 'bot' | 'meta' | 'quiet'; text: string }
  | {
      kind: 'card'
      text: string
      tap?: { title: string; act: 'open' | 'followed'; live: boolean }
      links?: Flow['links']
      note?: string
    }
// The live preview: a chat you can tap through. Nothing is sent.
export function StepsPreview({
  flow,
  channel,
  reply,
  sample,
  hit,
  comment,
}: {
  flow: Flow
  channel: Channel
  reply: string
  sample: string
  hit: boolean
  comment: boolean
}) {
  const tiktok = channel === 'tiktok'
  const { gate, open } = stepsFor(flow, channel)
  const [follows, setFollows] = useState(false)
  // The opening tap and each "I followed" tap, with whether they followed at that moment:
  // someone who already follows gets the link straight after the opening.
  const [opened, setOpened] = useState<boolean | null>(null)
  const [taps, setTaps] = useState<boolean[]>([])
  // What a screen reader hears after a tap: the chat itself is not a live region, so
  // typing in the editor is not read out.
  const [said, say] = useState('')
  const restart = () => {
    setOpened(null)
    setTaps([])
    say('')
  }
  useEffect(restart, [open, gate, sample, hit])
  const final: Line = tiktok
    ? {
        kind: 'bot',
        text: plainText({
          text: reply || 'Write your message',
          buttons: flow.links.map((l) => ({ title: l.label, url: l.url })),
        }),
      }
    : { kind: 'card', text: reply || 'Write your message', links: flow.links }
  const lines: Line[] = [
    { kind: 'meta', text: comment ? 'Comment' : 'Incoming DM' },
    { kind: 'them', text: sample || 'Add a keyword to try a message' },
  ]
  if (!hit)
    lines.push({ kind: 'quiet', text: sample ? 'No reply for this message' : 'Waiting for a match' })
  else {
    if (comment) lines.push({ kind: 'meta', text: 'Private reply' })
    if (!open) lines.push(final)
    else {
      lines.push({
        kind: 'card',
        text: flow.openText || 'Write the opening message',
        tap: { title: flow.openButton || 'Button', act: 'open', live: opened === null },
      })
      if (opened !== null) {
        lines.push({ kind: 'me', text: flow.openButton || 'Button' })
        if (!gate || opened) lines.push(final)
        else {
          const button = flow.followButton || 'Button'
          lines.push({
            kind: 'card',
            text: flow.followText || 'Write the follow message',
            tap: { title: button, act: 'followed', live: !taps.length },
          })
          for (let i = 1; i <= taps.length; i++) {
            lines.push({ kind: 'me', text: button })
            if (i > 5) {
              lines.push({
                kind: 'quiet',
                text: 'No reply: stopped after 5 taps. A new comment starts over.',
              })
              break
            }
            if (taps[i - 1]) {
              lines.push(final)
              break
            }
            lines.push({
              kind: 'card',
              text: flow.again || 'Write what they get if they don’t follow yet',
              tap: { title: button, act: 'followed', live: i === taps.length },
              note: i === 5 ? '5th tap: the next tap gets no reply' : undefined,
            })
          }
        }
      }
    }
  }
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
                      if (m.tap!.act === 'open') setOpened(follows)
                      else setTaps((t) => [...t, follows])
                      say(
                        'Tap ' +
                          (taps.length + (opened === null ? 1 : 2)) +
                          ': “' +
                          m.tap!.title +
                          '”. The reply is below.',
                      )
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
                  >
                    {l.label || 'Button'} <ExternalLink size={13} aria-hidden="true" />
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
        {open && hit && (
          <button type="button" className="text" onClick={restart}>
            Start over
          </button>
        )}
      </div>
    </>
  )
}
