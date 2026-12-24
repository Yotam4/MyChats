// How fast one worker sends, on a real PostgreSQL and a fake Instagram. No network.
//   BURST_DB_URL=postgres://user@127.0.0.1:5432/empty_db npm run benchmark:burst
// The database must be empty and disposable. META_MS is how long Instagram takes to answer.
import postgres from 'postgres'
import { schema, tuning } from './fixture.mjs'

const url = process.env.BURST_DB_URL
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
  throw Error('Set BURST_DB_URL to an empty local database.')
const META_MS = +(process.env.META_MS ?? 1000)
const WAITING = +(process.env.WAITING ?? 60)
const HISTORY = +(process.env.HISTORY ?? 5000)
const admin = postgres(url, { max: 1, onnotice: () => {} })
const db = { exec: (text) => admin.unsafe(text) }
await schema(db)
await db.exec('begin;' + tuning() + 'commit;')
const env = { SUPABASE_DB_URL: url, SUPABASE_URL: 'https://test.invalid' }
globalThis.Deno = { env: { get: (name) => env[name] } }
const { LIVE_BUDGET, drain, drainSoon, ingest, saveSecret, sql } =
  await import('../supabase/functions/mychats/store.ts')

let open = 0
let most = 0
let sent = []
globalThis.fetch = async (input, init = {}) => {
  const path = new URL(String(input)).pathname
  open++
  most = Math.max(most, open)
  await new Promise((done) => setTimeout(done, META_MS))
  open--
  sent.push(JSON.parse(init.body).recipient?.id ?? JSON.parse(init.body).recipient?.comment_id ?? path)
  return Response.json({ message_id: 'm' + Math.random(), id: 'c' + Math.random() })
}
const ref = await saveSecret(sql, { access: 'token' })
await sql`update mychats.channels set token_secret=${ref},account='11',label='@test',
  fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
  values('instagram','11','Map','dm','{map}','{}','phrase','Here is the map',50,true,now()-interval '1 minute')`
// An hour that already sent a lot: the hourly count reads these on every send.
await sql`insert into mychats.threads(channel,account,person,label,destination)
  select 'instagram','11','old'||i,'old'||i,'old'||i from generate_series(1,${HISTORY}::int) i`
await sql`insert into mychats.events(thread,external,kind,body,occurred,reply,status,claimed,finished)
  select id,'h'||person,'tap','',now(),'x','accepted',now()-random()*interval '59 minutes',now()
  from mychats.threads where person like 'old%'`
await sql`analyze`
let n = 0
const dm = () => {
  const p = 'p' + ++n
  return {
    channel: 'instagram',
    account: '11',
    person: p,
    destination: p,
    label: p,
    kind: 'dm',
    external: 'd' + p,
    media: '',
    body: 'map please',
    time: Date.now(),
  }
}
async function measure(name, work) {
  sent = []
  most = 0
  const cpu = process.cpuUsage()
  const started = performance.now()
  await work()
  const seconds = (performance.now() - started) / 1000
  const used = process.cpuUsage(cpu)
  const twice = sent.length - new Set(sent).size
  console.log(
    name.padEnd(34),
    String(sent.length).padStart(4) + ' sent in ' + seconds.toFixed(1) + ' s',
    '= ' + Math.round((sent.length / seconds) * 60) + ' a minute,',
    'most at once ' + most + ',',
    'CPU ' + ((used.user + used.system) / 1000 / sent.length).toFixed(1) + ' ms each,',
    'sent twice ' + twice,
  )
}
await ingest(Array.from({ length: WAITING }, dm))
await measure('One worker run, ' + WAITING + ' waiting', () => drain())
await sql`delete from mychats.events where status='queued'`
await measure('30 people at once, own webhooks', () =>
  Promise.all(
    Array.from({ length: 30 }, async () => {
      await ingest([dm()])
      await drainSoon()
    }),
  ),
)
// The hourly limit holds when many workers claim at the same moment: exactly five are left.
await sql`delete from mychats.events`
await sql`insert into mychats.events(thread,external,kind,body,occurred,reply,status,claimed)
  select id,'r'||person,'comment','',now(),'x','accepted',now()-interval '5 minutes'
  from mychats.threads where person like 'old%' order by person limit ${LIVE_BUDGET - 5}`
const [rule] = await sql`select id from mychats.rules`
await sql`insert into mychats.events(thread,external,kind,body,occurred,reply,status,rule_id)
  select id,'w'||person,'comment','',now(),'x','queued',${rule.id}
  from mychats.threads where person like 'old%' order by person desc limit 60`
await measure('Limit: 5 left, 12 workers', () => Promise.all(Array.from({ length: 12 }, () => drain())))
const over = sent.length - 5
await sql.end({ timeout: 1 })
await admin.end({ timeout: 1 })
if (over) throw Error('Sent ' + over + ' over the hourly limit')
