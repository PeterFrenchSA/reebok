# AGENTS.md

## Project

Reebok House Manager is a `Next.js 15` App Router application with `Prisma` and `PostgreSQL`.

Primary domains in this repo:

- public and member/admin booking workflows
- role-based portals for guests, members, and admins
- finance, fees, expenses, and payment tracking
- assets and maintenance workflows
- decision voting
- invitation and account administration
- email template management
- admin-only user guide and private app-feedback discussions
- model-free Telegram availability and account linking

## Main Stack

- `next`
- `react`
- `typescript`
- `prisma`
- `postgresql`
- `zod`

## Important Directories

- `src/app`
  - App Router pages and API routes
- `src/components`
  - client and server UI components
- `src/lib`
  - auth, RBAC, booking, mail, and utility logic
- `prisma`
  - schema and seed data
- `PRIVATE_UPLOAD_DIR`
  - persistent private document blobs outside the public directory

## Role Model

Roles:

- `SUPER_ADMIN`
- `ADMIN`
- `SHAREHOLDER`
- `FAMILY_MEMBER`
- `GUEST`

Current intent:

- `SUPER_ADMIN` and explicitly appointed `ADMIN` accounts are admin-capable roles
- `SHAREHOLDER` has member capabilities plus full read-only financial visibility and exports, not imports or editing
- `FAMILY_MEMBER` has member capabilities
- `GUEST` is restricted to guest-facing flows only

Permission checks are centralized in `src/lib/rbac.ts`.

Do not bypass RBAC in UI or API code.

## Security Guardrails

These are important and should be preserved unless there is a deliberate redesign:

1. Auth impersonation headers
- `x-user-id` and related dev auth headers are for local development only.
- Do not allow them in production.
- See `src/lib/auth.ts`.

2. Session secret
- Production must use a real `SESSION_SECRET`.
- Do not reintroduce placeholder fallback behavior in production.

3. Booking management access
- Authenticated users may manage a booking only if they are the owner or have admin permission.
- Anonymous reference/email lookup requests an emailed private link; it must never authorize reading or editing by itself.
- Booking manage tokens are stored hashed at rest; legacy plaintext tokens may still appear during rollout and should remain temporarily compatible.
- Token checks must remain timing-safe.
- See:
  - `src/app/api/bookings/manage/route.ts`
  - `src/lib/booking-manage.ts`
  - `src/lib/tokens.ts`

4. Booking visibility
- Guests must not receive shared house booking data.
- Non-admin members may see shared booking summaries, but not private audit/requester detail.
- Keep non-admin booking payloads redacted.
- See:
  - `src/app/api/bookings/route.ts`
  - `src/components/ActiveBookingsPanel.tsx`

5. Super-admin protection
- Only super-admins may create or manage `SUPER_ADMIN` accounts.
- See:
  - `src/app/api/users/route.ts`
  - `src/components/AdminUserManager.tsx`

6. Upload safety
- Documents are staged privately and claimed once in the parent transaction. Downloads check current record permissions; never serve the old public directory. Use the Release 1 runbook for existing volumes and all four attachment fields.
- See:
  - `src/app/api/uploads/route.ts`
  - `src/app/api/payments/route.ts`
  - `src/app/api/expenses/route.ts`
  - `src/app/api/assets/route.ts`
  - `src/app/api/maintenance/tasks/route.ts`

7. Cron protection
- Scheduled job routes must require `CRON_SECRET` in production.
- See `src/app/api/jobs/subscription-reminders/route.ts`.

8. Invitation token handling
- Invitation tokens are stored hashed at rest.
- Rejected invitations should rotate to a fresh token before emailing a new registration link.
- The accept flow currently supports legacy plaintext invitation tokens for compatibility with older data.
- See:
  - `src/app/api/invitations/route.ts`
  - `src/app/api/invitations/accept/route.ts`
  - `src/app/api/invitations/[id]/review/route.ts`
  - `src/lib/tokens.ts`

9. Request throttling
- Keep public/auth/token-heavy routes rate limited.
- The current limiter is process-local and suitable as a lightweight guard, not a distributed abuse-prevention layer.
- See `src/lib/rate-limit.ts`.

