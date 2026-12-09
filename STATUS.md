# SmartDine QR Ordering App: Status

**Last updated:** 2026-12-09 · **Branch:** `feature/standalone-ai-agent` · **App:** repo root (Next.js 16, port 3000)

This is the single source of truth for what is done, what is left, and what to do next on the QR ordering app. **Update it whenever you finish or start a piece of work.** Setup and usage details live in [README.md](README.md).

> The WhatsApp AI agent is a separate app on branch `feature/standalone-ai-agent`, with its own `smartdine-agent/STATUS.md`. Both apps share the Supabase project `smartdine-dev` but use different tables.

---

## 1. What this is

Customers scan a QR code on their table, browse the menu, order and pay from their phone; the kitchen and staff manage orders from dashboards; owners see sales reports.

**Stack:** Next.js 16.4 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Supabase (Postgres + Auth + Cron) · Stripe (test mode only).

**Order lifecycle**

```
customer places order ──► pending_approval ──(payment)──► received ──► preparing ──► ready ──► served
                                │                                      (kitchen / manager moves it)
                                ├─ Pay cash  → staff approve in Payments tab
                                ├─ Pay card  → Stripe test Checkout (or local simulation)
                                └─ cancelled (staff, or expired Stripe checkout)
```

An order only reaches the kitchen after payment is confirmed (`confirm_payment_and_release` database function).

---

## 2. Done ✅

### Customer (phone)

| Feature | Where | Notes |
| --- | --- | --- |
| Table-specific menu from QR code | `/r/[qr]`, `CustomerMenu.tsx` | Categories, cart, special instructions, max 10 per item / 50 per order |
| Place order (idempotent) | `POST /api/orders` → `place_pending_order` | Prices are set by the database, never trusted from the browser |
| Order access token | `customerOrderAccess.ts` | Only the phone that placed the order can view/pay/review it; token hash stored in `order_access_tokens` |
| Pay cash or card, with optional tip | `CustomerExtras.tsx`, `/api/customer/payment-choice` | Card = Stripe test Checkout, or simulated when `SMARTDINE_DEMO_PAYMENTS=true` (dev only) |
| Live order tracker | `OrderTracker.tsx` | Auto-checks every 60 s + manual refresh; survives page reload |
| Call waiter | `CallWaiter.tsx` | |
| Receipt download | `/api/customer/receipt` | One redesigned printable receipt; available 7 days after payment |
| Feedback after service | `/api/customer/feedback` | Thank-you card after sending |
| Dark mode | `ThemeToggle.tsx`, `dark-theme.css` | Toggle in headers; follows device setting; printing stays light |

### Staff (manager / owner)

| Feature | Where | Notes |
| --- | --- | --- |
| Login (manager and owner roles only) | `/staff/login`, `staffAuth.ts` | Accounts created by an admin in Supabase; no self sign-up |
| Live orders, status moves | `/staff/manager`, `StaffDashboard.tsx` | received → preparing → ready → served; sound alerts |
| Cash approvals | Payments tab, `StaffPayments.tsx` | Shows table, items, notes and total |
| Waiter calls, stock, menu editing | Dashboard tabs | |
| QR codes and table management | QR Codes tab, `ManagerQrCodes.tsx` | Download PNG / print all; add, rename, deactivate, archive tables |
| Refunds & cancellations | `StaffOrderExceptions.tsx` | Full refunds only; paid orders must be refunded before cancelling |
| End-of-day reconciliation | `StaffReconciliation.tsx` | Counted cash and processor totals vs SmartDine records |
| Receipts archive (7 days) | Receipts tab | Expired copies deleted automatically by Supabase Cron |
| Owner analytics and exports | `/staff/owner`, `OwnerAnalytics.tsx` | Date/payment filters, popular dishes, peak periods; per-restaurant time zones |

### Verified

- Full manual run on Table 1 (2026-11-29): order → cash request → manager approval → preparing/ready/served → receipt → feedback, in light and dark mode.
- 22 automated checks of order access tokens against the dev database (scratch harness, not yet in the repo).
- `npx tsc --noEmit` and `npm run build` pass.

### Database migrations (`supabase/migrations/`, run in order in the Supabase SQL Editor)

| File | Purpose | Applied to `smartdine-dev`? |
| --- | --- | --- |
| `202611200001_order_receipts.sql` | Receipts + 7-day cleanup cron | ✅ |
| `202611200002_table_management.sql` | Table archiving | ✅ |
| `202611200003_refunds_reconciliation.sql` | Refunds, cancellations, reconciliation | ✅ |
| `202611290001_order_access_tokens.sql` | Customer order access tokens | ✅ 2026-11-29 |

---

## 3. Left / known issues ⚠️

**Must fix before real customers**
1. **The core database schema is not in the repo.** The app uses `restaurants`, `menu_items`, `menu_categories`, `orders`, `order_items`, `table_sessions`, `restaurant_tables`, `restaurant_staff`, `order_payment_choices`, `waiter_requests`, `order_feedback`, `dish_reviews` and the functions `place_pending_order` and `confirm_payment_and_release`, but none of these are defined in `supabase/migrations/`. They exist only in `smartdine-dev`. Until they are exported, nobody can create a fresh database (production, staging, tests or a new restaurant), the security review cannot cover pricing and payment release, and losing the dev database would lose them.
2. **Stripe has never been run end to end.** Checkout, webhook and refunds are implemented for test mode only. Real card payments are not built.
3. **Not deployed**, with no monitoring or backups.
4. **No automated tests or CI.** `package.json` has no `test` script and there is no `.github/` workflow.

