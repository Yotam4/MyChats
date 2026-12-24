// A viral post, replayed through the real webhook: signed comments, DMs, taps, follow checks,
// links and public replies, by several workers on one real PostgreSQL. Instagram is fake: slow,
// sometimes failing, sometimes delivering a webhook twice. No network.
//   BURST_DB_URL=postgres://user@127.0.0.1:5432/empty_db npm run benchmark:stress
import { fork } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { schema, tuning } from './fixture.mjs'

const url = process.env.BURST_DB_URL
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
  throw Error('Set BURST_DB_URL to an empty local database.')
const num = (name, value) => +(process.env[name] ?? value)
const SECRET = 'stress-secret'
const between = (a, b) => a + Math.random() * (b - a)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

if (process.send) await worker()
else await parent()

// One edge worker: its own code, connections and processor time.
async function worker() {
  let handler
  let busy = 0
  const env = {
    SUPABASE_DB_URL: url,
    SUPABASE_URL: 'https://test.invalid',
    SUPABASE_ANON_KEY: 'x',
    ...(process.env.DB_CONNECTIONS ? { DB_CONNECTIONS: process.env.DB_CONNECTIONS } : {}),
  }
  globalThis.Deno = { env: { get: (name) => env[name] }, serve: (f) => (handler = f) }
  globalThis.EdgeRuntime = {
    waitUntil: (p) => {
      busy++
      p.catch((e) => process.send({ crash: String(e.code ?? '') + ' ' + e.message })).finally(
        () => busy--,
      )
    },
  }
  console.error = (...a) => process.send({ crash: a.join(' ').slice(0, 200) })
  globalThis.fetch = async (input, init = {}) => {
    const at = Date.now()
    const path = new URL(String(input)).pathname
    if (!init.body) {
      await sleep(between(400, 1500))
      // A person's number decides whether they follow: 6 in 10 do.
      return Response.json({ is_user_follow_business: +path.match(/(\d+)$/)[1] % 10 < 6 })
    }
    const body = JSON.parse(init.body)
    await sleep(between(1500, 3500))
    const fault = Math.random()
    if (fault < 0.01) return new Response('<html>503</html>', { status: 503 })
    if (fault < 0.02) return Response.json({ error: { code: 2, is_transient: true } }, { status: 500 })
    process.send({ sent: { at, to: body.recipient?.comment_id ?? body.recipient?.id ?? path, body } })
    return Response.json({ message_id: randomUUID(), id: randomUUID() })
  }
  await import('../supabase/functions/mychats/index.ts')
  process.on('message', async (m) => {
    if (m === 'stop') return process.send({ cpu: process.cpuUsage(), busy }, () => process.exit())
    const started = Date.now()
    const res = await handler(
      new Request('https://test.invalid/mychats/' + m.path, {
        method: 'POST',
        headers: m.headers,
        body: m.body,
      }),
    )
    process.send({ answered: Date.now() - started, status: res.status, path: m.path })
  })
  process.send('ready')
}

