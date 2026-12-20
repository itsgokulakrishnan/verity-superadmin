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
- [x] Connected persisted consumer review reports to the shared moderation queue using same-origin checks, bounded input validation, a honeypot, and per-process IP rate limiting. Illustrative/sample reviews cannot be reported.
- [x] Added a decision panel and manual investigation form for consumer/business reviews, business responses, media, questions, and answers. All targets use server-side permissions, required internal reasons, immutable decision records, and confirmation for restrictive/restorative actions.
- [x] Added versioned public moderation states for business responses, media, questions, and answers. Restrictions are synchronized to business dashboard status fields and omitted from public business profile responses while preserving the original state for restoration.
- [x] Published only non-empty public explanations for currently restricted/removed content through consumer business-profile and business public-profile responses. Internal reasons and report evidence remain private.
- [x] Added in-app workspace notifications for business moderation decisions; the admin API reports when the affected workspace feed was notified.
- [x] Added moderation category/guideline and reason-template management, draft/active policy version workflow, and actual-record analytics for open reports, resolution times, moderator workload, decisions, removals/restorations, and weekly report trends.
- [x] Updated consumer review list, company review, verified-review, and review-content search queries to exclude non-published moderation states.
- [x] Kept support staff from moderation evidence and decision access; private evidence objects/hashes are never returned by review detail APIs. Moderator assignment requires an active admin membership.
- [x] No automated indicator suspends an account or makes a moderation decision. Negative ratings and subscription/payment status do not affect moderation priority or outcome.

### Phase 04 validation

- [x] Admin `npm run typecheck`, `npm run lint`, `npm run test:security` — 6 passed, and `npm run build`.
- [x] Consumer `npm run typecheck`, `npm run lint`, report/evidence unit tests — 6 passed, `npm run build`, and JavaScript syntax checks.
- [x] Business portal `FOUNDATION_INTEGRATION=1 npm test` — 26 passed, 0 skipped, including live analytics and tenant-isolation database tests; `npm run build`.
- [x] Consumer and Business report intake each returned HTTP 201 and created one shared moderation report/case visible to the Admin data store; temporary review/company/workspace/report fixtures were removed.
- [x] Authenticated API checks with temporary development identities verified Business session, Super Admin session/overview access, Analyst denial for claims, and blocked public admin registration. Temporary identities and membership rows were removed after the checks.
- [x] Restarted all three local previews: Admin `http://127.0.0.1:3000/login` and stylesheet returned HTTP 200; Business `http://127.0.0.1:4173/` returned HTTP 200; Consumer `http://127.0.0.1:5173/` and `/api/health` returned HTTP 200.
- [ ] Full authenticated browser workflows, moderation decisions/notifications/appeals, and verified rating recalculation remain untested. Consumer sign-in is still preview-only.

### Phase 04 remaining blockers and limits

- Consumer report receipts acknowledge durable queue insertion, but consumer records still have no account ID, verified contact channel, or notification preference. Proactive customer email/push/in-app notifications and clarification/correction delivery remain unavailable; clarification/correction actions return an explicit `501` and record no decision.
- Consumer report intake is intentionally for persisted consumer reviews. Non-review business content can be opened as an admin investigation; there is not yet a public report form on the business-hosted widget/profile for responses, media, questions, or answers.
- Consumer-side rate limiting is process-local and is not shared across multiple app instances; configure a distributed rate limiter before horizontally scaling anonymous report intake.
- Neither source schema has a complete customer-review edit/version history. Consumer reviews have no `updated_at`; the UI reports creation date and does not fabricate edit history.
- Consumer identities are not linked to reviewer display names or business owners, so conflict-of-interest assessment and identity-based reviewer restrictions remain unavailable. Frequency/rating indicators aggregate display names and are not identity proof.
- Business migrations `001`–`026` and Admin migrations `001`–`006` are applied and verified on `verity-development`. This does not authorize or change production; production migrations remain unapplied.
- Secure evidence storage/runtime readiness remains blocked on configured R2/ClamAV services and an approved retention policy. Repeated-evidence indicators only compare hashes already marked available; they do not expose evidence.
- Advanced AI moderation and external integrations remain deferred.

### Phase 04 migration audit and safe setup

- The Consumer app has no numbered SQL runner. Its `initializeDatabase()` creates/ensures the base `companies` and `reviews` schema at server startup. Run it only after pointing the app at an explicitly authorized non-production branch.
- Apply Business migrations `001`–`026` in lexical order first. Migration `015` supplies responses, media, disputes, questions, and answers; `016` supplies customer/order linkage; `026` supplies shared evidence/public-media tables.
- Apply Admin migrations `001`–`006` in lexical order after the Business migrations. Admin `002` establishes the legacy verification-evidence table needed by Admin `003`; Admin `004` needs Business `016`; Admin `005` needs the shared review/dispute/response schema; Admin `006_moderation_publication.sql` adds the response/media/question/answer visibility states and restoration metadata.
- The six pooled/direct database variables were checked against the confirmed `verity-development` branch (`br-falling-frog-be8oqcyu`), endpoint `ep-sweet-rice-bebkkoz6`, and database `neondb`. Migration commands used only the explicit direct URLs from each `.env.local`; no Neon CLI/default-branch command was used.
- The ignored local `.neon` branch selectors in Consumer and Business were changed from `production` to `verity-development` to prevent future accidental default-branch operations. No production configuration was changed.
- Consumer `initializeDatabase()` ran only against the verified development URL during preview startup. It ensured the existing shared `companies`/`reviews` schema and applied its idempotent local schema guards.
- Business migrations `023`–`026` and Admin migrations `001`–`006` were applied after dependency and unique-index preflight checks. All Business versions `001`–`026` and Admin versions `001`–`006` are now recorded as applied.
- Roll back application code first if a migration-backed feature fails. Migrations `005` and `006` are additive and decision history is append-only; do not drop their tables/columns or delete migration records to simulate rollback. Keep the additive schema in place until a separately reviewed, backed-up cleanup migration is approved. Business migration `026` has a guarded rollback script, but it refuses to drop its tables when evidence/media/access records exist; do not use it as an automatic rollback.

