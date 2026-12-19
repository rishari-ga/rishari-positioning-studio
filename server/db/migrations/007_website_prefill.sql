-- Drafts made from a client's own website (intake review, Dec 2026).
-- The client asks for it; the app reads their homepage and a few key pages and drafts answers they then confirm.
CREATE TABLE website_prefills (
  project_id        uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  url               text NOT NULL,
  status            text NOT NULL CHECK (status IN ('running','done','failed')),
  pages             jsonb NOT NULL DEFAULT '[]',   -- addresses actually read
  draft             jsonb,                          -- what the AI drafted, kept for Rishari's reference
  drafted           jsonb NOT NULL DEFAULT '[]',   -- labels of what was filled in for the client
  message           text,
  generation_job_id uuid REFERENCES generation_jobs(id),
  requested_by      uuid REFERENCES users(id),
  applied_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Marks products and customer types that started as a website draft until the client saves them.
ALTER TABLE offers ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE customer_groups ADD COLUMN IF NOT EXISTS source text;
