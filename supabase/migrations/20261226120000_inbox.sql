-- The Inbox shows who is waiting for an answer, and a reply by hand no longer turns a
-- person's automations off: only DMs they type while the owner is chatting are left alone.
set local lock_timeout = '3s';
alter table mychats.threads
  -- Everything they wrote up to here was answered by the owner, or needs no answer.
  add column handled timestamptz,
  -- The owner is chatting with them until then.
  add column quiet_until timestamptz;
-- Whoever was answered by hand before this doesn't wait again.
update mychats.threads t set handled = m.at
  from (select thread, max(occurred) as at from mychats.events
    where kind = 'manual' and status = 'accepted' group by thread) m
  where m.thread = t.id;