## Data and integration constraints

- Customer sign-in in the inspected consumer app is a frontend preview; the current platform schema does not provide unique consumer-account totals. The dashboard does not invent them.
- Business customer records are scoped records, not unique consumer accounts.
- Support submissions do not have a ticket status lifecycle, so pending ticket counts are unavailable.
- Revenue is derived from completed recorded payments and refunds, without foreign-exchange conversion.
- Business metrics count business-workspace records; review-source totals are flagged partial because cross-source deduplication is unavailable.
- Deferred modules and external store/AI integrations are intentionally not implemented or modified.
- Development Neon database and Business/Admin Neon Auth connectivity are validated. Admin uses `NEON_AUTH_BASE_URL`; its `NEON_AUTH_JWKS_URL` variable is absent but is not referenced by current server code. Consumer has no Neon Auth variables because its sign-in remains a preview. `ADMIN_APP_URL` is only required when deploying Admin in production.

## Validation status

- [x] `npm run typecheck`
- [x] `npm run lint`
- [x] `npm run test:security` — 6 tests passed.
- [x] `npm run build`
- [x] Live development-branch migration and authenticated API authorization checks.
- [ ] Secure evidence workflows remain blocked until R2 buckets, ClamAV and the retention policy are configured and the live evidence readiness check passes.

## Development branch validation

- Branch identity was verified through Neon metadata before writes: `verity-development` (`br-falling-frog-be8oqcyu`), endpoint `ep-sweet-rice-bebkkoz6`, database `neondb`. All six application database URLs use the correct pooled/direct host form for this endpoint. Business base/JWKS and Admin base Auth URLs match this branch's Neon Auth record; Admin's JWKS variable is absent and unused by current source.
- Business migration tracker reports `001`–`026`; Admin migration tracker reports `001`–`006`. Pending Business `023`–`026` and Admin `001`–`006` applied successfully in dependency order. Preflight found no duplicate rows that would conflict with the new unique indexes. No `DROP TABLE`, `TRUNCATE`, or `DROP COLUMN` migration was applied.
- Authentication/permission validation passed using temporary development-only identities: Business sign-in/session, Super Admin session and live-data overview, Analyst denial for claim access, and no public Admin sign-up. Temporary identities, memberships, and their test audit rows were cleaned up afterward.
- Live Consumer-to-Admin and Business-to-Admin report intake passed: both APIs accepted temporary reports and their shared Admin report/case rows were verified; all test fixtures and temporary identities were removed.
- Business `FOUNDATION_INTEGRATION=1 npm test`: 26 passed, 0 skipped. Consumer tests: 6 passed. Admin security tests: 6 passed. Consumer typecheck/lint/build, Business build, and Admin typecheck/lint/build passed.
- All three local previews are running and returned HTTP 200. Admin `/login` stylesheet also returned HTTP 200.
- Evidence storage remains unavailable: `npm run evidence:check` reports R2 buckets, scanner, and retention policy not ready. Required `VERITY_R2_*`, `VERITY_CLAMD_HOST`, `VERITY_EVIDENCE_RETENTION_DAYS`, and readiness configuration are absent from all three local environments. Claim/document-verification approvals remain disabled. Consumer persistent authentication is also not implemented.

## Phase 05 — disputes, appeals and customer casework

### Completed

- Added a unified dispute directory over existing Business review disputes and Consumer/Business moderation reports, with filtering, pagination, priority, assignment and due dates. Customer report decisions remain in the existing moderation workflow.
- Added review, business identity-verification and business account appeal queues with reviewer assignment, reasoned decisions, appeal timelines and append-only Admin event/audit history. Appeal decisions require an active independent reviewer and reject decisions by the original decision-maker.
- Accepted review appeals reopen the existing moderation case for reconsideration; they do not edit review text, rating, visibility or public profile aggregates. Accepted identity-verification appeals return rejected requests to fresh review and do not award a verification badge. Approved account appeals restore only currently suspended/archived accounts.
- Added customer-issue oversight with Admin status, assignments, priority, deadlines, internal notes, activity history and reopening. Business resolution and customer confirmation remain separate; reopening does not alter customer confirmation.
- Added Business-facing account, verification and review appeal submission/resubmission integration and owner notifications for appeal status changes. Customer notifications remain unavailable because Consumer identities and notification preferences are not implemented.
- Added migration `007_dispute_appeal_case_management.sql`. It passed a rollback dry-run and was applied to the direct development endpoint `ep-sweet-rice-bebkkoz6` / database `neondb`. The Admin tracker now records `001`–`007`; the Business tracker records all `001`–`026`. No production database was targeted.

### Phase 05 validation

- Admin: `npm run typecheck`, `npm run lint`, `npm run test:security` (6 passed), and `npm run build` passed.
- Business: `FOUNDATION_INTEGRATION=1 npm test` (26 passed, 0 skipped), `npm run build`, JavaScript syntax checks and `git diff --check` passed.
- Consumer: typecheck, lint, build and `npm run test:evidence` (2 passed) passed. No Consumer source changes were required.
- A database-backed transactional casework check passed for review dispute intake and appeal reopening, independent reviewer assignment, verification appeal resubmission, account appeal restoration, issue assignment/reopening, business notification and preservation of review content/rating, public verification state and customer confirmation. All test rows were rolled back.
- The database endpoint and name were checked directly against the previously confirmed development target before migration. Neon MCP metadata lookup was unavailable for the pinned project in this session; no default-branch or production connection was used.

### Remaining blockers and limits

