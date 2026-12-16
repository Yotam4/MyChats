-- Each accepted prompt can have only one successor. The existing private
-- event outbox owns delivery, erasure and retention for the whole exchange.
set local lock_timeout = '3s';
alter table mychats.rules add column follow_gate text not null default 'off'
  check (follow_gate='off' or
    (follow_gate in ('he','en') and channel='instagram' and trigger='comment'));
alter table mychats.events
  add column gate_stage text check (gate_stage in ('open','check','follow','unknown','unlock')),
  add column gate_generation uuid,
  add column gate_nonce uuid,
  add column gate_button boolean not null default false,
  add column gate_parent uuid;

create unique index gate_one_child on mychats.events(gate_parent) where gate_parent is not null;
create unique index gate_one_opening on mychats.events(thread,rule_id,revision)
  where gate_stage='open';
create unique index gate_one_unlock on mychats.events(thread,rule_id,revision)
  where gate_stage='unlock';
create unique index gate_typed_code on mychats.events(thread,left(gate_nonce::text,8))
  where gate_nonce is not null;
