ALTER TABLE public.reviews
  ADD COLUMN IF NOT EXISTS reviewer_user_id text;

CREATE INDEX IF NOT EXISTS reviews_reviewer_user_id_idx
  ON public.reviews(reviewer_user_id)
  WHERE reviewer_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.consumer_user_profiles (
  user_id text PRIMARY KEY,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.consumer_account_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL,
  notification_type text NOT NULL CHECK (char_length(notification_type) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  resource_path text NOT NULL CHECK (resource_path LIKE '/%'),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS consumer_account_notifications_user_idx
  ON public.consumer_account_notifications(user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.notify_consumer_support_reply()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_user_id text;
BEGIN
  IF NEW.sender_type <> 'admin' OR NEW.visibility <> 'public' THEN
    RETURN NEW;
  END IF;

  SELECT requester_user_id
  INTO customer_user_id
  FROM public.platform_admin_support_tickets
  WHERE id = NEW.ticket_id
    AND source_type = 'consumer_enquiry';

  IF customer_user_id IS NOT NULL THEN
    INSERT INTO public.consumer_account_notifications
      (user_id, notification_type, title, body, resource_path)
    VALUES (
      customer_user_id,
      'support_reply',
      'A VERITY support agent replied',
      'There is a new reply on your support request.',
      '/account?ticket=' || NEW.ticket_id::text
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consumer_support_reply_notification
  ON public.platform_admin_support_messages;
CREATE TRIGGER consumer_support_reply_notification
  AFTER INSERT ON public.platform_admin_support_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_consumer_support_reply();
