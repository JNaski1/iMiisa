BEGIN;

CREATE TABLE IF NOT EXISTS public.daily_journal_entries (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  baby_id uuid NOT NULL REFERENCES public.babies(id) ON DELETE CASCADE,
  photo_id uuid REFERENCES public.daily_photos(id) ON DELETE SET NULL,
  entry_date date NOT NULL,
  original_transcript text NOT NULL,
  entry_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_journal_entries_baby_date_unique UNIQUE (baby_id, entry_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_journal_entries_baby_date
  ON public.daily_journal_entries (baby_id, entry_date DESC);

ALTER TABLE public.daily_journal_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.daily_journal_entries
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_journal_entries
  TO service_role;

COMMIT;
