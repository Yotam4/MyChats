import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Shared by the authenticated handler tests and the local-only browser smoke.
export async function historyFixture(t, captions = {}) {
  const { request, sql, saveSecret, email, pending, user } = await start(t)
  const token = await saveSecret(sql, { access: 'synthetic', unified: { account: '11' } })
  await sql`insert into mychats.operators(email) values(${email})`
  await sql`update mychats.channels set account='11',label='@fixture.brand',instagram_login='unified',verified_at=now(),token_secret=${token} where channel='instagram'`
  // More than a workspace of existing responses. The last receipt is deliberately old.
  await sql`insert into mychats.threads(channel,account,person,label,destination)
    select 'instagram','11',n::text,'fixture',n::text from generate_series(1,1802) n where n<=600 or n in (1700,1802)`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,created,status,provider_id)
    select id,person,case when person='1700' then 'manual' else 'comment' end,'25','',now(),
      now()-person::int * interval '1 minute',case when person='2' then 'unknown' else 'accepted' end,
      case when person<>'2' then 'receipt' end from mychats.threads`
  const before = async () =>
    (
      await sql`select count(*) as n, count(last_dm) as windows,
      (select count(*) from mychats.events) as events, (select count(*) from mychats.rules) as rules
      from mychats.threads`
    )[0]
  const initial = await before()
  assert.equal(+initial.rules, 0)
  const paging = (after) => ({
    cursors: { after },
    next: 'https://example.invalid/untrusted?after=' + after + '&access_token=do-not-forward',
  })
  const rows = Array.from({ length: 1802 }, (_, i) => {
    const id = String(i + 1)
    return {
      id,
      from: id === '1701' ? undefined : { id },
      text: 'מפה @fixture.reader · Map ' + id,
      hidden: id === '7',
      timestamp:
        id === '6' ? undefined : new Date(Date.now() - (id === '5' ? 8 : 1) * 86400000).toISOString(),
      replies:
        id === '4'
          ? undefined
          : {
              data:
                id === '1'
                  ? [{ from: { id: '11' } }]
                  : id === '2'
                    ? [{ from: { id: '19' } }]
                    : id === '3'
                      ? [{}]
                      : [],
              paging: id === '2' ? paging('r1') : undefined,
            },
    }
  })
  rows.splice(50, 0, rows[49])
  rows.splice(100, 0, rows[99])
  let mode = 'resume',
    limited = true,
    timeout = true,
    writes = 0,
    unexpected = 0
  const reads = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if ((init.method ?? 'GET') !== 'GET') {
      writes++
      throw Error('Write blocked')
    }
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    const u = new URL(url),
      path = u.pathname,
      after = u.searchParams.get('after')
    if (u.origin !== 'https://graph.facebook.com' || u.searchParams.has('access_token')) {
      unexpected++
      throw Error('Bad URL')
    }
    if (path === '/v27.0/11/media') {
      assert.match(u.searchParams.get('fields'), /owner,comments_count/)
      const owned = { owner: { id: '11' }, timestamp: '2026-12-01T12:00:00Z' }
      return Response.json({
        data: [
          { ...owned, id: '25', comments_count: 1943, caption: 'Large post • two interruptions' },
          { ...owned, id: '26', comments_count: 91, caption: 'Access lost on page two' },
          {
            id: '27',
            owner: { id: '99' },
            collaborators: [{ id: '11' }],
            caption: 'Creator-owned Collab',
          },
          { id: '28', caption: 'Missing owner' },
          {
            ...owned,
            id: '29',
            comments_count: 9,
            caption: captions[29] ?? 'Expired only • nested reply',
          },
          { ...owned, id: '30', caption: captions[30] ?? 'Access lost in reply chain' },
        ],
      })
    }
    reads.push([path, after])
    if (path === '/v27.0/26/comments')
      return after
        ? Response.json({}, { status: 403 })
        : Response.json({
            data: [rows[0], rows[4]],
            paging: paging('lost'),
          })
    if (path === '/v27.0/30/comments') return Response.json({ data: [{ ...rows[1], id: '300' }] })
    if (path === '/v27.0/300/replies') return Response.json({ error: { code: 10 } }, { status: 400 })
    if (path === '/v27.0/29/comments')
      return Response.json({ data: [{ ...rows[1], id: '290', timestamp: rows[4].timestamp }, rows[4]] })
    if (path === '/v27.0/290/replies' && after === 'r1') {
      // The only brand reply sits three levels down on page two.
      const brand = { id: '293', parent_id: '292', from: { id: '11' } }
      const child = { id: '292', parent_id: '291', from: { id: '48' }, replies: { data: [brand] } }
      return Response.json({
        data: [{ id: '291', parent_id: '290', from: { id: '42' }, replies: { data: [child] } }],
      })
    }
    if (path === '/v27.0/25/comments') {
      if (!after) limited = timeout = true
      assert.equal(u.searchParams.get('limit'), '50')
      if (mode === 'mismatch')
        return Response.json({ data: [rows[0]], paging: { ...paging('X'), cursors: { after: 'Y' } } })
      if (mode === 'denied') return Response.json({}, { status: 403 })
      if (mode === 'broken')
        return Response.json({ data: [rows[0]], paging: { next: 'https://example.invalid/' } })
      if (mode === 'cycle') return Response.json({ data: [rows[0]], paging: paging('X') })
      if (after === '650' && limited) {
        limited = false
        return Response.json({}, { status: 429 })
      }
      const n = Number(after)
      return Response.json({
        data: rows.slice(n, n + 50),
        paging: n + 50 < rows.length ? paging(String(n + 50)) : undefined,
      })
    }
    if (path === '/v27.0/2/replies') {
      if (timeout) {
        timeout = false
        throw new DOMException('offline', 'TimeoutError')
      }
      if (after === 'r1') return Response.json({ data: [{ from: { id: '12' } }], paging: paging('r2') })
      if (after === 'r2') return Response.json({ data: [{ from: { id: '11' }, parent_id: '2' }] })
    }
    unexpected++
    throw Error('Unrecognized request blocked')
  })
  return {
    request,
    sql,
    before,
    initial,
    pending,
    reads,
    setMode(value) {
      mode = value
    },
    counters() {
      return { writes, unexpected }
    },
  }
}
