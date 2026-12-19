# VERITY Super Admin Dashboard — Progress

## Phase 1 scope

This phase delivers only the protected admin foundation, authentication, global layout/navigation, and platform overview. Business, customer, moderation, verification, finance, support, and other operational modules remain deferred.

## Completed

- [x] Inspected the customer-facing app, business dashboard, shared database patterns, and existing Neon Auth identity before building.
- [x] Created a separate Next.js/TypeScript admin application; did not modify the existing consumer or business applications.
- [x] Added versioned migration for admin memberships and admin audit events.
- [x] Added an internal grant command for existing Neon Auth users; there is no public admin registration endpoint.
- [x] Added six admin roles and server-side, role-specific permission checks.
- [x] Added same-origin Neon Auth proxy for sign-in, session reads, and sign-out only.
- [x] Added protected admin page routes and API authorization.
- [x] Added responsive, role-aware navigation, breadcrumbs, global search, notification empty state, and admin account controls.
- [x] Added overview queries for available business, review, verification, moderation, dispute, subscription, billing, and audit records.
- [x] Added date filters, growth trends, activity, priorities, and visible loading, empty, partial, unavailable, and error states.
- [x] Clearly labeled customer-record and support-ticket data limitations; revenue remains grouped by original transaction currency.
- [x] Added focused security tests for roles, permissions, the auth endpoint allowlist, and same-origin mutation checks.
- [x] Ran security tests successfully: 5 tests passed.

## Phase 2 — Business operations

### Completed

- [x] Added a protected business directory backed by shared platform records, with search, category/location/account/listing/identity/subscription/date filters, pagination, and permission-gated CSV export.
- [x] Added audited manual listing creation, listing corrections, category creation/archive/restore, and public listing-request review (approve, reject, request information, or link a possible duplicate).
- [x] Added business detail views for workspace/team, public profile, products/services, locations, customer reviews and official responses, claims, verification history, disputes, support requests, subscription/billing records, appeals, notes, assignments, restrictions, and audit activity.
- [x] Added protected business claim and verification queues with assignments, review/information-request/rejection decisions, decision history, and competing-claim dispute status.
- [x] Added account suspension, restoration, archival, listing visibility controls, dashboard capability restrictions, assignment/priority management, and reinstatement appeals. Sensitive changes require a reason and are audited.
- [x] Kept account state independent from public listing visibility and review history. Suspension does not hide a published profile or change ratings/reviews.
- [x] Added transaction-guarded duplicate merge handling for eligible unclaimed businesses, preserving review references and recording merge history.
- [x] Added business-portal ownership-claim, business-identity-verification, and account-appeal submission/resubmission flows; the portal does not show fabricated records or success outcomes.
- [x] Updated consumer listing/search APIs to honor public listing visibility and added the customer-submitted business listing request flow.
- [x] Kept customer purchase verification, business identity verification, and reputation/rating data as separate concepts.
- [x] The Phase 2 migration is versioned and idempotent for its DDL; it does not reset existing verification status. It has not been applied to any live database.

### Phase 2 validation

- [x] Admin `npm run typecheck`, `npm run lint`, `npm run test:security` (5 passed), and `npm run build`.
- [x] Business portal `npm run build`, `npm test` (20 passed, 2 skipped), `node --check` for server/client JavaScript, and `git diff --check`.
- [x] Consumer `npm run typecheck`, `npm run lint`, and `npm run build`.
- [ ] Database-backed tests for listing creation, claim/verification decisions, duplicate merge, account suspension, permissions, and public-profile synchronization. These require an authorized non-production database branch; none were run.

### Remaining dependencies and limitations

- Secure evidence upload/storage and permission-checked administrator document access are implemented, but not configured against live R2/ClamAV services. Claim and business identity-verification approvals remain blocked until the runtime checks and non-production workflow validation pass.
- No external GSTIN verification provider is configured, and no verification result is fabricated.
- Ownership transfer and competing-claim resolution beyond marking a claim disputed remain dependent on a secure evidence and decision workflow.
- Administrator assignment currently uses an administrator user ID rather than a searchable staff picker.
- Expired verification status is shown from its expiry date; no scheduled expiry/re-verification worker is configured.
- The database migration and live Neon Auth/business-portal integration still need validation on an authorized non-production branch before deployment.

## Secure evidence storage — corrective work

### Implemented

