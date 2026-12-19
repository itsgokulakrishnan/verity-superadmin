DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'platform_evidence_objects',
    'business_verification_evidence',
    'business_verifications'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Secure evidence backfill requires migrations from the business portal: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

INSERT INTO public.platform_evidence_objects (
  evidence_kind, workspace_id, business_verification_id, object_key,
  file_name, media_type, byte_size, sha256, scan_status, storage_status,
  created_by, uploaded_at
)
SELECT 'business_verification', verification.workspace_id, legacy.verification_id,
       legacy.private_object_key, legacy.file_name, legacy.media_type, 0,
       lower(legacy.sha256), 'pending', 'pending_scan', legacy.uploaded_by,
       legacy.uploaded_at
FROM public.business_verification_evidence legacy
JOIN public.business_verifications verification ON verification.id = legacy.verification_id
WHERE NULLIF(legacy.private_object_key, '') IS NOT NULL
  AND legacy.sha256 ~ '^[0-9A-Fa-f]{64}$'
ON CONFLICT DO NOTHING;