**Important**
5. Restaurant onboarding (new restaurant, menu, staff accounts) is manual in Supabase; branding is not built.
6. Printed QR codes and checkout have only been tested on one device, not on multiple phones.
7. The WhatsApp agent keeps its own restaurant and menu tables (`agent_restaurants`, `agent_menu_items`), so a restaurant would need setting up twice. Decide whether to share tables before building onboarding.
8. After this deploy, customers mid-meal lose access to their order tracker (their saved order has no access token). One-off.

**Housekeeping**
9. ESLint reports 9 errors and 5 warnings (React hooks rules such as `set-state-in-effect`), all predating 2026-11-29.
10. The browser tab title is still the template's "Create Next App" (`src/app/layout.tsx`).
11. `DishReviewForm.tsx` (per-dish ratings) is built but not shown anywhere; the API route exists.
12. README mentions `SmartDine_Project_Tracker.xlsx`, which is not in the repo; tracking now lives in Jira.
13. `npm run build` downloads the Geist font from Google; offline builds fail.

---

## 4. Next steps (in order)

1. **Export the database schema into the repo.** `supabase db dump --schema public` (needs the database password from Supabase → Project Settings → Database), committed as the first migration, then check that a fresh project can be built from the migrations alone.
2. **Run the Stripe test payment and refund** (README → "Stripe test checkout"; needs Stripe test keys and the Stripe CLI).
3. **Test on multiple phones** (README → "Test QR codes on a phone").
4. **Decide shared vs separate restaurant tables with the agent**, then build restaurant onboarding and branding.
5. **Add tests and CI**: Vitest for API routes (order access, payments, refunds), a GitHub Actions workflow running typecheck, lint, tests and build.
6. **Fix the ESLint errors** so CI can fail on lint.
7. **Deploy** (e.g. Vercel) with a separate Supabase project, monitoring and backups; finish the security review.

### Jira (smartdinee.atlassian.net, project SCRUM)

| Ticket | State in Jira | Actual state |
| --- | --- | --- |
| SCRUM-5 QR Code Generator | In Review | Merged (PR #8), can be closed |
| SCRUM-7 Table Management, SCRUM-10 Refunds, SCRUM-11 Receipts, SCRUM-12 Reconciliation | To Do | Merged, can be closed |
| SCRUM-6 Onboarding, SCRUM-8 Branding | To Do | Not started |
| SCRUM-9 Real Card Payments | To Do | Stripe test mode only |
| SCRUM-13 Security, SCRUM-14 Automated Testing, SCRUM-15 Deployment, SCRUM-16 Mobile Testing, SCRUM-17 Monitoring | To Do | See section 3 |

There is no ticket yet for item 1 (schema export).

---

## 5. How to run and check

[Customer menu](http://localhost:3000/) · [Staff dashboard](http://localhost:3000/staff/manager) · [Owner portal](http://localhost:3000/staff/owner) · [Agent chat](http://localhost:3001/)

```powershell
npm ci
npm run dev                 # http://localhost:3000
npx tsc --noEmit            # typecheck
npx eslint src              # lint (see known issues)
npm run build               # production build
```

`.env.local` needs `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and optionally `SMARTDINE_DEMO_PAYMENTS`, `NEXT_PUBLIC_SITE_URL`, the `STRIPE_TEST_*` keys and `SMARTDINE_RESTAURANT_TIME_ZONES` (see README). Never commit it.

**Quick manual test:** open Table 1 (`/r/c970d75e-4aa6-4f6d-b8c5-3f4b2fe646be`), order, choose Pay Cash, approve it in `/staff/manager` → Payments, move it to Served, then download the receipt and leave feedback. Do it once in dark mode too.

---

## 6. Rules for anyone (human or AI agent) changing this code

- Read [`AGENTS.md`](AGENTS.md): this Next.js version differs from older documentation; check `node_modules/next/dist/docs/` before writing code.
- **Never trust prices or totals from the browser.** Order totals come from `place_pending_order`; payments from `order_payment_choices`.
- **Customer routes** must load orders with `findCustomerOrder(request, orderId, qrId)` (order access token + table). **Staff routes** must use `authenticateStaff` and check the restaurant membership.
- An order reaches the kitchen only through `confirm_payment_and_release`. Do not set `received` any other way.
- **Database changes go in a new, numbered file** in `supabase/migrations/`; never edit one that has been applied. Record it in the table above.
- **Use Tailwind palette colour classes** (`bg-white`, `text-gray-600`, `bg-amber-50`, …) rather than hex values or arbitrary colours, so dark mode keeps working. After upgrading Tailwind, run `node scripts/generate-dark-theme.mjs`.
- Work on a feature branch (`feature/<name>/<person>`) and merge through a pull request. Test before committing.

The feature branch adds WhatsApp delivery orders to the existing Orders tab. See [the agent setup instructions](smartdine-agent/STATUS.md#whatsapp-orders-in-the-smartdine-staff-dashboard) for migration 007, restaurant mapping, and notifications.

The storefront presentation uses a common SmartDine palette, responsive menu cards, demo dish descriptions and food photography. Menu prices and availability still come from Supabase.

QR orders support priced extras and free ingredient removals. Apply `202612090001_menu_item_options.sql` to enable the choices; the server uses the menu option prices when creating the order. A selection applies to every portion of the dish on that cart line.

The staff dashboard includes Support cases for linked agent restaurants. Apply [agent SQL 009](smartdine-agent/sql/009_support_cases.sql) after 008. TypeScript and isolated tests passed for tenant access, duplicate requests and case transitions. Supabase activation and live WhatsApp delivery still need verification.
