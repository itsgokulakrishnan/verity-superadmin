# VERITY secure evidence storage

This design separates confidential evidence from public review media. Claims and business-identity verification remain unapprovable until the storage configuration, scanner, migrations, and evidence-review workflow have been validated on an authorized non-production Neon branch.

## Configuration required in each application

Set these variables in the server-side environments for the admin, business portal, and consumer app. Do not commit credentials or expose them through client-prefixed variables.

| Variable | Required value |
| --- | --- |
| `VERITY_R2_ACCOUNT_ID` | Cloudflare account ID that owns the R2 buckets. |
| `VERITY_R2_ACCESS_KEY_ID` | App-specific R2 S3 access key ID. |
| `VERITY_R2_SECRET_ACCESS_KEY` | Matching secret access key. Store only in the deployment secret manager. |
| `VERITY_R2_PRIVATE_BUCKET` | Private bucket for confidential evidence and short-lived staging objects. |
| `VERITY_R2_PUBLIC_BUCKET` | Separate bucket for scanned public review media. |
| `VERITY_R2_PUBLIC_BASE_URL` | HTTPS custom-domain origin for the public bucket, without a path. |
| `VERITY_CLAMD_HOST` | Private DNS name or private-network address of the ClamAV daemon. Do not expose this service publicly. |
| `VERITY_CLAMD_PORT` | ClamAV TCP port; defaults to `3310`. |
| `VERITY_EVIDENCE_RETENTION_DAYS` | Explicitly approved evidence-retention period, integer `1`–`3650`. No legal retention period is assumed by this implementation. |
| `VERITY_EVIDENCE_STORAGE_READY` | Keep `false` until the checks below pass in that environment; then set to `true`. |

Use separate R2 tokens per application and environment with the narrowest bucket/action scope. The consumer requires staging writes and promotion to the public bucket; the business portal requires private staging and evidence writes; the admin requires private evidence reads. Do not grant the admin public-bucket write access. If a scope cannot perform its documented health check, use a dedicated minimal health-check credential rather than a broad account token.

## Cloudflare R2 setup

1. Create two buckets in the same Cloudflare account: one private evidence bucket and one review-media bucket. Never enable public access or a custom domain on the private bucket.
2. Create app-specific S3 API tokens limited to the required buckets and actions. Put each key only in its server environment.
3. Configure the private bucket CORS to allow only the exact HTTPS consumer and business app origins, `PUT`, and the `Content-Type` request header. Do not allow arbitrary origins. Private downloads are issued by the admin server as short-lived signed `GET` URLs after permission checks.
4. Configure the public bucket to use a Cloudflare-managed custom domain, explicitly enable bucket public access, and set that domain's origin as `VERITY_R2_PUBLIC_BASE_URL`. Add only the app origins and `GET` needed for browser media display. Public media URLs are not used for confidential evidence.
5. Add an R2 lifecycle rule that deletes objects with the `staging/` prefix after one day. The application promotes scanned files to separate final keys and removes staging objects immediately; the lifecycle rule handles interrupted uploads and cleanup failures.
6. Operate ClamAV on a private network reachable by the server apps. Enable the ClamAV TCP `zINSTREAM` and `zPING` commands. Do not expose its port to the public internet. Uploads fail closed if the scanner is unavailable, times out, returns an invalid response, or detects malware.
7. Set the approved retention policy with the responsible legal/platform owner. Schedule `npm run evidence:cleanup` in the business-portal environment at an agreed interval. It deletes expired private objects except records under legal hold and records the result in the shared access log.

All uploads are limited to 10 MB. The declared content length and type are included in the short-lived upload signature, and the server independently checks actual size and file signature before scanning. It verifies the staged object did not change during scanning, promotes only the verified object, and checks its SHA-256 after promotion. Client upload URLs target one private staging key and expire after 60 seconds. Confidential object keys never appear in JSON responses. Admin download links expire after 60 seconds and require a role permission check, a clean scan, a current retention window, object-hash verification, and an access-log write.

