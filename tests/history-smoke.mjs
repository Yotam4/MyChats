// Local-only harness. Serve the built UI with a synthetic session. No
// production endpoints or HTTP writes are reachable from this fixture.
import { mock } from 'node:test'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { historyFixture } from './history-fixture.mjs'

const host = '127.0.0.1'
const bridge = `
  sessionStorage.setItem('session','synthetic')
  const local = window.fetch.bind(window)
  window.fetch = async (url, init) => {
    const action = url.split('/').at(-1)
    if (!['workspace','media','preview'].includes(action)) throw Error('Read-only smoke fixture')
    return local('/fixture/'+action+'?'+new URLSearchParams({body:init.body}),{signal:init.signal})
  }
`
const html = readFileSync('dist/index.html', 'utf8')
  .replace('<head>', '<head><script src="/fixture.js"></script>')
  .replace('<title>', '<title>Local fixture · ')
const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml' }
export function historyServer({ request, counters, pending }) {
  const server = createServer(async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    )
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'GET' || req.headers.host !== host + ':' + server.address().port)
      return res.writeHead(403).end()
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://' + host)
      if (pathname === '/')
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
      if (pathname === '/fixture.js') return res.writeHead(200, { 'Content-Type': types.js }).end(bridge)
      if (pathname === '/counts')
        return res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ ...counters(), jobs: pending.length }))
      if (/^\/fixture\/(workspace|media|preview)$/.test(pathname)) {
        const action = pathname.slice('/fixture/'.length)
        const body = action === 'media' ? { readOnly: true } : JSON.parse(searchParams.get('body'))
        const response = await request(action, body)
        return res
          .writeHead(response.status, { 'Content-Type': 'application/json' })
          .end(await response.text())
      }
      if (pathname === '/mark.svg' || /^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(pathname)) {
        const file = readFileSync('dist' + pathname)
        return res.writeHead(200, { 'Content-Type': types[pathname.split('.').at(-1)] }).end(file)
      }
      res.writeHead(404).end()
    } catch {
      res.writeHead(500).end()
    }
  })
  return server
}

if (import.meta.main) {
  const port = 4179
  let cleanup
  const { request, counters, pending } = await historyFixture({
    mock,
    after: (fn) => {
      cleanup = fn
    },
  })
  const server = historyServer({ request, counters, pending })
  server.listen(port, host, () =>
    console.log('Synthetic workspace ready at http://' + host + ':' + port + '/ • Open Recovery'),
  )
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () =>
      server.close(async () => {
        console.log({ ...counters(), jobs: pending.length })
        await cleanup()
        mock.restoreAll()
      }),
    )
}