- [x] Added shared private evidence and separate public review-media storage flows using Cloudflare R2's S3-compatible API.
- [x] Added server-side upload reservations, short-lived signed uploads/downloads, file size/type-signature checks, ClamAV scanning that fails closed, promotion/hash verification, access logs, and retention metadata/cleanup.
- [x] Added business-portal upload flows for ownership and business verification evidence, plus invoice/receipt attachments in billing records.
- [x] Added consumer review-media and private purchase-evidence uploads using a review-bound, expiring upload token. Only scanned media is promoted to the public bucket; purchase evidence stays private.
- [x] Added admin role-checked evidence downloads and audited review recording. Claim and document/GSTIN verification approvals require live storage health and clean evidence with an administrative review record; email/domain approvals remain disabled until a real challenge flow is configured.
- [x] Added the shared Business migration `026_secure_evidence_storage.sql`, Admin migration `003_secure_evidence_backfill.sql`, guarded non-production rollback SQL, R2/ClamAV setup instructions, and environment-variable documentation in [SECURE_EVIDENCE_STORAGE.md](./SECURE_EVIDENCE_STORAGE.md).
- [x] Added invoice/receipt attachment actions to the existing business billing view. A dedicated Finance evidence-review/discovery interface remains deferred with the Finance module.

### Validation

- [x] Admin: `npm run typecheck`, `npm run lint`, `npm run test:security` (5 passed), `npm run build`, and `git diff --check`.
- [x] Business portal: `npm test` (24 passed, 2 skipped), `npm run build`, JavaScript syntax checks, and `git diff --check`.
- [x] Consumer: `npm run typecheck`, `npm run lint`, `npm run test:evidence` (2 passed), `npm run build`, JavaScript syntax checks, and `git diff --check`.
- [x] Static migration/rollback placement checks passed; rollback SQL is outside the numbered migration directory.
- [ ] R2 upload/download, ClamAV, retention cleanup, evidence approval, and database migration integration tests require configured services and an authorized non-production Neon branch.
- [ ] `psql` is unavailable in this environment; migrations were not applied or tested against a database.
- [ ] The admin production dependency audit previously reported moderate/high PostCSS advisories through Next.js. The suggested forced remediation requires a breaking Next.js major upgrade and was not applied.

### Manual configuration and remaining blockers

- Configure the exact server-side R2, ClamAV, retention, and readiness variables from [SECURE_EVIDENCE_STORAGE.md](./SECURE_EVIDENCE_STORAGE.md) independently in all three applications. Create separate private-evidence and public-review-media buckets, restrict app tokens/CORS, and configure the one-day staging lifecycle rule. Keep `VERITY_EVIDENCE_STORAGE_READY=false` until live health checks pass.
- Choose and approve the evidence-retention period with the platform/legal owner; no duration is assumed by the application.
- Provide and explicitly authorize a non-production Neon branch. The currently configured Neon pointers target the production branch; no schema writes or migrations were run. Apply Business migration `026` first and Admin migration `003` second, using the documented direct/unpooled connection, then verify schema and end-to-end flows before enabling readiness.
- Legacy evidence metadata is backfilled without copying or scanning legacy file bytes. Re-upload or safely import and scan each legacy document before it can qualify for a decision.
- Consumer upload APIs and storage are implemented, but public-media rendering in the existing consumer UI has not been confirmed. Email/domain challenge verification and a Finance-role evidence review/discovery interface remain unimplemented.

## Data and integration constraints

- Customer sign-in in the inspected consumer app is a frontend preview; the current platform schema does not provide unique consumer-account totals. The dashboard does not invent them.
- Business customer records are scoped records, not unique consumer accounts.
- Support submissions do not have a ticket status lifecycle, so pending ticket counts are unavailable.
- Revenue is derived from completed recorded payments and refunds, without foreign-exchange conversion.
- Business metrics count business-workspace records; review-source totals are flagged partial because cross-source deduplication is unavailable.
- Deferred modules and external store/AI integrations are intentionally not implemented or modified.
- A live Neon database and Neon Auth configuration are required to validate the SQL and sign-in flow. Configure `DATABASE_URL` (prefer `DATABASE_URL_UNPOOLED` for migrations), `NEON_AUTH_BASE_URL`, and `ADMIN_APP_URL`, apply the migration, and provision an existing user with `npm run admin:grant -- <email> <role>`.

## Validation status

- [x] `npm run typecheck`
- [x] `npm run lint`
- [x] `npm run test:security` — 5 tests passed.
- [x] `npm run build`
- [ ] Live database migration and Neon Auth sign-in (requires project credentials/configuration)
