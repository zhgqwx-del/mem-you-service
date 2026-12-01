CREATE TABLE record_feedback (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  subject_id text NOT NULL,
  client_operation_id text NOT NULL,
  request_hash text NOT NULL,
  requested boolean NOT NULL,
  operation_id text UNIQUE REFERENCES record_receipts (operation_id),
  phase text NOT NULL DEFAULT 'ready' CHECK (phase IN (
    'ready', 'creating_session', 'session_ready', 'posting_turn', 'turn_known', 'finished'
  )),
  session_id text UNIQUE,
  turn_id text UNIQUE,
  outcome jsonb,
  PRIMARY KEY (tenant_id, owner_id, client_operation_id),
  CHECK (requested OR phase = 'ready'),
  CHECK (phase = 'ready' OR operation_id IS NOT NULL),
  CHECK ((session_id IS NOT NULL) = (phase IN ('session_ready', 'posting_turn', 'turn_known', 'finished'))),
  CHECK ((turn_id IS NOT NULL) = (phase IN ('turn_known', 'finished'))),
  CHECK ((outcome IS NOT NULL) = (phase = 'finished'))
);
