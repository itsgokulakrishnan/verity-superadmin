DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'platform_admin_moderation_decisions',
    'business_reviews',
    'review_responses',
    'review_media',
    'business_questions',
    'business_question_answers'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Moderation publication migration requires Business migrations and Admin migration 005: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

ALTER TABLE public.business_reviews
  ADD COLUMN IF NOT EXISTS moderation_original_status text;
ALTER TABLE public.review_responses
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS moderation_original_status text;
ALTER TABLE public.review_media
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS moderation_original_status text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.business_questions
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS moderation_original_status text;
ALTER TABLE public.business_question_answers
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS moderation_original_status text;

ALTER TABLE public.review_responses
  DROP CONSTRAINT IF EXISTS review_responses_moderation_status_check;
ALTER TABLE public.review_responses
  ADD CONSTRAINT review_responses_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));
ALTER TABLE public.review_media
  DROP CONSTRAINT IF EXISTS review_media_moderation_status_check;
ALTER TABLE public.review_media
  ADD CONSTRAINT review_media_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));
ALTER TABLE public.business_questions
  DROP CONSTRAINT IF EXISTS business_questions_moderation_status_check;
ALTER TABLE public.business_questions
  ADD CONSTRAINT business_questions_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));
ALTER TABLE public.business_question_answers
  DROP CONSTRAINT IF EXISTS business_question_answers_moderation_status_check;
ALTER TABLE public.business_question_answers
  ADD CONSTRAINT business_question_answers_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));

CREATE INDEX IF NOT EXISTS review_responses_public_moderation_idx
  ON public.review_responses(workspace_id, business_review_id, moderation_status)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS review_media_public_moderation_idx
  ON public.review_media(workspace_id, review_id, moderation_status)
  WHERE visibility = 'public';
CREATE INDEX IF NOT EXISTS business_questions_public_moderation_idx
  ON public.business_questions(workspace_id, status, moderation_status);
CREATE INDEX IF NOT EXISTS business_question_answers_public_moderation_idx
  ON public.business_question_answers(workspace_id, question_id, moderation_status)
  WHERE status = 'published';
