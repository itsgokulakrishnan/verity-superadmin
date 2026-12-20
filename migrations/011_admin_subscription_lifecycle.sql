CREATE OR REPLACE FUNCTION public.platform_admin_capture_subscription_baseline()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO public.platform_admin_subscription_status_events
    (subscription_id, workspace_id, plan_id, is_complimentary,
     previous_status, next_status, event_type, changed_by, occurred_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.plan_id, NEW.is_complimentary,
          NULL, NEW.status, 'baseline', NEW.updated_by, NEW.created_at)
  ON CONFLICT (subscription_id) WHERE event_type = 'baseline' DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_subscription_status_baseline
  ON public.workspace_subscriptions;
CREATE TRIGGER platform_admin_subscription_status_baseline
AFTER INSERT ON public.workspace_subscriptions
FOR EACH ROW
EXECUTE FUNCTION public.platform_admin_capture_subscription_baseline();
