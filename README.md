# SmartDine

QR-based restaurant ordering with customer checkout, an owner dashboard, and manager operations. Built using Next.js, TypeScript, Tailwind CSS and Supabase.

> **Development note:** Card checkout supports Stripe test mode or local simulation. Use a development Supabase project for either mode.

## Choose a branch

- [feature/standalone-ai-agent](https://github.com/AreebAshraf96/smartdine/tree/feature/standalone-ai-agent) includes the QR website and shared staff dashboard on port 3000, plus the chatbot and WhatsApp webhook on port 3001.
- [main](https://github.com/AreebAshraf96/smartdine/tree/main) runs the QR website and staff dashboard on port 3000. Choose this for a website-only checkout. Linked chat workflows require the agent database setup.

## Project status

**Full status, remaining work and next steps: see [STATUS.md](STATUS.md).**

- QR ordering, cash approval, and kitchen tracking have been tested locally from Table 1 through service.
- Staff can generate table QR codes, manage tables, view seven-day receipt archives, handle cancellations and full refunds, and record end-of-day reconciliation.
- Customers can download a printable receipt from the order tracker. Owners can review and export sales and payment reports.
- Stripe Checkout and refunds are implemented for test mode. A full Stripe test-mode run, restaurant onboarding, and production deployment remain pending.

## Run SmartDine locally

**Requirements:** Git, Node.js and npm. You need access to the private repository and the development Supabase project.

### First-time setup

```powershell
git clone --branch main https://github.com/AreebAshraf96/smartdine.git
cd smartdine
npm ci
```

Create `.env.local` in the project root and get the actual development values privately from your teammate:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_DEV_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY=YOUR_DEV_SECRET_KEY
SMARTDINE_DEMO_PAYMENTS=true
# Optional: address printed table QR codes point to (origin only)
NEXT_PUBLIC_SITE_URL=http://192.168.x.x:3000
```

These are the exact names read by `src/lib/supabase.ts`, `src/lib/supabaseAdmin.ts`, the payment route and the QR generator.

- `NEXT_PUBLIC_SUPABASE_URL` is the project URL only. Do not add `/rest/v1/`.
- The publishable key starts with `sb_publishable_` (a legacy anon key also works). The secret key starts with `sb_secret_` and must stay server-side.
- `SMARTDINE_DEMO_PAYMENTS=true` enables simulated card payments. It is for local testing only and is ignored in production builds.
- `NEXT_PUBLIC_SITE_URL` is optional. See [Generate table QR codes](#generate-table-qr-codes).

Keep `.env.local` private and never commit it. Restart `npm run dev` after editing it.

```powershell
npm run dev
```

Open **http://localhost:3000**. Stop with **Ctrl+C**. If Next.js switches to port 3001, stop the other local instance before using the links below.

### Existing clone: get teammates' latest code

```powershell
git status
git fetch origin
git switch main
git pull --ff-only origin main
npm ci
npm run dev
```

If `git status` shows local changes, commit or stash them safely *before* switching branches. Local code pulls **do not** import Supabase tables, functions or migrations; the connected database must be configured separately.

## Important local links

| Page | URL | Access |
| --- | --- | --- |
| Customer menu | http://localhost:3000 | Public browse page |
| Table 1 QR menu | http://localhost:3000/r/c970d75e-4aa6-4f6d-b8c5-3f4b2fe646be | Customer |
| Table 2 QR menu | http://localhost:3000/r/48429211-2c11-4795-b100-382a9da44e3f | Customer |
| Table 3 QR menu | http://localhost:3000/r/2d0b77da-150f-47d6-9ece-b555282264bd | Customer |
| Table 4 QR menu | http://localhost:3000/r/7cde9e36-5937-47d6-9ece-b555282264bd | Customer |
| Table 5 QR menu | http://localhost:3000/r/7f892a98-5c1c-438c-b070-52fd6f390fe4 | Customer |
| Staff login | http://localhost:3000/staff/login | Owner / Manager |
| Manager operations | http://localhost:3000/staff/manager | Manager / Owner permissions via app |
| Owner analytics | http://localhost:3000/staff/owner | Owner only |
| Browser chat agent | http://localhost:3001/ | Local demo ordering, menu, tracking and support |
| Agent demo manager | http://localhost:3001/manager | Agent demo order review |

The five QR UUIDs are **demo data**. They work only if the corresponding `restaurant_tables` rows exist in your Supabase development database. You can open these URLs directly to test QR ordering; physical QR codes are not needed for local testing.

## Run the AI branch

This checkout runs the website on port 3000. For the optional chat links below, start the [agent app](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/README.md) from a separate checkout on port 3001 and configure its restaurant link to the same Supabase project.

### Where the workflows open

| Where | What it does | Limits |
| --- | --- | --- |
| [Chat demo](http://localhost:3001/) | Choose dishes, quantities, extras and removals, review the cart, select a payment option and confirm. Free-text ordering is also available. | Browser orders are simulations. Menu PDF is planned. |
| [Table QR menu](http://localhost:3000/r/c970d75e-4aa6-4f6d-b8c5-3f4b2fe646be) | Presents the menu for the scanned table and starts dine-in checkout. | Requires a valid table QR. The chat's Dine in option directs guests to this table flow. |
| [Staff dashboard](http://localhost:3000/staff/manager) → **Orders** | Handles QR kitchen orders and chat fulfillment. The chat order history includes active and completed orders. | Chat orders need a configured restaurant link to appear here. |
| [Staff dashboard](http://localhost:3000/staff/manager) → **Payments** | Approves cash requests and verifies or rejects submitted chat bank transfers. | Staff verify the transfer with their bank. The browser receipt button simulates a submission. |
| [Staff dashboard](http://localhost:3000/staff/manager) → **Waiter Calls**, **Stock**, **Manage Menu**, **QR Codes** | Manages table requests, QR menu availability, menu items and printed table codes. | The agent menu uses its own restaurant catalogue. Changes to the QR catalogue do not automatically copy there. |
| [Staff dashboard](http://localhost:3000/staff/manager) → **Support cases** and **Refunds & cancellations** | Finds cases and orders by reference, resolves handoffs and records refunds. | Chat refunds are simulated for browser orders or recorded after staff return live funds. |
| [Staff dashboard](http://localhost:3000/staff/manager) → **Receipts** and **Reconciliation** | Downloads recent receipt records and reconciles recorded cash/card amounts. | Receipts expire after seven days. Transfers use manual bank verification. |
| [Owner analytics](http://localhost:3000/staff/owner) | Shows sales, payment totals, dishes, trends and CSV exports. | Browser and card test transactions are under **Test orders**. The report totals are in PKR. |
| [Agent demo manager](http://localhost:3001/manager) | Reviews simulated agent orders in the standalone app. | Use the main staff dashboard for WhatsApp orders. |
| WhatsApp webhook at `/api/webhooks/whatsapp` on the agent host | Receives text, option selections and payment screenshots when connected to Meta. | Needs a public HTTPS deployment and Meta credentials. Live WhatsApp testing is pending. |

## Payment and order reliability

After SQL 017, run [018 reliable chat turns](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/018_reliable_chat_turns.sql), [019 alerts and cancellations](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/019_chat_alerts_and_cancellations.sql), and [QR extras and receipt details](supabase/migrations/202612110001_extra_prices_and_receipts.sql). Restart the two apps after these updates. The [agent setup](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/README.md#reliability-setup) covers Gemini pacing and WhatsApp retries.

Open [the manager dashboard](http://localhost:3000/staff/manager) and choose **Manage Menu** to edit extra prices on each QR dish or under **Chat menu extras** for linked chat dishes. **Payments** shows the address, dishes, quantities, customizations and delivery fees. **Refunds & cancellations** accepts a chat order number and offers cancellation for unpaid cash or outstanding transfers before dispatch. Verify or reject a submitted screenshot first.

### Local regression checks

Install the root dependencies and run `npm install --prefix checks` followed by `npm test --prefix checks` from the project root. The receipt check uses an isolated PostgreSQL database. The menu permission check uses a mock staff session and database. They need no live orders, Supabase keys or WhatsApp account.

## Menu customisation

Apply [the QR menu options SQL](supabase/migrations/202612090001_menu_item_options.sql) to enable **Customise** on eligible menu items. The cart includes priced extras and free removals, and the kitchen sees the selected options. One selection applies to every portion on that cart line.

## Support cases

Open [Staff dashboard](http://localhost:3000/staff/manager), sign in as a manager or owner, then choose **Support cases**. Customers can ask for help in the [agent chat](http://localhost:3001/). Complaints, refund requests and human handoffs get a case number. Staff can view the conversation, claim a case and send an outcome. Resolving a case resumes automated chat. Staff handle any actual refund separately.

Use the same Supabase project for both apps. Apply [the agent support-case SQL](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/009_support_cases.sql) after [the restaurant link](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/STATUS.md#whatsapp-orders-in-the-smartdine-staff-dashboard) and other agent migrations are in place. The agent attempts to alert the configured manager on WhatsApp. To send customer outcomes from the staff dashboard, configure the root app with the same WhatsApp sending settings as the agent. A failed alert does not remove the case from the queue.

## Quick test

1. Open **Table 1**. Add an available dish and continue to payment.
2. With local simulation enabled, choose **Pay by Card (Test)** and optionally add a tip. Confirm that the order reaches the restaurant queue without a real charge.
3. Repeat with **Pay Cash**. The order must remain outside the cooking queue until a **manager or owner** approves the cash request.
4. Sign in at `/staff/login`. **Manager** can handle orders, cash approvals, waiter calls, stock and menu editing; **owner** can do all that plus view analytics.
5. Mark an order **Preparing → Ready → Served**, then check customer tracking and feedback.
6. In `/staff/owner`, check date and payment-method filters, cash/card transaction counts, totals, popular dishes and peak periods.

## Generate table QR codes

1. Sign in at `/staff/login` as a manager or owner and open `/staff/manager`.
2. Open the **QR Codes** tab.
3. Click **Download PNG** on a table for a single printable image, or **Print all** to print every active table. Choose "Save as PDF" in the print dialog to get a PDF.

Inactive tables are shown but left out of **Print all**.

Codes point to `NEXT_PUBLIC_SITE_URL`, or to the address the dashboard is open on if that is unset. A `localhost` address only works on your computer, and the page warns you when that's the case.

### Test QR codes on a phone

1. Run `ipconfig` and copy your Wi-Fi **IPv4 Address** (e.g. `192.168.0.136`).
2. In `.env.local` set `NEXT_PUBLIC_SITE_URL=http://192.168.0.136:3000`.
3. Start the server so other devices on the network can reach it:

   ```powershell
   npm run dev -- -H 0.0.0.0
   ```

   If Windows Firewall asks, allow Node.js on **private** networks only.
4. Download a table's code and scan it with a phone on the same Wi-Fi. The menu should open for that table.

Your network address can change. If phones stop connecting, run `ipconfig` again and update `.env.local`.

## Stripe test checkout

Use a development Supabase project because paid test orders enter the kitchen queue and financial reports. Add these server-only values to `.env.local`:

```dotenv
STRIPE_TEST_SECRET_KEY=YOUR_STRIPE_TEST_SECRET_KEY
STRIPE_TEST_WEBHOOK_SECRET=YOUR_STRIPE_WEBHOOK_SIGNING_SECRET
STRIPE_TEST_RETURN_ORIGIN=http://localhost:3000
SMARTDINE_DEMO_PAYMENTS=false
```

For a local run, sign in to the Stripe CLI and run `stripe listen --events checkout.session.completed,checkout.session.expired --forward-to localhost:3000/api/webhooks/stripe`. Use the listener's webhook signing secret above. For staging, configure a test-mode webhook endpoint for both events and set the return origin to the staging HTTPS origin. The customer browser must open the table menu on that same origin so it can restore the order after the redirect.

Restart the app, scan a development table code, choose **Pay by Card (Test)**, and complete Checkout with a Stripe test card. Check that the order stays pending until the signed webhook arrives, then appears in the kitchen queue. In the Stripe dashboard, the Checkout Session's SmartDine payment and order IDs are available in its metadata. An expired test checkout requires a new order.

## Reporting time zones

Set the optional server-side `SMARTDINE_RESTAURANT_TIME_ZONES` environment variable to a JSON object mapping restaurant IDs to IANA time zones, for example `{"restaurant-uuid":"Australia/Sydney"}`. Restaurants without an entry continue to use `Asia/Karachi`. Restart the app after changing the setting.

## Order receipts

Apply [the receipts migration](supabase/migrations/202611200001_order_receipts.sql) to the SmartDine Supabase database after the existing order and payment schema is installed. The migration enables Supabase Cron, captures paid receipts from the previous seven days, and schedules cleanup every minute.

Owners and managers can open **Receipts** directly in their respective staff dashboards for their restaurants. A receipt expires 168 hours after payment confirmation, and the scheduled job deletes expired copies even when the app is offline. Orders and payment records still support operations and reporting.

On the agent branch, apply [the chat sales and receipts update](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/012_chat_sales_and_receipts.sql) after the shared staff restaurant link and the receipts archive are in place. Paid WhatsApp orders appear in live analytics and receipts. Browser chat orders, simulated card payments, and Stripe test payments appear under **Test orders**. Bank transfers have their own column in the daily payment register and CSV. The PKR analytics dashboard includes linked PKR chat sales.

Apply [the staff chat payment verification update](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/013_staff_chat_payment_verification.sql) to review WhatsApp and simulated browser bank transfers under **Staff → Payments**. WhatsApp notifications from this tab use the sending credentials configured in the main SmartDine app.

In **Refunds & cancellations**, enter a chat order number such as `#5` or search by a full order ID. Recent chat and QR orders appear together. Apply [the chat refunds update](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/016_staff_chat_refunds.sql) to simulate a full refund for browser demo orders or record a full WhatsApp refund after returning the funds through the original payment method.

Apply [the staff dashboard activity update](https://github.com/AreebAshraf96/smartdine/blob/feature/standalone-ai-agent/smartdine-agent/sql/015_staff_dashboard_unread.sql) after the receipts and agent tables are installed. Dashboard badges count new activity from that point forward. Opening a tab clears its badge for that account in the current browser.

## Staff operations

Apply the [table management](supabase/migrations/202611200002_table_management.sql) and [refunds and reconciliation](supabase/migrations/202611200003_refunds_reconciliation.sql) migrations after the receipts migration. Run the three migration files in numeric order in the Supabase SQL Editor. Skip any migration already applied successfully. These changes use the existing SmartDine schema.

- In **QR Codes**, staff can add and rename tables, deactivate or reactivate them, or remove them from the active staff list. Removed tables stay inactive in the database so order history keeps its table reference.
- In **Refunds & cancellations**, staff can find an order by its full ID. A paid order needs a full refund before cancellation. For cash, return the money before recording the refund. Stripe refunds apply to test-mode payments made after the migration. Pending or partial Stripe refunds must be reviewed in Stripe. Cancellation preserves the original items and does not replenish stock automatically.
- The customer order tracker offers a printable HTML receipt download for seven days after payment. Customers can save these as PDF from the browser print dialog.
- Under **Reconciliation**, enter the day's counted cash and the card processor's net transaction amount in PKR before fees. The saved close records expected amounts, variances, and the staff member. Test card activity is displayed separately. Use the processor's report for the same business date and currency.

## Checks and collaboration

```powershell
npx tsc --noEmit
npm run build
```

Repository: https://github.com/AreebAshraf96/smartdine

Development tracker: **SmartDine_Project_Tracker.xlsx** (keep it alongside this README in the repository root).

**Production readiness:** A successful local test is not approval to process live payments. Complete gateway integration, webhooks, reconciliation, security reviews, deployment and a restaurant pilot before real-world use.
