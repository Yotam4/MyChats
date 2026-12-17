import { useState } from 'react'
import { ArrowRight, ArrowUpRight, Copy, Link2, Settings2, Unplug } from 'lucide-react'
import { api, date, Dialog, endpoint, Icon, names, Status, usable, type Link, type Task } from './shared'
import {
  callback,
  instagramHandle,
  type InstagramLoginIssue,
} from '../supabase/functions/mychats/providers'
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
            {item.configured && (
              <div className="note">
                <b>Developer settings are saved.</b> These fields stay blank for security. Close this
                form to keep your settings. Replacing them requires webhook verification again.
              </div>
            )}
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
        <button className="primary">
          {ig && item.configured ? 'Replace configuration' : 'Save configuration'}
        </button>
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
  loginIssue,
  dismissIssue,
  run,
  selected,
  select,
  create,
}: {
  connections: Link[]
  loginIssue?: InstagramLoginIssue
  dismissIssue: () => void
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
  const showIssue = c === 'instagram' && item.configured && !!loginIssue
  function connect() {
    void run(async () => {
      const grant = await api<{ state: string; url: string }>('connect', { channel: c })
      if (c === 'instagram') dismissIssue()
      sessionStorage.setItem('oauth', JSON.stringify({ channel: c, state: grant.state }))
      location.assign(grant.url)
    })
  }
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
          {showIssue && (
            <div className="loginIssue" role="alert">
              <b>
                {item.connected ? 'Instagram reconnect failed' : 'Instagram connection wasn’t saved'}
              </b>
              {loginIssue === 'instagram_access' ? (
                <p>
                  Meta found your portfolio but denied access to its Instagram accounts (Meta 100). Your
                  app settings are saved. In{' '}
                  <a href="https://developers.facebook.com/apps/" target="_blank" rel="noreferrer">
                    Meta for Developers
                  </a>
                  , check your app role and the <b>instagram_basic</b> permission in the selected Unified
                  Login configuration.
                </p>
              ) : loginIssue === 'instagram_subscription' ? (
                <p>
                  Meta didn’t confirm webhook delivery. Check the callback and enable messages and
                  comments in the Instagram webhook settings, then reconnect.
                  {item.connected && ' Your previous connection is still saved.'}
                </p>
              ) : loginIssue === 'instagram_selection' ? (
                <p>
                  Meta didn’t return exactly one matching profile. Your developer settings are saved.
                  Restart login and share only @{instagramHandle} from the portfolio that owns it.
                </p>
              ) : (
                <p>
                  This login expired or was already used. Start a new login below and return to this tab
                  within 10 minutes.
                </p>
              )}
              <button className="link" onClick={dismissIssue}>
                Dismiss
              </button>
            </div>
          )}
          {!showIssue && <Icon channel={c} />}
          <div>
            {(!showIssue || item.connected) && <h2>{item.label || 'Connect ' + title}</h2>}
            {!showIssue && <p>{descriptions[c]}</p>}
            {c === 'instagram' && !item.connected && (
              <p>
                Share only{' '}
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
                  <b>Meta Unified Login</b> ·{' '}
                  {!item.connected && !showIssue && 'Developer settings saved. '}
                  MyChats reads your profile and posts, matches comments and sends private replies when
                  an automation is enabled.
                  {item.verified_at &&
                    !ready &&
                    loginIssue !== 'instagram_state' &&
                    ' Finish login in this browser tab within 10 minutes.'}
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
                  <button className="primary" onClick={connect}>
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
                    {ready && <button onClick={connect}>Reconnect {title}</button>}
                    <button
                      onClick={() => {
                        if (
                          confirm(
                            'Pause automations and remove this account token? Developer settings will be kept. Revoke consent with the provider too.',
                          )
                        )
                          void run(async () => {
                            await api('disconnect', { channel: c })
                            if (c === 'instagram') dismissIssue()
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
