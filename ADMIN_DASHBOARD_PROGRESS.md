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

## Phase 03 — Customer and reviewer operations

### Implemented

- [x] Added a permission-checked customer-record directory using actual `business_customers` rows, scoped by workspace/customer ID, with name and permitted contact search, record-state, registration-date, linked-review and purchase-verification filters, sorting, pagination, last activity and review totals.
- [x] Added CSV export permission checks, formula-safe cells, PII masking for roles without customer PII access, and a 10,000-record export ceiling.
- [x] Added customer record details for account/contact data held by the business CRM, linked business reviews, Living Review updates, purchase-verification status/history, linked issues and disputes, workspace interactions, internal administrative notes, staff-recorded privacy requests, and a combined activity timeline.
- [x] Added customer note and privacy-request audit records, reason-required review decisions, and a versioned Admin migration with source-schema preconditions.
- [x] Added reviewer contribution aggregates across real consumer and business review tables. Public display names are not treated as verified account identities.
- [x] Added transparent duplicate-normalized-content and more-than-five-reviews-per-display-name-in-24-hours indicators, plus a manually recorded investigation queue with evidence, notes, required resolutions, and audit events. Indicators never trigger restrictions or review edits.
- [x] Kept administrator review/rating edits unavailable. Private purchase evidence contents, object keys, and hashes are not exposed in customer details.
- [x] Added focused tests for role permissions, workspace-scoped customer identifiers, safe contact masking, and date validation.

### Phase 03 validation

- [x] Admin `npm run typecheck`
- [x] Admin `npm run lint`
- [x] Admin `npm run test:security` — 6 tests passed.
- [x] Admin `npm run build`
- [x] `git diff --check`
- [ ] Database-backed customer search, detail, note/privacy workflow, reviewer investigation, permission, and CSV tests require the migration on an authorized non-production database branch.
- [ ] Consumer website account restriction/profile synchronization and session revocation tests are blocked because the consumer sign-in and sign-up are explicitly preview-only and do not persist accounts or sessions.

### Phase 03 blockers and limits

- The consumer site has no persistent consumer account identity. Customer records available to Admin are business-workspace CRM records, not a global directory of registered consumer accounts. The UI labels this distinction and does not permit suspension, restoration, feature restrictions, profile edits, customer notifications, or session revocation without an actual identity/enforcement integration.
- Consumer review rows have reviewer display names but no account IDs; email/mobile verification state and account-linked public reviewer profiles are not present. Reviewer aggregates and rule indicators therefore operate on display names and must not be used as identity or account-risk decisions.
- Questions and answers have no customer account key, support requests are workspace-scoped, and consumer reports/disputes are not linked to registered customers. These records are not misattributed to a customer.
- The new privacy-request table records staff-reported requests and reasoned decisions only. It does not execute personal-data export, correction, erasure, anonymization, consent changes, or retention cleanup. Consumer request intake, verified fulfillment workflows, and an approved customer-data retention policy remain required.
- Migration `004_admin_customer_operations.sql` requires the Business customer linkage from migration `016_phase04_catalog_customers_orders.sql` and the existing shared review/workspace/purchase-verification schema. No live database migration or functional query was run.
- Advanced AI and external store integrations remain deferred.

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

## Phase 04 — Review administration and moderation

### Implemented

