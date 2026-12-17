-- The send queue's order is live (lane 0), then follow-ups (lane 2: they have a 24-hour
-- deadline), then catch-up (lane 1). This index matches claim()'s `order by lane = 1, lane, ...`
-- so taking the next message stays an index scan, with thousands of follow-ups waiting.
create index events_due_order on mychats.events((lane = 1), lane, action, occurred, id)
  where status = 'queued';
drop index mychats.events_due;
