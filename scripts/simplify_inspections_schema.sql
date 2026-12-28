-- Simplify inspection storage for the single-station, automated workflow.
-- Review history is intentionally discarded. Back up the database before applying.

BEGIN;

DROP TABLE IF EXISTS public.reviews CASCADE;

ALTER TABLE public.inspections
  DROP COLUMN IF EXISTS station_id,
  DROP COLUMN IF EXISTS review_status,
  DROP COLUMN IF EXISTS final_status,
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS reviewed_at;

-- A local inspection ID is now the single-station idempotency key.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.inspections
    WHERE local_id IS NOT NULL
    GROUP BY local_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate local_id values exist; resolve them before applying the single-station unique index.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS inspections_local_id_unique
  ON public.inspections (local_id)
  WHERE local_id IS NOT NULL;

COMMIT;
