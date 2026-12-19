-- Call agenda (spec Section 13). Items a reviewer chose to discuss on the call, from coverage gaps,
-- flags, notes, or typed directly. Deterministic: the briefing always shows these, no AI step.
CREATE TABLE agenda_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type  text NOT NULL CHECK (source_type IN ('coverage','flag','note','manual')),
  source_key   text,
  title        text NOT NULL,
  detail       text,
  client_question text,
  position     integer NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','removed')),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agenda_items_open_source ON agenda_items (project_id, source_type, source_key) WHERE status <> 'removed' AND source_key IS NOT NULL;
CREATE INDEX agenda_items_project ON agenda_items (project_id, status, position);

-- Which coverage item or flag a client request came from, so either screen can show and undo it.
ALTER TABLE clarification_requests ADD COLUMN IF NOT EXISTS source_key text;
