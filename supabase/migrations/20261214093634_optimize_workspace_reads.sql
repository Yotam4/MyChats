-- Upgrade an initially empty private workspace. Bound lock waits on future installs.
set local lock_timeout = '3s';

-- Count receipts by rule and cover the foreign key on rule deletion.
create index events_rule_status on mychats.events(rule_id, status);
create index states_by_channel on mychats.states(channel);

-- The feed is ordered by capture time, not the provider's event time.
-- UUIDs make the order deterministic for rows ingested in one transaction.
create index events_recent on mychats.events(created desc, id desc);
create index threads_recent on mychats.threads(updated desc, id desc);

-- The five-minute recovery job only examines in-flight requests.
create index events_in_flight on mychats.events(claimed) where status = 'sending';
