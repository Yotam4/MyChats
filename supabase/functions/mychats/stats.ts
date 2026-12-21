// Stats per automation, in people: one person counts once per step, however many times they
// commented or tapped. A step counts the people who commented in the range (the cohort).
import type { Range, Stats } from './engine.ts'
import { GATE_TAPS, type DB } from './store.ts'

const since = (range: Range) =>
  range === 'all' ? null : new Date(Date.now() - Number(range) * 86400000).toISOString()

// What a tap's answer says when it was not sent (store.ts answerTap). A DM automation's own
// trigger never gets these, so they tell a typed tap from a new message.
const TAP_REASONS = [
  'Link already sent',
  'Already checking',
  'Automation turned off',
  'Button no longer in this automation',
  'Stopped after ' + GATE_TAPS + ' taps',
]

// The automation's events in the range, each marked as its trigger or a tap. A typed button
// title arrives as a DM: on a comment automation any DM is a tap; on a DM automation with an
// opening message, a DM answered with a follow check or the link (or a tap's reason) is one.
const events = (db: DB, rule: string | null, from: string | null) => db`
  select e.id, e.rule_id, e.thread, e.kind, e.step, e.status, e.reason, e.choice, e.created,
    (e.kind = r.trigger and not t.tap) as trigger, t.tap
  from mychats.events e join mychats.rules r on r.id = e.rule_id
  -- coalesce: a row without a step or reason is no tap (not unknown).
  cross join lateral (select coalesce(e.kind = 'tap' or e.kind = 'dm' and (r.trigger = 'comment'
    or jsonb_typeof(r.steps -> 'open') = 'object'
      and (e.step in ('gate', 'final') or e.step is null and e.reason = any(${TAP_REASONS}))), false) as tap) t
  where (${rule}::uuid is null or e.rule_id = ${rule}::uuid)
    and (${from}::timestamptz is null or e.created >= ${from}::timestamptz)`

// The list's three numbers for every automation: last 30 days.
export async function overview(db: DB) {
  const from = since('30')
  const rows = await db`
    with ev as (${events(db, null, from)}),
    cohort as (select distinct rule_id, thread from ev where trigger)
    select c.rule_id as id, count(distinct c.thread)::int as commented,
      count(distinct c.thread) filter (where exists (select 1 from ev d where d.rule_id = c.rule_id
        and d.thread = c.thread and d.trigger and d.status = 'accepted'))::int as dm,
      count(distinct c.thread) filter (where exists (select 1 from ev d join mychats.links l on l.event = d.id
        where d.rule_id = c.rule_id and d.thread = c.thread and l.first_click is not null))::int as clicked
    from cohort c group by c.rule_id`
  return rows.map((r) => ({ ...r })) as { id: string; commented: number; dm: number; clicked: number }[]
}

export async function detail(db: DB, rule: string, range: Range) {
  const from = since(range)
  const [row] = await db`
    with ev as materialized (${events(db, rule, from)}),
    cohort as (select distinct thread from ev where trigger),
    mine as (select * from ev where thread in (select thread from cohort)),
    got_dm as (select distinct thread from mine where trigger and status = 'accepted'),
    got_link as (select distinct thread from mine where step = 'final' and status = 'accepted'),
    clicks as (select e.thread, e.choice, e.step, l.url, l.clicks from mine e
      join mychats.links l on l.event = e.id where l.first_click is not null),
    asked as (select distinct thread from mine where step in ('follow', 'again') and status = 'accepted')
    select
      (select count(*) from cohort)::int as commented,
      (select count(*) from got_dm)::int as dm,
      (select count(distinct thread) from mine where tap)::int as tapped,
      (select count(*) from got_link)::int as link,
      (select count(distinct thread) from clicks)::int as clicked,
      (select count(*) from asked)::int as asked,
      (select count(*) from asked where thread in (select thread from got_link))::int as followed,
      (select count(*) from mine where kind = 'public' and status = 'accepted')::int as public,
      (select count(*) from mine where kind = 'followup' and step = 'remind' and status = 'accepted')::int as reminders,
      (select count(*) from mine where kind = 'followup' and step = 'nudge' and status = 'accepted')::int as nudges,
      (select count(distinct thread) from clicks where step = 'nudge')::int as nudge_clicked,
      coalesce((select json_agg(x order by x.choice) from (
        select coalesce(f.choice, 0) as choice, count(distinct f.thread)::int as people,
          count(distinct c.thread)::int as clicked
        from mine f left join clicks c on c.thread = f.thread and coalesce(c.choice, 0) = coalesce(f.choice, 0)
        where f.step = 'final' and f.status = 'accepted' group by 1) x), '[]') as choices,
      coalesce((select json_agg(x order by x.people desc, x.url) from (
        select url, count(distinct thread)::int as people, sum(clicks)::int as clicks
        from clicks group by url) x), '[]') as links,
      -- Why people got no DM: their own trigger's reason, once per person.
      coalesce((select json_agg(x order by x.people desc, x.reason) from (
        select coalesce(case when status in ('queued', 'sending') then 'Still sending' end, reason, 'Not sent') as reason,
          count(distinct thread)::int as people
        from mine where trigger and status <> 'accepted' and thread not in (select thread from got_dm)
        group by 1) x), '[]') as skipped`
  return row as unknown as Stats
}