- [x] Added migration `005_admin_review_moderation.sql` for consumer/business moderation states, report categories, versioned policy records, reason templates, reports, cases, immutable moderation decisions, internal notes, and legacy business-dispute backfill.
- [x] Added a permission-checked global review directory spanning persisted consumer and business review tables, with content/reviewer/business/ID search, rating/category/status/verification/date filters, sorting, pagination, CSV export permission checks, formula-safe cells, and a 10,000-row cap.
- [x] Added review details for original text and ratings, reviewer/business/product/service/location references, purchase-verification status, clean public media, business responses and response history, Living Review updates, reports/disputes/appeals, moderation decisions, internal notes, rule-based signals, and (for audit-authorized staff) linked administrative events.
- [x] Added a moderation queue with report details, category, priority, assignments, case state, workload counts, and manual investigation creation. Duplicate normalized text, display-name review frequency, repeated rating, and repeated stored purchase-evidence hashes are presented as evidence-based indicators only; reviewer/business conflicts remain explicitly unassessable without identity links.
- [x] Added reason-required, confirmed moderation decisions with policy-version association and append-only decision records. Review text and ratings cannot be edited. Restrict/remove/restore updates consumer moderation eligibility and recalculates consumer company ratings/counts from published rows; business decisions synchronize to the business review `status` used by portal lists and published widgets.
- [x] Added transactional Business Portal report submission into the shared moderation report/case ledger and transactional appeal escalation back into the queue.
- [x] Added moderation category/guideline and reason-template management, draft/active policy version workflow, and actual-record analytics for open reports, resolution times, moderator workload, decisions, removals/restorations, and weekly report trends.
- [x] Updated consumer review list, company review, verified-review, and review-content search queries to exclude non-published moderation states.
- [x] Kept support staff from moderation evidence and decision access; private evidence objects/hashes are never returned by review detail APIs. Moderator assignment requires an active admin membership.
- [x] No automated indicator suspends an account or makes a moderation decision. Negative ratings and subscription/payment status do not affect moderation priority or outcome.

### Phase 04 validation

- [x] Admin `npm run typecheck`, `npm run lint`, `npm run test:security` — 6 tests passed.
- [x] Admin `npm run build`.
- [x] Consumer website `npm run typecheck`, `npm run lint`, and `npm run build`.
- [x] Business portal `npm test` — 24 passed, 2 skipped; `npm run build`.
- [x] `node --check` for modified consumer and Business Portal API/server JavaScript; `git diff --check` in all three repositories.
- [ ] Database-backed migration, search, report intake, assignment, decision, rating recalculation, appeal, and cross-platform publication tests require an authorized non-production Neon branch. No database migration or write was performed.

### Phase 04 remaining blockers and limits

- Consumer-site report controls and reviewer-profile reporting remain demonstration-only. The consumer app has no persistent customer identity or connected, abuse-controlled report intake. No consumer report is presented as received.
- Customer clarification/correction delivery and customer notifications are not integrated. Those decision options return an explicit `501` and record no decision. Public explanation text is retained for authorized review but is not yet surfaced on consumer or business public pages; admin responses state that no customer notification was sent.
- The shared queue currently supports synchronized decisions for review targets. Response, media, question, and answer report/action integrations are not connected, despite the shared schema reserving those target types. Manual case creation currently targets persisted reviews only.
- Neither source schema has a complete customer-review edit/version history. Consumer reviews have no `updated_at`; the UI reports creation date and does not fabricate edit history.
- Business moderation restrict/remove currently maps to the business portal's existing `hidden` status so published widgets omit the content. The business portal schema does not yet have a separate public restriction explanation/state.
- Consumer identities are not linked to reviewer display names or business owners, so conflict-of-interest assessment and identity-based reviewer restrictions remain unavailable. Frequency/rating indicators aggregate display names and are not identity proof.
- Apply and validate source migrations (including Business migration `026_secure_evidence_storage.sql`) and Admin migration `005_admin_review_moderation.sql` on an authorized non-production branch before deploying the consumer/Business Portal query changes. The Admin migration requires the pre-existing review, business, dispute, and audit schemas.
- Secure evidence storage/runtime readiness remains blocked on configured R2/ClamAV services and an approved retention policy. Repeated-evidence indicators only compare hashes already marked available; they do not expose evidence.
- Advanced AI moderation and external integrations remain deferred.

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
- [x] `npm run test:security` — 6 tests passed.
- [x] `npm run build`
- [ ] Live database migration and Neon Auth sign-in (requires project credentials/configuration)