- Authenticated API/browser workflows and the full UI end-to-end paths were not tested in this phase; permission boundaries were checked through the Admin security suite.
- Secure evidence storage is still not configured. Evidence-dependent verification review/approval remains blocked; an appeal can only return a rejected request to fresh review and cannot grant a badge.
- Consumer persistent authentication/notification channels remain unavailable, so no customer notifications are sent. External GST verification remains unconfigured.

## Phase 06 — catalogue management

### Completed

- Added and applied additive migration `008_catalogue_management.sql` only to the verified `verity-development` branch (`br-falling-frog-be8oqcyu`, database `neondb`). A transaction dry-run succeeded and rolled back before application; the Admin migration tracker now records `001`–`008`. No production endpoint was used.
- Added protected, permission-checked Admin catalogue APIs and screens for product/service directories and details, category/brand management, quality reports, CSV export, listing status, classification, duplicate linking/merging, and append-only catalogue audit events.
- Added category hierarchy, visibility/order/SEO fields, slug redirects, configurable experience-attribute versions, separate product brands, and guarded category/brand merges. Historical listing and review rows remain intact; listing duplicate links are stored separately and public views aggregate eligible reviews onto the canonical listing.
- Consumer public catalogue reads now use eligible shared records, published reviews/public media, visible categories, and category redirects. Consumer listing reports enter the shared catalogue-quality queue.
- Business public profile/catalogue/widget reads now honor Admin listing visibility and duplicate links; they exclude restricted, archived, and merged source listings while preserving review attribution and showing eligible canonical aggregates.
- The development branch contains **0 products and 0 services** after the transactional test fixtures rolled back. Catalogue screens therefore show real empty states, not demonstration counts.

### Phase 06 validation

- Admin: typecheck, lint, security tests (7 passed), and production build passed.
- Business: `FOUNDATION_INTEGRATION=1 npm test` passed 26/26, including database-backed workspace checks; production build and JavaScript syntax checks passed.
- Consumer: typecheck, lint, evidence tests (2 passed), review-report tests (4 passed), and production build passed.
- A development-only database integration test passed for product/service merge aggregation, review/reference preservation, category hierarchy and immutable attribute history, redirects, and restricted-listing visibility. Test rows were rolled back.
- All six pooled/direct database variables were confirmed on the authorized development endpoint with the expected pooling mode; all three `.env.local` files are ignored by Git.

### Remaining limitations

- Authenticated Admin API/browser workflows were not exercised in this phase; API protection is covered by role-permission tests, while the database integration test validates shared-data behavior transactionally.
- Category experience attributes are versioned and editable, but are not yet wired into consumer review-submission rating controls.
- Consumer legacy demo-only detail routes for nonnumeric IDs remain unchanged; only the live catalogue/discovery and numeric listing paths use shared catalogue data.
- The verified development database currently has no product/service records, so populated-data visual acceptance remains pending.
- Cloudflare R2/ClamAV evidence storage and Consumer persistent authentication remain unconfigured; existing evidence-gated verification controls stay unchanged.

## Phase 07 — Trust, Safety and Fraud Prevention

### Completed

- Added and applied additive migration `009_trust_safety_investigations.sql` exclusively to the authorized `verity-development` branch (`br-falling-frog-be8oqcyu`, database `neondb`). The migration was dry-run in a transaction and rolled back before application. It adds versioned detection rules, signal dispositions, business/customer investigation cases and append-only case events, draft transparency reports, and extends the existing reviewer investigation workflow.
- Added the permission-protected Trust & Safety dashboard and APIs. Live counts, verification/moderation summaries, trends, signal queues, investigation records and report drafts are derived from shared database records; no fabricated live statistics or public trust scores are shown.
- Implemented explainable investigation signals for duplicate review content, unusual review frequency, rating shifts, bursts, linked customer/business activity, repeated purchase-reference use, campaign invitation conversions, explicitly recorded incentive campaign settings, and repeated upheld moderation actions. Signals include rule/reason context and require human review; they do not automatically restrict accounts, hide reviews, change ratings, or grant/revoke verification.
- Added investigation creation/attachment, assignment and reassignment, priority/deadline updates, internal notes, status changes, escalation, activity history, and reason-required false-positive dismissal. Existing reviewer investigations remain available and feed the unified workflow.
- Added granular permissions for reading trust data, managing investigations, changing detection rules and creating transparency drafts. Rule threshold/severity changes are bounded and versioned; manual review is enforced. Transparency snapshots remain internal drafts and are not published.
- Kept evidence-dependent detection disabled unless the evidence storage health check confirms storage, scanning and retention readiness. Existing verification decision safeguards were not changed.

### Phase 07 validation

- Admin `npm run typecheck`, `npm run lint`, and `npm run build` passed. The typecheck was rerun after the build completed because running build and typecheck concurrently briefly removed generated `.next/types`.
- Admin `npm run test:security` passed 7/7.
- `TRUST_SAFETY_INTEGRATION=1 node --env-file=.env.local --import tsx --test tests/trust-safety-database.test.ts` passed on the test's explicitly checked direct development connection and branch. Detection, assignment/status history, false-positive dismissal, immutable rule versioning and audit behavior were exercised; all fixtures were rolled back.
- No production database was accessed or modified. No authenticated browser test was performed.

### Remaining limitations

- R2, malware scanning and retention are still unconfigured. Evidence-file fingerprint/reuse checks and other evidence-dependent decisions remain disabled; no secure-evidence readiness is inferred from configuration alone.
- Invitation conversion and incentive campaign metadata provide investigation signals only. They cannot establish review gating, incentivization or fraud without further evidence; no automatic enforcement is performed.
- Authenticated end-to-end browser workflows and a full Admin-to-Business-to-Consumer acceptance run were not performed for this phase. No Business or Consumer application source was changed.
- Public transparency report publication, advanced AI/third-party detection, and customer persistent-auth notifications remain deferred.

## Phase 08 — Subscription plans, billing and finance

### Completed

