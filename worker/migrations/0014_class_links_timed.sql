-- v1.5: class-wide link (one URL for the whole class), timed exams/homework, anti-cheat support. Additive only.

-- Delivery settings. They never change what a student sees as content, so editing them does NOT bump content_rev
-- and is allowed even on a published assessment (the teacher keeps control of time while the exam is running).
ALTER TABLE assessments ADD COLUMN time_limit_minutes INTEGER;
ALTER TABLE assessments ADD COLUMN opens_at TEXT;
ALTER TABLE assessments ADD COLUMN closes_at TEXT;
ALTER TABLE assessments ADD COLUMN shuffle_questions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessments ADD COLUMN shuffle_options INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessments ADD COLUMN forward_only INTEGER NOT NULL DEFAULT 0;

-- Per-student: extra time granted by the teacher; name claim made through the class link (hash of a device secret).
ALTER TABLE assessment_students ADD COLUMN extra_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessment_students ADD COLUMN claim_hash TEXT;
ALTER TABLE assessment_students ADD COLUMN claimed_at TEXT;

-- Per-attempt integrity signals (shown to the teacher; they never change the score by themselves).
ALTER TABLE assessment_attempts ADD COLUMN focus_losses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessment_attempts ADD COLUMN hidden_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessment_attempts ADD COLUMN timed_out INTEGER NOT NULL DEFAULT 0;

-- Server-side autosave of the answers given so far, so a student who runs out of time (or loses the phone) is still graded fairly.
CREATE TABLE assessment_drafts (
  attempt_id TEXT PRIMARY KEY REFERENCES assessment_attempts(id) ON DELETE CASCADE,
  answers_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One class link per (assessment, class): /join/{token}. The roster of that class is shown to students who open it.
CREATE TABLE assessment_class_links (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, class_id)
);
CREATE INDEX idx_assessment_class_links_class ON assessment_class_links(class_id);
