import { useState } from 'react'
import { ArrowRight, ArrowUpRight, Copy, Link2, Settings2, Unplug } from 'lucide-react'
import { api, date, Dialog, endpoint, Icon, names, Status, usable, type Link, type Task } from './shared'
import { origin } from '../supabase/functions/mychats/providers'
const instructions = {
  instagram:
    'Use a public professional account. Add Instagram Login, request basic, manage comments and manage messages. Subscribe to comments and messages.',
  facebook:
    'Use Facebook Login with Page list, metadata and messaging permissions. Subscribe to Page messages. Sign in as a manager of the selected Page.',
  tiktok:
    'Request Business Messaging access and complete the data privacy review. Use a dedicated developer app. Connecting registers the direct message webhook for that app.',
}
function CopyField({ title, value }: { title: string; value: string }) {
  const [ok, set] = useState(false)
  return (
    <label>
      {title}
      <div className="line">
        <input readOnly value={value} onClick={(e) => e.currentTarget.select()} />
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
function connect(item: Link, run: Task) {
  void run(async () => {
    const grant = await api<{ state: string; url: string }>('connect', { channel: item.channel })
    sessionStorage.setItem('oauth', JSON.stringify({ channel: item.channel, state: grant.state }))
    location.assign(grant.url)
  })
}
function Setup({ item, run, close }: { item: Link; run: Task; close: () => void }) {
  const c = item.channel,
    tt = c === 'tiktok'
  const [verify] = useState(() => crypto.randomUUID().replaceAll('-', ''))
  return (
    <Dialog title={names[c] + ' developer settings'} onClose={close}>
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
        <p>
          Register a developer app once for this workspace. After that, anyone with workspace access can
          sign in with {names[c]}. {instructions[c]}
        </p>
        <a
          href={tt ? 'https://business-api.tiktok.com/portal/' : 'https://developers.facebook.com/apps/'}
          target="_blank"
          rel="noreferrer"
        >
          Open developer dashboard <ArrowUpRight size={15} />
        </a>
        <CopyField title="OAuth redirect URL" value={origin + '/'} />
        <CopyField title="Webhook callback URL" value={endpoint + '/hooks/' + c} />
        {!tt && <CopyField title="Verification token · copy before saving" value={verify} />}
        <div className="pair">
          <label>
            {c === 'instagram' ? 'Instagram app ID' : 'App ID'}
            <input name="appId" required inputMode="numeric" pattern="[0-9]+" />
          </label>
          <label>
            {c === 'instagram' ? 'Instagram app secret' : 'App secret'}
            <input name="secret" type="password" autoComplete="off" required minLength={10} />
          </label>
        </div>
        {c === 'instagram' && (
          <label>
            Webhook signing secret, if different
            <input
              name="signingSecret"
              type="password"
              autoComplete="off"
              placeholder="Defaults to Instagram app secret"
            />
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
  if (item.connected)
    return item.issue || (item.expires && Date.parse(item.expires) <= Date.now())
      ? 'Reconnect'
      : 'Verify webhook'
  return item.configured ? 'Ready for login' : 'Setup required'
}
export default function Connections({
  connections,
  run,
  selected,
  select,
  create,
}: {
  connections: Link[]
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
          </div>
          {item.issue && <p className="error">{item.issue}</p>}
          {!item.configured ? (
            <div className="stack">
              <p>
                Register your developer app once. Then you can sign in with {title} each time you
                connect.
              </p>
              <button className="primary" onClick={() => set(item)}>
                <Settings2 size={16} />
                Set up {title}
              </button>
            </div>
          ) : (
            <>
              {item.connected && <Status active={ready}>{status(item)}</Status>}
              {pending && (
                <p>Verify the webhook URL and token in Meta, then refresh to enable automations.</p>
              )}
              {ready ? (
                <button className="primary" onClick={create}>
                  Create automation <ArrowRight size={16} />
                </button>
              ) : (
                <>
                  {!item.connected && (
                    <p>
                      Sign in to {title} and approve access. MyChats will subscribe to new{' '}
                      {c === 'instagram' ? 'comments and messages' : 'messages'}.
                    </p>
                  )}
                  <button className="primary" onClick={() => connect(item, run)}>
                    <Link2 size={16} />
                    {(item.connected ? 'Reconnect ' : 'Continue with ') + title}
                  </button>
                </>
              )}
              <small>
                {c !== 'tiktok' &&
                  (item.verified_at ? 'Callback verified · ' : 'Callback unverified · ')}
                {item.received_at ? 'Last inbound ' + date(item.received_at) : 'No inbound events yet'}
                {item.expires ? ' · Token expires ' + date(item.expires) : ''}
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
      {edit && <Setup item={edit} run={run} close={() => set(null)} />}
    </>
  )
}