- Added permission-protected plan, subscription, usage, financial-record, billing-profile, tax-rule, promotion, redemption-history, and adjustment views and APIs. Finance managers can administer financial settings; analysts receive aggregate finance analytics only.
- Added versioned plan drafts and publication. Published terms are immutable, each business subscription retains its exact plan version, and publishing a new version does not rewrite existing subscribers.
- Added business subscription search/status views, recorded feature usage and limits, cancellation/downgrade controls where the action does not require an external provider, and workspace-filtered administrative history. Provider-managed changes must continue through the existing Business billing flow; Admin does not claim an unconfirmed provider action succeeded.
- Added maker-checker approval for trial extensions, time-limited complimentary access, credit notes and refunds. Independent administrators are required. Refund approvals remain `awaiting_provider`; the Admin system creates neither a successful payment nor a completed refund.
- Added billing profile/GSTIN updates, non-overlapping effective tax configuration, promotion draft/publish/pause/archive, and provider-event redemption history. Tax changes do not recalculate existing invoices; promotion checkout application remains disabled.
- Added finance summaries from actual subscription and billing records. Recurring contract value, invoiced amounts, open invoices, pending/failed payments, completed collections, credits and completed refunds are separately labeled and grouped by currency. Churn is withheld until status history has adequate coverage. CSV export includes billing periods/tax fields and rejects exports above 10,000 rows rather than silently truncating.
- Updated Business entitlement enforcement for expired trials, complimentary terms and effective scheduled cancellations. Scheduled free-plan changes are applied on the first Business billing request after their effective time and recorded in Business billing audit history. Refund webhook records link to source payments; `refund.created` remains pending and only `refund.processed` is recorded as completed.
- Added lifecycle baselines for newly inserted subscriptions and status-change tracking. Published plans, subscription changes, financial adjustments and administrative changes retain auditable histories.

### Phase 08 database changes and deployment

- The Business billing schema prerequisite (`024_phase09_billing_subscriptions.sql`) was already present on the verified development branch.
- Applied Admin migration `010_admin_billing_finance.sql` to `verity-development` (`br-falling-frog-be8oqcyu`, database `neondb`) through the direct, unpooled connection. Admin migrations `001`–`009` were already recorded as applied.
- Dry-ran migration `011_admin_subscription_lifecycle.sql` in a transaction and rolled it back, then applied it to the same verified development branch. It creates baseline events for subscriptions inserted after migration 010.
- Migration command: `node --env-file=.env.local scripts/migrate.mjs`. The package script `npm run db:migrate` alone does not load `.env.local` and failed safely before connecting because the connection variable was absent.
- Both local `.env.local` files remain excluded from Git. No production database was accessed or changed.
- No destructive down migration is provided. Application rollback can use the prior application build while retaining the additive schema. Do not manually drop billing/history tables or erase financial records; any schema restoration requires a separately reviewed development-branch snapshot and dependency plan.

### Phase 08 validation

- Admin `npm run typecheck`, `npm run lint`, `npm run test:security` (7/7), `npm run build`, and `git diff --check` passed.
- `BILLING_FINANCE_INTEGRATION=1 node --env-file=.env.local --import tsx --test tests/billing-finance-database.test.ts` passed 1/1 on the explicitly checked direct development endpoint/branch. It covered plan-version immutability and subscriber preservation, lifecycle events, financial totals, and maker-checker constraints; all Admin fixtures were rolled back.
- Business `BILLING_INTEGRATION=1 node --env-file=.env.local --test tests/billing-database.test.js` passed 1/1 on the same explicitly checked development branch. It exercised scheduled free-plan application/audit, trial and complimentary expiry, cancellation expiry, and invitation usage limits; temporary workspace and plan fixtures were cleaned up.
- Business `node --env-file-if-exists=.env.local --test tests/billing.test.js` passed 4/4. `node --check server.js`, Business `npm run build` (33 screens/routes), and `git diff --check` passed.
- Authenticated browser acceptance and live provider checkout/refund tests were not performed.

### Remaining dependencies and limitations

- Payment checkout, recurring provider changes/cancellation, refunds, and webhook-driven activation remain with the existing Business provider flow. Admin cannot activate paid access from an unverified claim or directly cancel a provider-managed subscription. Approved refunds remain `awaiting_provider` until externally reconciled; Admin does not issue provider refund requests or correlate a provider refund reference back to an adjustment.
- Promotions are configuration-only until a verified checkout integration applies them and records redemptions. No promotional discount, payment, invoice, or collection is simulated.
- Plan prices are INR-only today; currency-grouped reporting avoids combining currencies and leaves multi-currency pricing for a later phase.
- Invoice downloads remain in the existing Business billing experience; Admin provides directory/export oversight rather than creating duplicate invoices.
- No authenticated Admin browser session was available, so interactive maker-checker approval, provider handoff, and cross-application browser synchronization remain unverified. Database, permission-map, build and server-side entitlement checks passed.

## Secure Super Admin test-account setup and preview repair

### Implemented

- Added `npm run admin:create-test-account`. It requires an interactive terminal, prompts for the email, masks and confirms the password, and never accepts credentials through arguments or environment variables.
- The command validates pooled and direct database URLs, confirms the live database, Neon branch ID and endpoint ID are the authorized `verity-development` target, validates the matching Neon Auth URL, and requires the admin tables and local preview before provisioning.
- Account creation uses Neon Managed Better Auth's email sign-up endpoint, then signs in through the existing same-origin Admin auth proxy. No public sign-up or admin-role endpoint was added to the dashboard.
- The command grants `super_admin` only after successful sign-in, does not overwrite a different or suspended admin role, and records the assignment in the Admin audit log. It then checks session lookup, protected API/page access, sign-out and access denial after sign-out.
- Added `npm run admin:verify-test-account` to find the already-provisioned active Super Admin account on the verified development branch, send an email-verification OTP through Managed Better Auth, accept the code only in a masked private terminal prompt, and confirm the resulting verification state from the database. It does not expose a public verification route or bypass Auth.
- Hardened the existing `admin:grant` command to use only the authorized development branch and direct connection.
- Fixed recurring dev stylesheet/chunk 404s by assigning development builds to `.next-dev` and production builds to `.next`; added generated-dev output to Git and ESLint ignores. This prevents a production build from replacing assets served by a running dev preview.

