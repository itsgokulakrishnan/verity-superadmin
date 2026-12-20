CREATE OR REPLACE FUNCTION public.notify_admin_support_ticket_events()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  changed_at_key text;
BEGIN
  changed_at_key := to_char(COALESCE(NEW.updated_at, now()) AT TIME ZONE 'UTC',
                            'YYYYMMDDHH24MISSMS');

  IF NEW.assigned_admin_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.assigned_admin_user_id IS DISTINCT FROM NEW.assigned_admin_user_id) THEN
    INSERT INTO public.platform_admin_notifications
      (user_id, category, title, body, href, priority, source, delivery_status, idempotency_key)
    VALUES (
      NEW.assigned_admin_user_id,
      'support_ticket',
      'Support ticket assigned',
      'A customer or business support ticket was assigned to you.',
      '/admin/support?ticket=' || NEW.id::text,
      NEW.priority,
      'event',
      'delivered',
      'support-assigned:' || NEW.id::text || ':' || NEW.assigned_admin_user_id || ':' || changed_at_key
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  END IF;

  IF NEW.escalated_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.escalated_at IS DISTINCT FROM NEW.escalated_at) THEN
    INSERT INTO public.platform_admin_notifications
      (user_id, category, title, body, href, priority, source, delivery_status, idempotency_key)
    SELECT membership.user_id,
           'support_ticket',
           'Support ticket escalated',
           'A support ticket requires administrator attention.',
           '/admin/support?ticket=' || NEW.id::text,
           'urgent',
           'event',
           'delivered',
           'support-escalated:' || NEW.id::text || ':' || membership.user_id || ':' || changed_at_key
    FROM public.platform_admin_memberships membership
    WHERE membership.role = 'super_admin'
      AND membership.status = 'active'
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;