## Storage readiness test

With the required values configured in the business portal's untracked `.env.local` or deployment secret store, run:

```bash
cd /Users/gokul/Documents/VerityBusiness
npm run evidence:check
```

The check reports only whether both buckets, ClamAV, and the explicit retention setting are ready; it does not print credentials. Run it independently in each deployed environment using that environment's token. Set `VERITY_EVIDENCE_STORAGE_READY=true` only after all checks pass. The flag is a deployment gate, not a substitute for the live checks.

## Shared database migration

The shared migration is `VerityBusiness/migrations/026_secure_evidence_storage.sql`. It creates private evidence metadata, public-review-media metadata, one-time review upload sessions, access logs, retention fields, and indexes. It backfills legacy purchase-evidence metadata when present. `verity_superadmin/migrations/003_secure_evidence_backfill.sql` runs after the admin migration and backfills existing business-verification metadata once its legacy table exists. Both migrations are idempotent and preserve the original records. **These backfills do not copy, scan, or validate the legacy object bytes.** Legacy evidence remains pending and cannot be downloaded or used to approve a claim/verification until its file is safely imported and scanned or the business re-uploads it.

**Do not run either migration against production.** At the time this work was performed, the configured Neon project exposed only its `production` branch and both consumer/business `.neon` pointers targeted that branch. No migration or database write has been run. First obtain an explicit non-production branch ID and authorization, verify its branch identity and direct (unpooled) connection in the Neon Console, then place that branch's connection values in each app's untracked `.env.local`. Never use the production branch's connection value.

On that authorized test branch, after the consumer's existing schema initialization has created `companies` and `reviews`, run in this order:

```bash
cd /Users/gokul/Documents/VerityBusiness
npm run db:migrate

cd /Users/gokul/Documents/verity_superadmin
npm run db:migrate
```

Both runners use `DATABASE_URL_UNPOOLED` for migrations. Business migration `026` needs the existing business/consumer base tables. Admin migration `003` explicitly fails if the shared evidence tables or legacy business-verification evidence table are missing. Run the business migration first, then the admin migration. Confirm the applied versions and table constraints on the same non-production branch before enabling uploads. The consumer app has no separate SQL migration runner; it uses these shared tables after the migration.

Do not reset, restore over, or destructively change the production branch. If the correct test branch is unavailable, stop before executing the migration commands.

## Rollback

Rollback is manual, non-production-only, and intended only when all four secure-evidence tables are empty. The SQL checks table counts and refuses to drop the schema if any evidence, media, upload token, or access log exists. It also removes only the two migration-history entries for this feature.

After confirming the same authorized non-production direct connection:

```bash
cd /Users/gokul/Documents/VerityBusiness
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 \
  -f scripts/rollback_secure_evidence_storage.sql
```

If rollback refuses, preserve the records and plan a data-aware migration instead; do not bypass the guard or manually drop the tables. R2 bucket configuration and credentials are managed separately: disable the application readiness flag first, and remove buckets or tokens only after verifying they contain no retained or public objects.

## Current implementation boundary

- Business claim and verification evidence can be uploaded to private staging, scanned, promoted, and recorded. Malware or scanner/storage errors fail closed.
- The consumer review flow issues a one-time upload session after review submission. Public photos/videos are promoted only after scanning; purchase evidence stays private.
- The admin has role-protected, audited short-lived evidence downloads and an audited “record evidence reviewed” action. Sensitive evidence is omitted for roles without permission.
- Claim and document/GSTIN verification decision APIs require live R2 bucket and ClamAV checks, scanned evidence, and a recorded administrator review. Keep readiness disabled until these workflows have been tested on an authorized non-production branch. Email/domain approvals remain disabled until a real challenge flow is configured.
- No live Cloudflare token, R2 bucket, ClamAV service, retention policy, or authorized non-production Neon branch was available during implementation. Runtime storage and migration tests therefore remain pending.