### Validation and actual results

- Read-only connection checks passed: direct and pooled database variables target the authorized development endpoint; the live PostgreSQL branch/endpoint settings match the authorized development branch; Neon Auth returned HTTP 200 and its URL host/path match that branch.
- Restarted the Super Admin preview at `http://127.0.0.1:3000/login`. After a production build ran alongside the preview, a fresh browser load showed the login stylesheet as `text/css`, all requested CSS/JavaScript chunks returned HTTP 200, the login layout had applied grid styles, and there were no browser console/page errors.
- The previous shared-output dev process had a stale webpack chunk failure (`MODULE_NOT_FOUND`) and briefly returned HTTP 500 for `/login`; after the isolated-output restart, repeated login loads and assets remained healthy.
- Unauthenticated checks: `/admin` redirected to `/login` (307), `/api/admin/session` returned 401, and the Admin auth proxy rejected public sign-up (404).
- `npm run typecheck`, `npm run lint`, `npm run test:security` (10/10), `npm run build`, JavaScript syntax checks, and `git diff --check` passed. A typecheck run concurrent with `next build` briefly failed while Next regenerated `.next/types`; rerunning it after the build completed passed.
- A read-only check after the setup attempt found a development Auth account with a password credential, active `super_admin` membership and the setup audit event. The account's email-verification flag is false. An Auth verification-email request had previously been accepted, but mailbox delivery and code entry were not confirmed; verification codes expire and must be requested again if stale. No email, password, user ID or token was read or recorded.
- The reported sign-in returned HTTP 401 before the setup command could run its session checks. The account and role exist, but that attempt's cause cannot be distinguished without the private credentials or Auth error code. The setup command now reports a safe Auth error code when available instead of treating all 401 responses as an email-verification failure.
- Neon documentation confirms email verification by code uses Managed Better Auth Email OTP (`emailOtp.sendVerificationOtp` with `email-verification`, then `emailOtp.verifyEmail`). The private command uses those Auth endpoints and never changes branch Auth settings.
- No migrations or production database/configuration changes were made during account troubleshooting.

### Remaining blockers

- Do not create a duplicate account. Run `npm run admin:verify-test-account` in a private terminal, enter the existing account email, and enter the newly received six-digit code at the masked prompt. Then try the Admin login with the original password used to set up the account. If the code is not delivered or Auth rejects the password, inspect the specific safe error code and branch-level Managed Auth email/verification configuration; do not bypass verification or alter the stored password directly.
- Authenticated interactive browser testing and an authenticated ordinary customer/business-account denial test remain pending because no credentials were entered here. Automated authorization tests confirm that missing, customer/business, and suspended memberships do not authorize an account; unauthenticated route denial and disabled public admin sign-up were verified live.
- `NEON_AUTH_JWKS_URL` is not present in the Super Admin local environment. The current Admin login validates Neon Auth sessions through `get-session` and does not use JWKS; configure the matching development JWKS URL only if a future Admin flow requires JWT verification.

## Phase 09 — Platform Support and Ticket Management

### Completed

- Added the shared Admin support inbox for Consumer enquiries and Business support requests, with search, category/priority/status/source filters, unassigned and overdue views, sorting, pagination, staff assignment, and ticket-level conversation/history.
- Added ticket operations for public replies, private internal notes, status/priority/category/deadline/tag changes, escalation, duplicate linking, related-record links, resolution summaries, reopening, saved response templates, and configurable priority-based response/resolution SLAs. Ticket changes, messages and administrative actions are recorded in the append-only support/audit histories.
- Added database-derived totals, unresolved/overdue counts, first-response and resolution metrics, category/priority breakdowns, staff workload, monthly created/resolved trends, and permission-gated satisfaction statistics. Resolution metrics use immutable status-event history so reopening a ticket does not erase its earlier resolution record.
- Connected existing Business support requests to shared tickets through a database trigger/backfill. Admin assignment/status changes synchronize to the Business request; public replies/status changes create existing workspace notifications. Business users can view public conversation history and reply/reopen through the existing authenticated workspace flow; internal notes are excluded.
- Added Consumer enquiry and optional satisfaction-feedback endpoints/UI. Consumer enquiries are contact-detail records only; persistent Consumer authentication and customer accounts are not represented as implemented. Feedback tokens and intake rate-limit identifiers are stored hashed. Customer email/WhatsApp/SMS notifications remain disabled.
- Added granular support permissions, permission-controlled PII/feedback access, active-admin assignment validation, audit records, same-origin/rate-limited Consumer intake, and explicit unavailable/empty/error states. Attachments remain disabled pending secure storage and malware scanning.

### Database changes and safety

- Dry-ran and applied additive migrations `012_admin_platform_support.sql` and `013_admin_support_sla_trigger_fix.sql` only to the explicitly verified `verity-development` branch (`br-falling-frog-be8oqcyu`, endpoint `ep-sweet-rice-bebkkoz6`, database `neondb`) through the direct connection. Migration 013 resolves an ambiguous PL/pgSQL SLA-policy column/variable reference discovered by the first integration run.
- The Admin migration runner now loads the local environment and validates both configured direct/pooled database URLs plus the connected Neon database, branch and endpoint before migration writes.
- The database-backed support test passed 1/1. It covered Business ticket creation, SLA defaults, staff assignment, public/internal replies, escalation, resolution/reopening history, Business status synchronization, public-message visibility, workspace notification/audit rows, Consumer enquiry and feedback, permissions, and resolution/monthly analytics. Fixtures were rolled back; a follow-up read-only check confirmed zero support tickets and zero Business support requests remain, with migrations 012 and 013 recorded as applied.
- No production database was accessed or modified.

