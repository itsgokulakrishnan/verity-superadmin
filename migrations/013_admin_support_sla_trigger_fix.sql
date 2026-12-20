CREATE OR REPLACE FUNCTION public.platform_admin_support_ticket_defaults()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  response_minutes integer;
  resolution_minutes integer;
BEGIN
  SELECT policy.first_response_minutes, policy.resolution_minutes
  INTO response_minutes, resolution_minutes
  FROM public.platform_admin_support_sla_policies policy
  WHERE policy.priority = NEW.priority;

  IF NEW.first_response_due_at IS NULL THEN
    NEW.first_response_due_at := NEW.created_at + make_interval(mins => COALESCE(response_minutes, 480));
  END IF;
  IF NEW.resolution_due_at IS NULL THEN
    NEW.resolution_due_at := NEW.created_at + make_interval(mins => COALESCE(resolution_minutes, 4320));
  END IF;
  NEW.updated_at := COALESCE(NEW.updated_at, now());
  RETURN NEW;
END;
$$;
