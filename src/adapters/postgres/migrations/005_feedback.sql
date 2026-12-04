-- CP5 (R14): operator feedback on advanced analyses — calibration input and reusable corrections.
-- Append-only: a revised judgement is a new row; the latest per case wins.
CREATE TABLE IF NOT EXISTS analysis_feedback (
  id         text PRIMARY KEY,
  case_id    text NOT NULL,
  body       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analysis_feedback_case ON analysis_feedback (case_id, created_at);