### Validation

- Admin: `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:security` (11/11), `npm run test:support:database` (1/1), and `git diff --check` passed.
- Business: `npm test` passed 25 tests with 3 unrelated opt-in database tests skipped; build checks for all 33 dashboard screens/routes, JavaScript syntax checks, and `git diff --check` passed.
- Consumer: all 9 tests passed, including support intake/validation/same-origin checks; typecheck, lint, production build, and `git diff --check` passed.

### Remaining limitations

- Authenticated Admin/Business browser workflows and a complete live cross-application browser acceptance run remain unverified. Business synchronization is covered by the shared-database integration test, not an authenticated browser session.
- Consumer account authentication is not implemented. Consumer ticket history is therefore not presented as an authenticated account feature; customer notifications are prepared for future authentication/integration work but are not sent.
- External email, WhatsApp and SMS delivery remains deferred. Attachments remain unavailable until secure object storage, malware scanning and retention are configured.
- Related-record links are supported only for existing workspace-scoped records; no external email or notification provider was configured or exercised.

## Phase 10 — Content Management and CMS

### Completed

- Implemented the `/admin/content` CMS with permission-gated pages, homepage/page sections, help articles and FAQs, policies, announcements, categories, navigation, redirects, approved media references, revision history/restoration, scheduling, editorial assignment/notes, previews, and database-derived content analytics.
- Added server-side content validation and safe Markdown-only rendering. HTML, embedded images, unsafe links, malformed slugs/paths, duplicate canonical URLs, redirect loops, and category-parent cycles are rejected. Legal policies require the current revision to be approved before publishing or scheduling.
- Publication uses immutable snapshots: editing a live item keeps its previous published content visible until the new version is published; future scheduled versions remain private until due. Navigation and redirect edits also preserve their prior published snapshots. Publishing invalidates the public surface through database-backed reads; no external cache integration is required.
- Connected published content to the Consumer site: homepage sections/hero, featured items, announcements, page/policy/help article routes, configured navigation, page SEO metadata, feedback, dynamic sitemap entries, and published redirects. Consumer helpfulness feedback is anonymous and is not represented as a persistent customer account.
- Connected business-audience help/policy content and announcements to the Business portal. Authenticated workspace administrators can accept an exact published policy revision; the acceptance is recorded against the user/workspace, mirrored to workspace consent records, and audited. Consumer policy acceptance is not claimed because persistent Consumer authentication is not implemented.
- Media uploads remain disabled. The directory only permits existing public images with a clean malware scan; the read-only inventory found no eligible assets.

### Database changes and safety

- Dry-ran and applied additive migration `014_admin_content_management.sql` only to the explicitly verified `verity-development` branch (`br-falling-frog-be8oqcyu`, endpoint `ep-sweet-rice-bebkkoz6`, database `neondb`) through the direct, branch-guarded migration runner. Migrations 012 and 013 were already applied. No production database was accessed or modified.
- A development database integration test passed 1/1. Transactional fixtures exercised draft privacy, audience filtering, publish snapshots, preserved live content while editing/restoring revisions, due/future scheduling, policy approvals and idempotent workspace acceptance, helpfulness statistics, and navigation/redirect snapshot behavior. The transaction rolled back; a branch-guarded read-only check confirmed zero leftover CMS test content, feedback, acceptances, navigation, redirects, or workspaces and confirmed migration 014 is recorded.
- Final read-only counts on the authorized branch: 0 CMS content records, 9 seeded help categories, 0 eligible scanned public media assets, and 0 test fixtures.

### Validation

- Admin: typecheck passed; security and CMS validation tests passed 13/13; database integration passed 1/1; lint and production build passed with one `next/no-img-element` warning in the approved-media preview; `git diff --check` passed.
- Consumer: typecheck, lint, production build, and server/API syntax checks passed. Evidence tests passed 2/2, support tests 3/3, and review-report tests 4/4.
- Business: server/client syntax checks and the 33-screen/routes build passed; 25 tests passed and 3 unrelated opt-in database tests were skipped; `git diff --check` passed.

### Remaining limitations

- Authenticated Admin and Business browser workflows and a complete live cross-application browser acceptance run remain unverified. Database integration covered publication/storage semantics, not authenticated HTTP/API calls.
- The development database currently has no editor-created CMS pages or approved media assets; the CMS is functional but public content must still be authored and approved by authorized staff.
- Business announcements display in the portal but do not yet create persistent workspace notifications. External email, WhatsApp, SMS, and other integrations remain deferred.
- New uploads remain disabled until secure storage and malware scanning are configured. Consumer account authentication and per-account policy acceptance remain unavailable.

## Cross-application authentication — current status (2026-12-20)

This update supersedes earlier phase notes that described Consumer sign-in as preview-only or Business authentication as email/password-only.

### Implemented

- Consumer, Business, and Super Admin now use the existing Managed Better Auth service on `verity-development` for email/password sign-in, Google sign-in, email verification, password recovery, session restoration, and sign-out. OAuth verifier forwarding is handled by each app's same-origin Auth proxy.
- Consumer account APIs require the current Auth session. Review submissions use the verified session user ID; historical reviews are not linked by matching an email address. Support enquiries can retain contact-only identity when submitted without an authenticated Consumer session.
- Business sign-in and signup are connected to the existing workspace membership model; session authentication does not bypass workspace membership or tenant checks.
- Super Admin public registration remains disabled. Server-side Admin membership and permission checks determine access; Google authentication does not create an Admin role. A private, development-branch-guarded account setup command requires email verification before granting the initial Super Admin role.
- Fixed the private Admin setup command's verification query to use Neon Auth's actual `"emailVerified"` column. The previous `email_verified` column name did not exist and prevented reliable verification-state handling.
- Applied additive migration `015_consumer_account_auth.sql` only to the verified `verity-development` branch. It adds nullable review-user linkage plus Consumer profile/notification tables and does not associate historical reviews. Production was not accessed or modified.
- Added the Consumer development `NEON_AUTH_BASE_URL` to its ignored local `.env.local`, matching the already-configured Business/Admin development Auth endpoint. No credential was added to source control.
- Google was already enabled on this branch with Neon's shared development credentials; no provider credentials were added or replaced. Added explicit local trusted origins for Admin, Business, and Consumer, including the Consumer's `127.0.0.1` origin.