10. Availability and Telegram
- Pending and approved bookings both block their accommodation; room bookings may overlap only in different rooms.
- Member/family (`INTERNAL`) stays are capped at 10 nights per booking, including admin member-rate stays; guest/external stays retain 90 nights. Reuse `src/lib/stay-limits.ts` in UI and shared server checks. No admin override or cumulative cross-booking limit exists. Existing records remain intact, but edits/approval/conversion must satisfy the cap; only entirely past historical imports are exempt.
- All availability-changing writes must use `withBookingLock` and the shared reservation checks in `src/lib/availability.ts`, including imports.
- Telegram is read-only availability, without an AI model or booking mutations.
- Verify the webhook secret, link active member/admin accounts through hashed single-use tokens, and recheck permissions on each update and before protected delivery.
- Approved groups offer a private-chat handoff, never shared booking details.
- See `docs/TELEGRAM.md` for configuration and rollout requirements.

11. Member accommodation and pricing
- `/member/book` allows member-capable accounts to reserve rooms or the whole
  house using the existing six guest categories. Guests remain whole-house-only.
- `/admin/pricing` publishes dated tariffs and manages bookable rooms. Preserve
  saved booking totals; new pricing versions do not reprice existing stays or
  change individual subscriptions. Do not silently create fallback tariffs.
- Room 5 is capped at two pending confirmation of its extra bed. The confirmed
  catalog is in `src/lib/room-catalog.ts`. Install it only into an empty inventory;
  never overwrite existing room identities or allocations automatically.
- Accommodation corrections require admin permission, a reason, optimistic
  concurrency and the booking lock. Reprice explicitly, audit and reset approval.
  Public-to-member conversion requires an active member owner. No correction
  email is sent automatically; the UI must say so.

## Local Development

Typical commands:

```bash
npm install
npx prisma generate
npx prisma db push
SEED_DEMO_USERS=true npm run prisma:seed
npm run dev
```

Production-style validation:

```bash
npm run lint
npm run build
```

If Prisma schema changes:

```bash
npx prisma generate
npx prisma db push
```

## Environment Variables

Important env vars:

- `DATABASE_URL`
- `SESSION_SECRET`
- `CRON_SECRET`
- `APP_BASE_URL`
- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USER`
- `SMTP_PASS`
- `SMTP_FROM`
- `APPROVER_EMAILS`
- `ALLOW_DEV_AUTH_HEADERS`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_BOT_USERNAME`
- `TELEGRAM_WEBHOOK_SECRET`
- `SEED_DEMO_USERS`

Rules:

- `ALLOW_DEV_AUTH_HEADERS` should stay `false` outside local development.
- `SESSION_SECRET` must be real in production.
- `CRON_SECRET` should be set in production.

## Seed Accounts

Local seed accounts are useful for smoke testing:

- `admin@sandeney.co.za` / `admin1234`
- `member@sandeney.co.za` / `member1234`

Treat these as local-only defaults. Demo accounts are created only with
`SEED_DEMO_USERS=true` outside production mode; never enable this on a server.
Existing seeded accounts are not removed by the guard and must have their passwords changed.

## Expected Verification Before Handoff

At minimum:

```bash
npm run lint
npm run build
npm test
npm run test:integration
npm run test:deploy
```

When touching access control, bookings, invitations, or finance flows, also verify the related HTTP routes or UI flows locally.
Integration tests require Docker and use a disposable, loopback-only database;
never substitute a real database. See `scripts/test-integration.sh`.

Recommended smoke-test areas:

- login and role redirects
- guest/member/admin booking access rules
- booking create/approve/reject/manage
- invitation accept/review
- upload + linked document workflows
- expenses/assets/maintenance
- decisions and voting

## Current Gaps Worth Keeping In Mind

These are known follow-up areas, not reasons to block normal feature work:

- Dependency advisories and wider finance/maintenance/deployment findings remain documented in `docs/REVIEW-2026-09-20.md`; do not assume this Telegram change resolves them
- current rate limiting is in-memory and should be replaced with a shared store if the app runs across multiple instances
- `next lint` is deprecated and should be migrated to ESLint CLI before Next 16
- automated tests cover the new booking/access/Telegram paths, not every legacy workflow or live external delivery

