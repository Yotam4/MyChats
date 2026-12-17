import { useState } from 'react'
import { ArrowRight, ArrowUpRight, Copy, Link2, Settings2, Unplug } from 'lucide-react'
import {
  api,
  date,
  Dialog,
  endpoint,
  Icon,
  names,
  Status,
  usable,
  type Link,
  type Task,
  type Workspace,
} from './shared'
import { callback, instagramHandle } from '../supabase/functions/mychats/providers'
const instructions = {
  instagram: `Share only @${instagramHandle} from your Meta business portfolio.`,
  facebook:
    'Use Facebook Login with Page list, metadata and messaging permissions. Subscribe to Page messages. Sign in as a manager of the selected Page.',
  tiktok:
    'Request Business Messaging access and complete the data privacy review. Use a dedicated developer app. Connecting registers the direct message webhook for that app.',
}
function CopyField({
  title,
  value,
  masked = false,
}: {
  title: string
  value: string
  masked?: boolean
}) {
  const [ok, set] = useState(false)
  return (
    <label>
      {title}
      <div className="line">
        <input
          type={masked ? 'password' : 'text'}
          autoComplete="off"
          readOnly
          value={value}
          onClick={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          aria-label={'Copy ' + title}
          onClick={async (e) => {
            const input = e.currentTarget.previousElementSibling
            try {
              await navigator.clipboard.writeText(value)
            } catch {
              if (input instanceof HTMLInputElement) input.select()
              return
            }
            set(true)
            setTimeout(() => set(false), 1600)
          }}
        >
          {ok ? 'Copied' : <Copy size={16} />}
        </button>
      </div>
    </label>
  )
}
export function connect(item: Link, run: Task) {
  void run(async () => {
    const grant = await api<{ state: string; url: string }>('connect', { channel: item.channel })
    sessionStorage.setItem('oauth', JSON.stringify({ channel: item.channel, state: grant.state }))
    location.assign(grant.url)
  })
}
function Setup({ item, run, close }: { item: Link; run: Task; close: () => void }) {
  const c = item.channel,
    tt = c === 'tiktok',
    ig = c === 'instagram'
  const [verify] = useState(() => crypto.randomUUID().replaceAll('-', ''))
  return (
    <Dialog title={ig ? 'Instagram · Unified Login' : names[c] + ' developer settings'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const config = { ...Object.fromEntries(new FormData(e.currentTarget)), verify }
          void run(
            async () => {
              await api('configure', { channel: c, config })
              close()
            },
            tt
              ? 'Saved. Continue with TikTok to register direct messages.'
              : 'Saved. Verify the callback in Meta, then continue with your account.',
          )
        }}
      >
        {ig ? (
          <div className="stack">
            <p>
              In Meta, choose <b>API setup with Unified login</b>. {instructions.instagram}
            </p>
            <p>
              Use a 60-day system-user configuration marked <b>Instagram Login Compatible</b>. Choose
              Instagram accounts only. Select <b>instagram_basic</b>, <b>instagram_manage_comments</b>{' '}
              and <b>instagram_manage_messages</b>.
            </p>
            {item.instagram_login === 'legacy' && (
              <p>Saving replaces your previous Instagram Login registration.</p>
            )}
          </div>
        ) : (
          <p>{instructions[c]}</p>
        )}
        <a
          href={tt ? 'https://business-api.tiktok.com/portal/' : 'https://developers.facebook.com/apps/'}
          target="_blank"
          rel="noreferrer"
        >
          Open developer dashboard <ArrowUpRight size={15} />
        </a>
        <CopyField title="OAuth redirect URL" value={callback} />
        <CopyField title="Webhook callback URL" value={endpoint + '/hooks/' + c} />
        {!tt && <CopyField masked title="Verification token · copy before saving" value={verify} />}
        {ig && item.configured && (
          <small>This is a new token. It replaces the previous one only after you save this form.</small>
        )}
        <div className="pair">
          <label>
            {ig ? 'Meta app ID' : 'App ID'}
            <input name="appId" required inputMode="numeric" pattern="[0-9]+" />
          </label>
          <label>
            {ig ? 'Meta app secret' : 'App secret'}
            <input name="secret" type="password" autoComplete="off" required minLength={10} />
          </label>
        </div>
        {ig && (
          <label>
            Configuration ID
            <input
              aria-label="Configuration ID"
              name="configId"
              required
              inputMode="numeric"
              pattern="[0-9]{1,40}"
              placeholder="From the Unified Login configuration"
            />
            <small>
              Use the numeric config_id from the login URL. Use the app secret from Meta’s Basic settings
              to sign webhooks.
            </small>
          </label>
        )}
        {c === 'facebook' && (
          <label>
            Facebook Page ID
            <input name="pageId" required pattern="[0-9]+" />
          </label>
        )}
        {tt && (
          <>
            <label>
              Account holder authorization URL
              <input required name="authUrl" type="url" />
            </label>
            <div className="pair">
              <label>
                Client ID
                <input required name="clientKey" />
              </label>
              <label>
                Client secret
                <input name="clientSecret" type="password" autoComplete="off" required />
              </label>
            </div>
            <label>
              Webhook signing secret, if different
              <input name="signingSecret" type="password" autoComplete="off" />
            </label>
          </>
        )}
        <p className="note">
          Secrets are stored in Supabase Vault.{' '}
          {tt
            ? 'Sign in after saving.'
            : 'Save here first, then verify the callback in Meta before connecting.'}
        </p>
        <button className="primary">Save configuration</button>
        {item.configured && (
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (confirm('Remove this developer app? You will need to register it again to connect.'))
                void run(async () => {
                  await api('forget', { channel: c })
                  close()
                }, 'Developer settings removed.')
            }}
          >
            Remove developer settings
          </button>
        )}
      </form>
    </Dialog>
  )
}
type Channel = Link['channel']
const descriptions = {
  instagram:
    'Reply privately to post and Reel comments or respond to incoming DMs. Use a professional Instagram account.',
  tiktok:
    'Respond to incoming DMs on your TikTok Business account. Comment replies are unavailable for accounts registered in Israel.',
  facebook: 'Respond to incoming Messenger conversations on a Facebook Page you manage.',
}
function status(item: Link) {
  if (usable(item)) return 'Connected'
  if (item.instagram_login === 'unified' && !item.verified_at) return 'Verify webhook'
  if (item.connected)
    return item.issue || (item.expires && Date.parse(item.expires) <= Date.now())
      ? 'Reconnect'
      : 'Verify webhook'
  return item.configured ? 'Ready for login' : 'Setup required'
}
export default function Connections({
  connections,
  settings,
  run,
  selected,
  select,
  create,
}: {
  connections: Link[]
  settings?: Workspace['settings']
  run: Task
  selected: Channel
  select: (c: Channel) => void
  create: () => void
}) {
  const [edit, set] = useState<Link | null>(null)
  const item = connections.find((i) => i.channel === selected) ?? connections[0]
  if (!item) return <p>Refresh to load your channels.</p>
  const c = item.channel,
    title = names[c],
    ready = usable(item)
  const unified = c === 'instagram' && item.instagram_login !== 'legacy'
  const pending = status(item) === 'Verify webhook'
  return (
    <>
      <div className="panel channels">
        <div className="channelMenu">
          {(['instagram', 'tiktok', 'facebook'] as const).map((k) => {
            const link = connections.find((l) => l.channel === k)
            if (!link) return null
            return (
              <button
                key={k}
                aria-label={names[k]}
                aria-pressed={c === k}
                className={c === k ? 'selected' : ''}
                onClick={() => select(k)}
              >
                <Icon channel={k} />
                <span>
                  {names[k]}
                  <small>{status(link)}</small>
                </span>
              </button>
            )
          })}
        </div>
        <section className="channelDetail">
          <Icon channel={c} />
          <div>
            <h2>{item.label || 'Connect ' + title}</h2>
            <p>{descriptions[c]}</p>
            {c === 'instagram' && !item.connected && (
              <p>
                This workspace accepts only{' '}
                <a
                  href={`https://www.instagram.com/${instagramHandle}/`}
                  target="_blank"
                  rel="noreferrer"
                >
                  @{instagramHandle}
                </a>
                .
              </p>
            )}
          </div>
          {item.issue && <p className="error">{item.issue}</p>}
          {!item.configured ? (
            <div className="stack">
              <p>
                {unified
                  ? 'Set up Meta Unified Login once. You can then sign in with Instagram or Facebook.'
                  : 'Register your developer app once. Then you can sign in with ' +
                    title +
                    ' each time you connect.'}
              </p>
              <button className="primary" onClick={() => set(item)}>
                <Settings2 size={16} />
                Set up {title}
              </button>
            </div>
          ) : (
            <>
              {unified && (
                <p>
                  <b>Meta Unified Login</b> · MyChats reads your profile and posts, matches comments and
                  sends private replies when an automation is enabled.
                </p>
              )}
              {c === 'instagram' && !unified && <small>Existing Instagram Login registration</small>}
              {item.connected && <Status active={ready}>{status(item)}</Status>}
              {pending && item.connected && (
                <p>Verify the webhook URL and token in Meta, then refresh to enable automations.</p>
              )}
              {unified && !item.verified_at && !item.connected ? (
                <div className="stack">
                  <p>
                    In Meta, open <b>Configure webhooks</b> under Unified Login. Use the token you copied
                    when saving, verify this URL and select <b>comments</b> and <b>messages</b>.
                  </p>
                  <CopyField title="Webhook callback URL" value={endpoint + '/hooks/instagram'} />
                  <button className="primary" onClick={() => void run(async () => {})}>
                    Check verification
                  </button>
                </div>
              ) : ready ? (
                <button className="primary" onClick={create}>
                  Create automation <ArrowRight size={16} />
                </button>
              ) : (
                <>
                  {!item.connected && !unified && (
                    <p>
                      Sign in to {title} and approve access. MyChats will subscribe to new{' '}
                      {c === 'instagram' ? 'comments and messages' : 'messages'}.
                    </p>
                  )}
                  <button className="primary" onClick={() => connect(item, run)}>
                    <Link2 size={16} />
                    {(item.connected ? 'Reconnect ' : 'Continue with ') +
                      (!item.connected && unified ? 'Meta' : title)}
                  </button>
                </>
              )}
              <small>
                {c !== 'tiktok' &&
                  (item.verified_at ? 'Callback verified · ' : 'Callback unverified · ')}
                {c === 'instagram' && item.signed_at && 'Signed webhook ' + date(item.signed_at) + ' · '}
                {item.received_at ? 'Last inbound ' + date(item.received_at) : 'No inbound events yet'}
                {item.expires
                  ? (unified ? ' · Reconnect by ' : ' · Token expires ') + date(item.expires)
                  : ''}
              </small>
              <div className="line wrap">
                {!item.connected ? (
                  <button className="link" onClick={() => set(item)}>
                    Developer settings
                  </button>
                ) : (
                  <>
                    {ready && <button onClick={() => connect(item, run)}>Reconnect {title}</button>}
                    <button
                      onClick={() => {
                        if (
                          confirm(
                            'Pause automations and remove this account token? Developer settings will be kept. Revoke consent with the provider too.',
                          )
                        )
                          void run(async () => {
                            await api('disconnect', { channel: c })
                          }, 'Account disconnected. Automations paused.')
                      }}
                    >
                      <Unplug size={16} />
                      Disconnect
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </div>
      {settings && <ReplyWindow hours={settings.reply_window_hours} run={run} />}
      {edit && <Setup item={edit} run={run} close={() => set(null)} />}
    </>
  )
}
const windows = [
  [1, '1 hour'],
  [24, '24 hours'],
  [72, '3 days'],
  [168, '7 days'],
] as const
// How late an automatic reply may still go out, for comments and messages that arrive
// late (a Meta outage, a backlog). Direct messages also keep Meta's own 24-hour window.
function ReplyWindow({ hours, run }: { hours: number; run: Task }) {
  const known = windows.some(([h]) => h === hours)
  return (
    <section className="panel settings">
      <div className="settingText">
        <label htmlFor="reply-window">
          <b>Answer late comments and messages for up to</b>
        </label>
        <small id="reply-window-hint">
          Anything that reaches MyChats later than this is skipped instead of answered.
        </small>
      </div>
      <select
        id="reply-window"
        aria-describedby="reply-window-hint"
        value={hours}
        onChange={(e) => {
          const reply_window_hours = Number(e.target.value)
          void run(async () => {
            await api('settings', { reply_window_hours })
          }, 'Reply window saved.')
        }}
      >
        {!known && <option value={hours}>{hours} hours</option>}
        {windows.map(([h, label]) => (
          <option key={h} value={h}>
            {label}
          </option>
        ))}
      </select>
    </section>
  )
}
