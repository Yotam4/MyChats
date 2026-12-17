-- Steps: an opening message with a button, an optional follow gate, and a final message with links.
set local lock_timeout = '3s';
-- {open:{text,button}|null, gate:{text,button,again}|null, final:{links:[{label,url}]}}.
-- Null keeps the one-message automation. The final text stays in `reply`.
alter table mychats.rules add column steps jsonb;

alter table mychats.events drop constraint events_kind_check;
alter table mychats.events add constraint events_kind_check
  check (kind in ('comment','dm','manual','tap'));
alter table mychats.events
  -- Which message of the automation this send is. 'gate' is a follow check that picks
  -- the follow message or the link when it runs.
  add column step text check (step in ('open','follow','again','final','gate')),
  -- The buttons that go with the reply text, as queued.
  add column message jsonb;

-- Where each person is in an automation's steps.
create table mychats.flows (
  thread uuid not null references mychats.threads on delete cascade,
  rule_id uuid not null references mychats.rules on delete cascade,
  stage text not null check (stage in ('opened','gating','done','quiet')),
  -- Taps on "I followed" since the opening message (5 at most get an answer).
  taps smallint not null default 0,
  started timestamptz not null default now(),
  updated timestamptz not null default now(),
  primary key (thread, rule_id)
);
create index flows_rule on mychats.flows(rule_id);
alter table mychats.flows enable row level security;
revoke all on mychats.flows from public, anon, authenticated;
-- One follow check waiting per person and automation: a second tap meanwhile is not counted.
create unique index one_gate_per_flow on mychats.events(thread, rule_id)
  where step = 'gate' and status in ('queued','sending');

alter table mychats.channels
  -- Webhook fields subscribed at connect; null for connections made before this change.
  add column fields text,
  -- Instagram refused buttons in a private reply: send those as text from now on.
  add column buttons_rejected timestamptz,
  -- The follow check failed for a permission reason; cleared by the next check that works.
  add column follow_issue text;