## Guidance For Future Agents

- Prefer changing API and UI together when role visibility is involved.
- Preserve existing route shapes unless there is a strong reason to change them.
- Avoid exposing private booking/user detail to the wrong role even if the current UI does not render it.
- If you add new uploaded file flows, reuse the private upload and record-binding helpers.
- If you add new privileged actions, add or reuse explicit RBAC permissions instead of role-checking inline everywhere.

## Deployment

- App Feedback is separate from guest feedback. All reads/writes require the
  `app-feedback:manage` permission; members/shareholders/guests must never see it.
  Preserve append-only replies/status history and optimistic status-update checks.
- Keep `src/lib/user-guide.ts` and the PDF generator aligned with actual UI
  capabilities. New feedback tables require the reviewed additive schema rollout
  in `docs/COOLIFY.md`; never reset or seed the existing production database.

- Current production is deployed through Coolify at `https://apps.virdict.com`
  (confirmed by the user on 2026-10-22), using repository branch `main` and the
  root Dockerfile. This supersedes the standalone `reebok.williamson.co.za`
  deployment and earlier instructions in chat history.
- Follow `docs/COOLIFY.md`. Use the existing Coolify application and verify its
  current public domain there before setting `APP_BASE_URL`, email links or
  Telegram webhooks; the Coolify management URL is not automatically the app URL.
- Verified on 2026-10-26: app UUID `rp0ajs1n448zkc2kdp0ll6hx` serves
  `https://reebok.williamson.co.za` from Coolify on `headless.webxpoint0.com`.
  The domain was retained; the old standalone deployment workflow was not.
  Scoped SSH backups/database operations are distinct from legacy deploy scripts.
- Keep credentials in Coolify runtime settings and preserve the existing
  PostgreSQL and uploads volumes. Do not repeat fresh-install/bootstrap steps
  for routine updates, reset data, or deploy to the old server.
- The SSH deployment commands below target the older standalone installation.
  Do not use them to update the current Coolify deployment.

- `npm run deploy -- check` is a read-only SSH preflight for the existing Ubuntu host.
- `check-fresh` is the read-only bootstrap preflight; explicitly approved `fresh` creates a separate empty database only after backing up the old installation. Never erase the old database or bypass the fresh-install identity checks.
- Fresh bootstrap generates strong server-side session/cron secrets and one explicitly named super-admin; credentials stay in the protected backup, never in source or logs. Legacy data/storage remain isolated, including on future updates.
- Deploy from a clean committed checkout using `npm run deploy -- deploy`; use an explicit schema mode for database changes.
- The managed runner uses non-root app builds, protected backups, shared settings/uploads and a brief stopped-app maintenance window.
- Application rollback never automatically restores the database. Never add forced schema reset/data-loss flags or overwrite secrets from a local environment file.
- See `docs/DEPLOYMENT.md`; do not run the legacy installer/updater over managed releases.

## Calendar and reporting guardrails

- Members may see the lead member/account name on shared calendars and summaries.
  This is an intentional privacy policy change: guest stays remain anonymous;
  contacts, private notes, room labels, tokens and other families' amounts stay
  redacted. Non-owner calendar IDs are synthetic and cannot authorize edits.
- Admin date corrections require a reason, optimistic version, current quote,
  booking lock and shared conflict checks; they reset approval and retain audit.
- Google Sheets is one-way reporting with admin-only `integrations:manage` access.
  Use one dedicated service account, runtime-only secrets, fixed Google endpoints,
  a database lease, literal cell values and one atomic batch for owned report tabs.
  Never send contact details, tokens, document URLs or private notes to Sheets.
- Google workbook sharing is independent of app RBAC. All tabs, including finance,
  are visible to anyone with workbook access; do not promise tab-level privacy.
- `GoogleSheetsSync` is an additive schema change. See `docs/GOOGLE-SHEETS.md` and
  `docs/COOLIFY.md`; no production reset/seed. Scheduled sync requires an explicit
  Coolify task. Tests must blank Google credentials and use a fake transport.
