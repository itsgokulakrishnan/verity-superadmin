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
- [x] Ran security tests successfully: 4 tests passed.

## Data and integration constraints

- Customer sign-in in the inspected consumer app is a frontend preview; the current platform schema does not provide unique consumer-account totals. The dashboard does not invent them.
- Business customer records are scoped records, not unique consumer accounts.
- Support submissions do not have a ticket status lifecycle, so pending ticket counts are unavailable.
- Revenue is derived from completed recorded payments and refunds, without foreign-exchange conversion.
- Business metrics count business-workspace records; review-source totals are flagged partial because cross-source deduplication is unavailable.
- Deferred modules and external store/AI integrations are intentionally not implemented or modified.
- A live Neon database and Neon Auth configuration are required to validate the SQL and sign-in flow. Configure `DATABASE_URL` (prefer `DATABASE_URL_UNPOOLED` for migrations), `NEON_AUTH_BASE_URL`, and `ADMIN_APP_URL`, apply the migration, and provision an existing user with `npm run admin:grant -- <email> <role>`.

## Validation status

- [ ] `npm run typecheck` — blocked: dependency install was incomplete after the shared machine ran out of disk space.
- [ ] `npm run lint` — blocked: dependency install was incomplete after the shared machine ran out of disk space.
- [x] `npm run test:security` — 4 tests passed with the installed `tsx` executable.
- [ ] `npm run build` — blocked: Next.js dependencies were incomplete after the install failure.
- [ ] Live database migration and Neon Auth sign-in (requires project credentials/configuration)
