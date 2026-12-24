// Real PostgreSQL only: a transaction started behind 100 waiting queries on each connection must
// still work and leave nothing open. Fails with postgres.js's default max_pipeline.
//   BURST_DB_URL=postgres://user@127.0.0.1:5432/any_db node --import tsx tests/pile-up.mjs
const url = process.env.BURST_DB_URL
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
  throw Error('Set BURST_DB_URL to a local database.')
globalThis.Deno = { env: { get: (name) => (name === 'SUPABASE_DB_URL' ? url : undefined) } }
const { sql } = await import('../supabase/functions/mychats/store.ts')
await Promise.all([sql`select pg_sleep(0.05)`, sql`select pg_sleep(0.05)`])
let bad = 0
for (let behind = 190; behind < 210; behind++) {
  const waiting = Array.from({ length: behind }, () => sql`select pg_sleep(0.001)`.execute())
  await sql.begin((tx) => tx`select 1`).catch((e) => (bad++, console.log(behind, e.code)))
  await Promise.all(waiting)
}
console.log(bad ? bad + ' transactions lost' : 'fine')
process.exit(bad ? 1 : 0)