### Validation and actual results

- Development Auth session and JWKS endpoints returned HTTP 200; Auth configuration and database branch/endpoint were checked against `verity-development`.
- Read-only branch-guarded inspection found two active development Super Admin memberships; both linked Auth users are email-unverified and have password credentials. Because branch Auth requires email verification, this is the likely cause of the earlier HTTP 401; the supplied password was not available to test, so it remains a possible additional cause.
- Google OAuth initiation through each app proxy returned HTTP 200 and handed off to `accounts.google.com` with HTTP 302. This confirms provider configuration and callback-origin acceptance, but not a completed Google login or session.
- Live unauthenticated checks returned Admin `/api/admin/session` HTTP 401 and `/admin` redirect 307 to `/login`. Admin permission tests passed 13/13, including non-admin membership denial.
- Added an Admin login verification step: an email-verification-required sign-in now offers an explicit OTP request, six-digit entry, and verification before the user signs in again. The same-origin proxy only allows the two required OTP endpoints; public Admin registration remains blocked. The development account and database were not changed while adding this UI.
- The Neon shared email provider is configured, but Neon does not support its test-email operation with the shared provider. No diagnostic email was sent; real OTP delivery still needs to be confirmed in the account mailbox.
- Restarted all three local previews: Consumer `http://127.0.0.1:5173/#/auth/signin`, Business `http://localhost:4174/screens/business_login.html`, and Admin `http://localhost:3000/login`. Consumer `/`, `/api/health`, and Auth session returned HTTP 200; Business login returned HTTP 200; Admin `/login` returned HTTP 200. Admin stylesheet returned HTTP 200, and Consumer/Business sign-in pages rendered with their existing styles.
- Port 4173 was occupied by an unrelated local project and was left untouched. Started this Business preview on port 4174 instead; that origin is included in the development Auth trusted-domain list.
- Admin typecheck and production build passed. Admin security/auth tests passed 13/13. ESLint completed with 25 warnings and no errors.
- Admin Consumer-auth and support database integration tests each passed 1/1 on the branch-guarded development connection; fixtures were transactionally rolled back. The support test covered Business ticket synchronization, replies, assignments, escalation, resolution/reopening, permissions, and notification behavior. The Consumer-auth database test covered schema linkage and ensured internal support notes do not create customer notifications.
- Business `npm test` passed 27 tests; 3 opt-in database tests were skipped. Business production build passed. No separate Business lint or typecheck scripts are configured.
- Consumer Auth API tests passed 3/3 and Auth Playwright tests passed 5/5 using mocked Auth responses. Consumer typecheck, lint, and production build passed. These mocked browser tests validate UI behavior but do not establish a real authenticated session.
- Admin and Business were not browser-tested with an authenticated account. The existing development Super Admin test account remains unverified; a previous sign-in attempt returned HTTP 401. No new account was created and no verification was bypassed.

### Remaining blockers and configuration

- A controlled mailbox and authorized test accounts are still needed to verify real email verification, password reset, email/password login, logout, session persistence/expiry, completed Google OAuth, cross-provider account linking, and authenticated browser flows across all three applications. Account-linking collision behavior has not been exercised; the apps do not link accounts using an unverified email match.
- The Admin OTP UI is implemented, but actual code delivery and successful entry remain unverified until the user requests a code through the login page and checks the mailbox.
- The development branch uses Neon's shared Google credentials, which are for internal development/pre-production testing only. Production requires VERITY-owned Google OAuth credentials, provider callback URLs of `{NEON_AUTH_BASE_URL}/callback/google`, and trusted application origins. The production origins and credentials were not supplied or configured.
- The current development email provider is Neon's shared provider. Configure custom SMTP for production delivery and register the production application name and trusted domains; disable localhost access on the production Auth branch. Verification-code delivery was not tested.
- Consumer's Auth base URL is now present only in the ignored local environment. Set the matching branch-specific `NEON_AUTH_BASE_URL` in each deployed Consumer environment; Business and Admin deployments also require their matching branch Auth URLs. Admin's current server-side session validation does not require `NEON_AUTH_JWKS_URL`.
- To create or configure your own development Super Admin account, run `npm run admin:create-test-account` from a private interactive terminal in the Admin repository. It prompts for email, masks the password, requests an OTP when needed, signs in through Managed Auth, and grants the `super_admin` membership only after verification. It reuses an existing account and will not overwrite a different or inactive role. If the password is rejected, use **Forgot password?** at the Admin login and rerun the command; no role is granted on failed authentication.
- No additional Neon Console action is required for local development: shared Google is enabled, shared email/OTP is configured, and the localhost trusted origins are present. Production still requires VERITY-owned Google OAuth credentials and callback registration, production trusted origins, custom SMTP, and localhost access disabled. The production origins and credentials were not supplied.
- Real email/OAuth tests, production configuration, and authenticated customer/business denial tests remain outstanding. No production database or Auth configuration was accessed or changed.

## Phase 11 — Platform Notifications

### Completed

