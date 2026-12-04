-- CP2: attribution (processing state), the human decision on it (decision state) and the ladder plan.
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS attribution jsonb;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS decision jsonb;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS plan jsonb;
