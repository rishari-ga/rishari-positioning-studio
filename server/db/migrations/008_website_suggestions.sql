-- Website drafts keep a list of what the client had already answered, so the website screen can say so
-- and each of those questions can show the website's version next to the client's answer.
ALTER TABLE website_prefills ADD COLUMN IF NOT EXISTS kept jsonb NOT NULL DEFAULT '[]'::jsonb;

-- "How do you know this?" takes more than one answer (Corey, Dec 19, 2026). evidence_status keeps the strongest
-- one chosen, so coverage and checks read it as before; evidence_sources keeps every choice.
ALTER TABLE answers ADD COLUMN IF NOT EXISTS evidence_sources text[] NOT NULL DEFAULT '{}';
ALTER TABLE answer_revisions ADD COLUMN IF NOT EXISTS evidence_sources text[] NOT NULL DEFAULT '{}';
ALTER TABLE personas ADD COLUMN IF NOT EXISTS evidence_sources text[] NOT NULL DEFAULT '{}';
ALTER TABLE solution_links ADD COLUMN IF NOT EXISTS evidence_sources text[] NOT NULL DEFAULT '{}';
UPDATE answers SET evidence_sources = ARRAY[evidence_status] WHERE evidence_status IS NOT NULL AND evidence_sources = '{}';
UPDATE personas SET evidence_sources = ARRAY[evidence_status] WHERE evidence_status IS NOT NULL AND evidence_sources = '{}';
UPDATE solution_links SET evidence_sources = ARRAY[evidence_status] WHERE evidence_status IS NOT NULL AND evidence_sources = '{}';