- Added a shared in-app notification directory spanning Consumer, Business, and Admin records, with search, platform/category/priority/read-state filters, pagination, unread/delivery indicators, and permission-gated message bodies.
- Added category preferences with mandatory security/policy categories, transactional/promotional defaults, preference history, versioned templates, campaign drafts/previews/scheduling/publication/cancellation, campaign run statistics, and record-backed analytics.
- Connected campaign delivery to verified, active Neon Auth users and existing Consumer accounts, Business workspaces/memberships, and active Admin memberships. Business notifications remain workspace-scoped; read state is taken from each platform's existing feed.
- Wired Admin support assignment/escalation and public Consumer support replies to in-app notifications. Internal support notes do not notify customers. Campaign IDs and per-recipient idempotency keys prevent duplicate campaign deliveries.
- Added granular read, analytics, PII, template, and campaign permissions; server-side authorization, audit events, same-platform deep-link validation, and loading/empty/error/confirmation states. No file uploads or external delivery channels were enabled.

### Database changes and actual records

- Applied migrations `016_platform_notifications.sql` and `017_notification_escalation_recipient_idempotency.sql` only through the branch-guarded direct-connection migration runner. The runner verified the configured `verity-development` database (`neondb`, branch `br-falling-frog-be8oqcyu`, endpoint `ep-sweet-rice-bebkkoz6`). No production database was accessed or modified.
- The database-backed integration test passed 1/1 and rolled back all fixtures. It covered template revision creation, audience targeting across feeds, duplicate campaign prevention, mandatory/opt-out preference behavior, due scheduled delivery, workspace-scoped Business delivery, Admin assignment/escalation, public-vs-internal Consumer support replies, and delivery status/run records.
- A branch-guarded read-only check after the test found 0 Consumer notifications, 0 Business notifications, 0 Admin notifications, 17 active categories, 0 templates, 0 campaigns, 0 campaign runs, and 0 leftover test tickets. Analytics therefore correctly reports zero historical activity until records are generated.
- The escalation idempotency correction gives each administrator a distinct key, ensuring a multi-admin escalation notifies each eligible Super Admin.

### Validation

- Admin: typecheck passed; security/permission suite passed 16/16; lint completed without errors; production build passed.
- Consumer: typecheck, lint, and production build passed; evidence tests passed 2/2 and support tests passed 3/3.
- Business: `npm test` passed 27 tests, with 3 opt-in database tests skipped; build checks for 33 screens/routes and JavaScript syntax checks passed.
- No authenticated cross-application browser acceptance run was performed. Database integration verifies shared writes and tenant scoping, not a live authenticated browser session.

### Remaining limitations

- Scheduled campaigns are processed only when the authorized Admin processor action runs; no recurring worker is configured, so exact-time delivery is not guaranteed. Failed runs are recorded and may be retried on a later processor invocation.
- In-app delivery only is implemented. Email, SMS, WhatsApp, and push delivery remain deferred; no delivery is reported for those channels.
- Automatic event integration includes existing Business notification emitters plus Admin support assignment/escalation and public Consumer support replies. A centralized background retry worker for every event family is not configured.
- The current development database contains no notification history, templates, or campaigns. Live delivery metrics and historical trends will remain zero until actual events or authorized campaigns create records.

### Admin Phase 12 — Platform Analytics and Reporting

- Replaced the Platform Analytics placeholder with database-backed customer, business, catalogue, review, trust/safety, support, customer-issue, and in-app notification metrics. Date filters use UTC calendar boundaries, equal-length previous-period comparisons, daily trends, rating/category breakdowns, and sample-size/coverage indicators. No historical reviews are linked by email.
- Business account totals use registered workspaces; active/inactive and verified/unverified states are explicit. Published review totals combine the Consumer and Business sources and disclose that cross-source deduplication is unavailable. Product/service review counts use the existing review links.
- Revenue, projected MRR/ARR, recorded collections/refunds, subscription activity, churn, and billing exports reuse the existing Finance API and its permission/audit rules rather than introducing competing finance calculations.
- Added an aggregate-only Reports Centre with predefined report groups, custom date ranges, per-admin saved configurations, printable output, CSV export, generation history, export audit events, and separate report read/manage/export permissions. Scheduled execution and external delivery remain disabled.
- Applied only `018_platform_analytics_reports.sql` through the guarded migration runner to `verity-development` (`neondb`, branch `br-falling-frog-be8oqcyu`, endpoint `ep-sweet-rice-bebkkoz6`). Migrations `001`–`017` were already recorded as applied. Production was not accessed or modified.

### Database-backed results and actual development records

- `npm run test:analytics:database` passed 3/3 tests. The integration test used a transaction and verified aggregate deltas for a Consumer profile/review, Business workspace/listing, product/service, product/service reviews, published response, period filtering/comparison, saved-report upsert, and report history; all fixture writes were rolled back.
- The test also checks role boundaries and spreadsheet-formula-safe CSV quoting. `npm run test:security` passed 16/16 tests.
- A branch-guarded read-only check after the integration run confirmed: 1 non-deleted Business workspace; 0 Consumer profiles; 0 non-sample Business listings; 0 published Consumer or Business reviews; 0 approved active products/services; 0 support tickets; 0 customer-issue cases; 0 in-app notifications; and 0 saved reports/report runs. Migration 018 is recorded as applied. Metrics therefore show actual sparse-development data rather than sample values.

### Validation and remaining limitations

- Admin `npm run typecheck`, `npm run lint`, and `npm run build` passed. Full lint exits successfully; its existing warnings are outside the analytics files. Targeted analytics lint passed without warnings.
- Opening `/admin/analytics` without an authenticated admin session redirected to the existing sign-in page. No authenticated browser session was available, so interactive post-login UI acceptance was not performed.
- Consumer geography, traffic/session engagement, retention cohorts, historical moderation-state snapshots, false-positive rates, moderation turnaround, and normalized product/service experience ratings are unavailable in current source records. Business category counts are listing-record counts and are not deduplicated across workspaces. Support response-time detail remains in the existing Support analytics module.
- Finance reports and billing CSV remain in the existing Finance module. Analytics CSV contains aggregate metrics only. Scheduled report execution is not configured; no external reporting delivery was enabled.
