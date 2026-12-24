import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export const tuning = () =>
  readFileSync(
    'supabase/migrations/' +
      readdirSync('supabase/migrations').find((f) => f.endsWith('_optimize_workspace_reads.sql')),
    'utf8',
  )
// `db`: anything with exec(); a real PostgreSQL for the burst benchmark.
export async function schema(db = new PGlite()) {
  // The hosted extensions are outside this test. Emulate Vault with a disposable table.
  await db.exec(`
  create role anon; create role authenticated;
  create schema vault;create table vault.secrets(id uuid primary key, decrypted_secret text);
  create view vault.decrypted_secrets as select * from vault.secrets;
  create function vault.create_secret(s text) returns uuid language sql as $$ insert into vault.secrets values(gen_random_uuid(),s) returning id $$;
  create schema auth;create table auth.sessions(id uuid,user_id uuid);
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz);
 `)
  const migration = readFileSync('supabase/migrations/20261214083121_mychats.sql', 'utf8')
  await db.exec(
    migration
      .split('create extension')[0]
      .replace("encode(extensions.gen_random_bytes(32),'hex')", "'worker'"),
  )
  await db.exec(readFileSync('supabase/migrations/20261214085206_review_outcomes.sql', 'utf8'))
  const unified = readdirSync('supabase/migrations').find((f) =>
    f.endsWith('_instagram_unified_login.sql'),
  )
  await db.exec('begin;' + readFileSync('supabase/migrations/' + unified, 'utf8') + 'commit;')
  // Later migrations apply in filename order, each in its own transaction.
  for (const file of readdirSync('supabase/migrations')
    .sort()
    .filter((f) => f >= '20261217'))
    await db.exec('begin;' + readFileSync('supabase/migrations/' + file, 'utf8') + 'commit;')
  return db
}
export async function start(t) {
  const db = await schema()
  await db.exec('begin;' + tuning() + 'commit;')
  const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 3 })
  await socket.start()
  const conn = socket.getServerConn()
  const session = randomUUID(),
    user = randomUUID(),
    email = 'qa@example.test'
  const bearer =
    'Bearer fake.' + Buffer.from(JSON.stringify({ session_id: session })).toString('base64url') + '.fake'
  let handler
  const pending = []
  const env = {
    SUPABASE_DB_URL: 'postgres://postgres@' + conn + '/postgres',
    DB_CONNECTIONS: '1',
    SUPABASE_URL: 'https://test.invalid',
    SUPABASE_ANON_KEY: 'fixture',
    // No need to hold back a fake Instagram.
    MYCHATS_LOOKUP_GAP: '0',
  }
  globalThis.Deno = {
    env: { get: (name) => env[name] },
    serve: (f) => {
      handler = f
    },
  }
  globalThis.EdgeRuntime = { waitUntil: (p) => pending.push(p) }
  await import('../supabase/functions/mychats/index.ts')
  const { sql, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  t.after(async () => {
    await sql.end({ timeout: 1 })
    await socket.stop()
    await db.close()
  })
  const request = (action, body = {}, headers = { authorization: bearer }) =>
    handler(
      new Request('https://test.invalid/mychats/' + action, {
        method: 'POST',
        headers: { origin: 'https://mychats-psi.vercel.app', ...headers },
        body: JSON.stringify(body),
      }),
    )
  await sql`insert into auth.users(id,email,email_confirmed_at) values(${user},${email},now())`
  await sql`insert into auth.sessions values(${session},${user})`
  return {
    env,
    request,
    handler,
    email,
    user,
    session,
    bearer,
    sql,
    db,
    pending,
    saveSecret,
  }
}