async function parent() {
  const WORKERS = num('WORKERS', 6)
  const COMMENTS = num('COMMENTS', 600)
  const DMS = num('DMS', 600)
  const SPREAD = num('SPREAD', 25) * 1000
  const LIMIT = num('LIMIT', 80) * 1000
  // One connection: the migrations open their own transactions.
  const admin = postgres(url, { max: 1, onnotice: () => {} })
  await schema({ exec: (text) => admin.unsafe(text) })
  await admin.unsafe(tuning())
  // The hosted project's network extension: a wake-up reaches some worker.
  await admin.unsafe(`create schema net;
    create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language plpgsql as
    $$ begin perform pg_notify('wake', ''); return 1; end $$;
    update mychats.runtime set endpoint='x'`)
  const secret = async (v) => (await admin`select vault.create_secret(${JSON.stringify(v)}) as id`)[0].id
  await admin`update mychats.channels set account='11',label='@test',verified_at=now(),
    token_secret=${await secret({ access: 't' })},app_secret=${await secret({ secret: SECRET, verify: 'v' })},
    fields='messages,comments,messaging_postbacks',expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'Tap for the map', button: 'Send it' },
    gate: { text: 'Follow us', button: 'I followed', again: 'Not yet' },
    final: { links: [{ label: 'Map', url: 'https://example.com/map' }] },
  }
  await admin`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,public_replies,updated)
    values('instagram','11','Post','comment','{map}','{}','phrase','Here is the map',50,true,${admin.json(steps)},'{Sent you a DM}',now()-interval '1 minute'),
    ('instagram','11','DM','dm','{hello}','{}','phrase','Hi there',50,true,null,'{}',now()-interval '1 minute')`

  // Older activity, as in a real workspace: an empty database has no statistics to plan with.
  await admin.unsafe(`insert into mychats.threads(channel,account,person,label,destination)
      select 'instagram','11','old'||i,'x','x' from generate_series(1,3000) i;
    insert into mychats.events(thread,external,kind,body,occurred,created,reply,status,claimed,finished,action)
      select id,'o'||person,k,'',now()-interval '1 day',now()-interval '1 day','x','accepted',now()-interval '1 day',now(),
        case when k='public' then 'public' else 'private' end
      from mychats.threads, unnest('{comment,public,tap}'::text[]) k;
    analyze`)

  const born = new Map() // what someone is waiting for -> since when
  const waits = { opening: [], public: [], dm: [], tap: [] }
  const seen = new Map()
  const answers = []
  const problems = new Map()
  const problem = (text) => problems.set(text, (problems.get(text) ?? 0) + 1)
  let twice = 0
  let sends = 0
  let cpu = 0
  let inFlight = 0
  const pool = []
  let over = false
  const post = (path, body, headers) => {
    if (over) return
    inFlight++
    pool[Math.floor(Math.random() * pool.length)].send({ path, body, headers })
  }
  const hook = (entry) => {
    const body = JSON.stringify({ object: 'instagram', entry: [{ id: '11', ...entry }] })
    const headers = {
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex'),
    }
    post('hooks/instagram', body, headers)
    if (Math.random() < 0.05) setTimeout(() => post('hooks/instagram', body, headers), 300)
  }
  const talk = (person, extra) =>
    hook({
      messaging: [{ sender: { id: person }, recipient: { id: '11' }, timestamp: Date.now(), ...extra }],
    })
  function onSent({ at, to, body }) {
    sends++
    const text = body.message?.text ?? body.message?.attachment?.payload?.text ?? body.message
    const key = to + '|' + text
    if (seen.has(key)) twice++
    seen.set(key, at)
    const publicly = String(to).endsWith('/replies')
    const comment = body.recipient?.comment_id ?? (publicly ? to.split('/').at(-2) : null)
    if (publicly) return void waits.public.push(at - born.get(comment))
    if (comment) {
      waits.opening.push(at - born.get(comment))
      if (Math.random() < 0.8)
        setTimeout(
          () => {
            const person = comment.slice(1)
            born.set('t' + person, Date.now())
            const payload = body.message.attachment.payload.buttons[0].payload
            talk(person, { postback: { mid: randomUUID(), title: 'Send it', payload } })
          },
          between(1000, 4000),
        )
      return
    }
    const person = body.recipient.id
    if (born.has('t' + person)) waits.tap.push(at - born.get('t' + person))
    else waits.dm.push(at - born.get('d' + person))
  }
  for (let i = 0; i < WORKERS; i++) {
    const child = fork(process.argv[1], { execArgv: ['--import', 'tsx'], env: process.env })
    await new Promise((ready) => child.once('message', ready))
    child.on('message', (m) => {
      if (m.sent) onSent(m.sent)
      if (m.crash) problem(m.crash)
      if (m.cpu) cpu += (m.cpu.user + m.cpu.system) / 1000
      if (m.status) {
        inFlight--
        if (m.path !== 'recover') answers.push(m.answered)
        if (m.status !== 200) problem('answer ' + m.status + ' to ' + m.path)
      }
    })
    pool.push(child)
  }
  const [{ s: key }] = await admin`select s.decrypted_secret as s from mychats.runtime r
    join vault.decrypted_secrets s on s.id=r.worker_secret`
  let wakes = 0
  const recover = () => post('recover', '{}', { 'x-worker-secret': key })
  const ears = await admin.listen('wake', () => (wakes++, recover()))
  const minute = setInterval(recover, 60000)

  const started = Date.now()
  const base = 1000000
  for (let i = 0; i < COMMENTS; i++)
    setTimeout(() => {
      const person = String(base + i)
      born.set('c' + person, Date.now())
      const value = {
        id: 'c' + person,
        from: { id: person, username: 'u' + person },
        media: { id: '25' },
        text: 'map',
      }
      hook({ time: Date.now(), changes: [{ field: 'comments', value }] })
    }, Math.random() * SPREAD)
  for (let i = 0; i < DMS; i++)
    setTimeout(() => {
      const person = String(5 * base + i)
      born.set('d' + person, Date.now())
      talk(person, { message: { mid: 'd' + person, text: 'hello' } })
    }, Math.random() * SPREAD)

  let most = 0
  let connections = 0
  let quiet = 0
  while (Date.now() - started < LIMIT && quiet < 4) {
    await sleep(1000)
    const [now] =
      await admin`select count(*) filter (where status='queued' and coalesce(next_attempt,now())<=now())::int as due,
      count(*) filter (where status='sending')::int as sending,
      (select count(*)::int from pg_stat_activity where datname=current_database()) as c from mychats.events`
    most = Math.max(most, now.due)
    connections = Math.max(connections, now.c)
    quiet = Date.now() - started > SPREAD + 5000 && !now.due && !now.sending && !inFlight ? quiet + 1 : 0
  }
  const seconds = Math.round((Date.now() - started) / 1000 - quiet)
  clearInterval(minute)
  await ears.unlisten()
  over = true
  for (const c of pool) c.send('stop')
  await sleep(500)
  const at = (list, q) => {
    const sorted = [...list].sort((a, b) => a - b)
    return sorted.length
      ? (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] / 1000).toFixed(1)
      : '-'
  }
  console.log(`${COMMENTS} comments and ${DMS} DMs in ${SPREAD / 1000} s, ${WORKERS} workers`)
  console.log(`${sends} messages sent in ${seconds} s, ${twice} twice, ${wakes} wake-ups`)
  for (const [name, list] of Object.entries({ 'webhook answer': answers, ...waits }))
    console.log(
      `  ${name.padEnd(15)} ${String(list.length).padStart(5)}  half within ${at(list, 0.5)} s, 95% ${at(list, 0.95)} s, worst ${at(list, 1)} s`,
    )
  console.log(
    `most waiting at once ${most}, connections ${connections}, CPU ${(cpu / sends).toFixed(1)} ms a message`,
  )
  console.log(
    await admin`select kind,status,reason,count(*)::int as n from mychats.events
    where external not like 'oold%' group by 1,2,3 order by 1,2,3`.then((r) =>
      r.map((x) => `  ${x.kind} ${x.status} ${x.reason ?? ''}: ${x.n}`).join('\n'),
    ),
  )
  const missing =
    COMMENTS +
    DMS -
    (
      await admin`select count(*)::int as n from mychats.events where kind in ('comment','dm') and external not like 'oold%'`
    )[0].n
  console.log('webhooks never stored: ' + missing)
  console.log('problems:', problems.size ? Object.fromEntries(problems) : 'none')
  await admin.end({ timeout: 1 })
}
