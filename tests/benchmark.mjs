// No network. Replay the actual workspace reads against synthetic PostgreSQL rows.
import { schema, tuning } from './fixture.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const db = await schema()
try {
  await db.exec(`
 update mychats.channels set account='account' where channel='instagram';
 insert into mychats.rules(id,channel,account,name,trigger,mode,keywords,exclusions,reply,priority)
 select md5('rule'||i)::uuid,'instagram','account','Example '||i,'dm','exact',array['link'],'{}','Example',50
 from generate_series(1,40) i;
 insert into mychats.threads(id,channel,account,person,label,destination,updated)
 select md5('thread'||i)::uuid,'instagram','account',i,i,i,now()-i*interval '1 minute'
 from generate_series(0,1999) i;
 insert into mychats.events(thread,rule_id,external,kind,body,occurred,created,status)
 select md5('thread'||(i%2000))::uuid,md5('rule'||(i%40+1))::uuid,i,'dm','Where is the map?',now(),now()-i*interval '1 second',
 case when i%3=0 then 'skipped' else 'accepted' end
 from generate_series(1,20000) i;
 analyze mychats.events;
 analyze mychats.threads;
 analyze mychats.rules;
 analyze mychats.channels;
 `)
  const source = readFileSync('supabase/functions/mychats/index.ts', 'utf8')
    .split('async function workspace(')[1]
    .split('async function api(')[0]
  const reads = [...source.matchAll(/sql`([^`]+)`/g)].map((m) => m[1])
  assert.equal(reads.length, 2)
  const explain = async (query) => {
    const report = await db.query('explain (analyze, buffers, timing off, format json) ' + query)
    return report.rows[0]['QUERY PLAN'][0]
  }
  async function measure() {
    for (const [i, query] of reads.entries()) {
      const runs = []
      await explain(query)
      for (let j = 0; j < 5; j++) runs.push(await explain(query))
      const med = runs.sort((a, b) => a['Execution Time'] - b['Execution Time'])[2]
      const indexes = new Set()
      function walk(plan) {
        if (plan['Index Name']) indexes.add(plan['Index Name'])
        for (const node of plan.Plans || []) walk(node)
      }
      walk(med.Plan)
      console.log(
        i ? 'Activity' : 'Summary',
        med['Execution Time'] + ' ms',
        'shared hits',
        med.Plan['Shared Hit Blocks'],
        [...indexes].join(', '),
      )
    }
  }
  const snapshots = async () => Promise.all(reads.map(async (query) => (await db.query(query)).rows[0]))
  const before = await snapshots()
  assert.equal(before[0].rules.length, 40)
  assert.equal(before[1].events.length, 500)
  assert.ok(before[1].threads.length >= 500)
  console.log('Before migration')
  await measure()
  await db.exec('begin;' + tuning() + 'commit;')
  console.log('After migration')
  await measure()
  assert.deepEqual(await snapshots(), before)
  console.log('Returned records and ordering match.')
} finally {
  await db.close()
}
