import { useState } from 'react'
import { ArrowUpRight, Copy, Link2, Settings2, Unplug } from 'lucide-react'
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
          onClick={async () => {
            await navigator.clipboard.writeText(value)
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
export default function Connections({ connections, run }: { connections: Link[]; run: Task }) {
  const [edit, set] = useState<Link | null>(null)
  return (
    <div className="stack">
      {connections
        .slice()
        .sort((a, b) => (a.channel === 'instagram' ? -1 : b.channel === 'instagram' ? 1 : 0))
        .map((item) => {
          const channel = item.channel
          return (
            <section className="panel connect" key={channel}>
              <div className="line">
                <Icon channel={channel} />
                <h3>{names[channel]}</h3>
                <Status active={usable(item)}>
                  {usable(item)
                    ? 'Connected'
                    : item.connected
                      ? !item.issue && channel !== 'tiktok' && !item.verified_at && !item.received_at
                        ? 'Verify webhook'
                        : 'Reconnect'
                      : item.configured
                        ? 'Ready for login'
                        : 'Setup required'}
                </Status>
              </div>
              <p>
                {item.label ||
                  {
                    instagram: 'Post and Reel comments, private replies and incoming DMs.',
                    tiktok: 'Incoming direct messages only for accounts registered in Israel.',
                    facebook: 'Incoming Messenger conversations on a Facebook Page.',
                  }[channel]}
              </p>
              {item.issue && <p className="error">{item.issue}</p>}
              {item.configured && (
                <small>
                  {channel !== 'tiktok' &&
                    (item.verified_at ? 'Callback verified · ' : 'Callback unverified · ')}
                  {item.received_at ? 'Last inbound ' + date(item.received_at) : 'No inbound events yet'}
                  {item.expires ? ' · Token expires ' + date(item.expires) : ''}
                </small>
              )}
              <div className="line wrap">
                {item.configured && (
                  <button className="primary" onClick={() => connect(item, run)}>
                    <Link2 size={16} />
                    {(item.connected ? 'Reconnect ' : 'Continue with ') + names[channel]}
                  </button>
                )}
                {!item.connected && (
                  <button className={item.configured ? '' : 'primary'} onClick={() => set(item)}>
                    <Settings2 size={16} />
                    {item.configured ? 'Developer settings' : 'Set up ' + names[channel]}
                  </button>
                )}
                {item.connected && (
                  <button
                    onClick={() => {
                      if (
                        confirm(
                          'Pause automations and remove this account token? Developer settings will be kept. Revoke consent with the provider too.',
                        )
                      )
                        void run(async () => {
                          await api('disconnect', { channel })
                        }, 'Account disconnected. Automations paused.')
                    }}
                  >
                    <Unplug size={16} />
                    Disconnect
                  </button>
                )}
              </div>
            </section>
          )
        })}
      {edit && <Setup item={edit} run={run} close={() => set(null)} />}
    </div>
  )
}
