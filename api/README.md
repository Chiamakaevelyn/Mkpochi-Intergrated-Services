# GuardVault API

The active server is now GuardVault. See [GUARDVAULT.md](./GUARDVAULT.md) for current setup, security, and endpoint documentation. The BeautyOs/Salon API documentation below is retained as legacy project history and does not describe the active server.

Backend for BeautyOs (inventory, sales, suppliers, analytics, staff, permissions, email reports, offline sync).
Node 20+, Express 5, Sequelize (Postgres), Socket.io.

## Run it
```bash
npm install
cp .env.example .env     # set JWT_SECRET and JWT_REFRESH_SECRET to two different long random strings
npm run dev              # http://localhost:3000
```
Then open the web app. The **first-time setup screen** creates the admin account there, so no terminal command is needed.
(Optional, same result from the terminal: `npm run create-admin -- --email you@example.com --name "Your Name"`.)
Optional demo data: `npm run seed -- --history`.

**Production:** set `NODE_ENV=production`, `DATABASE_URL`, `DB_SSL=true`, `FRONTEND_ORIGIN=https://your-site.netlify.app`, and **set `SETUP_KEY`** (see below).

## First-time setup (admin sign-up)
- `GET /api/auth/setup-status` → `{ needsSetup, needsKey }`
- `POST /api/auth/setup` `{ name, email, phone?, password, setupKey? }` creates the admin and signs them in.
- It works **only once**, while no account exists. A unique database row makes sure two people can never both finish setup. After that the endpoint answers `403 SETUP_DONE` and only the admin can add accounts.
- Whoever opens the app first could create the admin. On a public server set `SETUP_KEY` in `.env`; the setup screen then asks for it. (The server prints a warning at startup if no admin exists and no key is set.)

## Roles and permissions
Two roles:
- **admin**: everything. Creates accounts, decides staff permissions, sends email reports, reads the activity log, receives purchases and adjusts stock. Admins always have every permission below.
- **staff**: can always record sales, see products (without cost prices) and see **their own** sales. Anything more is a permission the admin grants.

| Permission | Lets a staff member |
|---|---|
| `inventory.create` | Add products (comes with `costs.view`) |
| `inventory.edit` | Edit name, price, quantity, supplier (comes with `costs.view`) |
| `inventory.delete` | Delete products |
| `sales.edit` | Change a sale's quantity or payment method; stock is corrected (comes with `sales.viewAll`) |
| `sales.delete` | Delete a sale; stock is put back (comes with `sales.viewAll`) |
| `sales.viewAll` | See everyone's sales |
| `suppliers.manage` | View, add, edit and delete suppliers |
| `costs.view` | See cost prices, profit and supplier names |
| `analytics.view` | Use the dashboard analytics and download the spreadsheets and the low-stock PDF (for their own branch) |
| `customers.manage` | Edit and delete customers (anyone can add a customer while selling) |
| `transactions.view` | See the money timeline for their own branch |

- The admin sets them with `PUT /api/users/:id/permissions` `{ "permissions": ["inventory.edit"], "hours": 8 }`. `hours` is how long the **new** grants last (omit or `null` = until removed; existing grants keep their expiry unless `"renew": true`). Send `[]` to take everything away.
- They take effect immediately on the server (checked on every request), expire by themselves, and every change is in the activity log and the email report.
- Always admin-only: accounts, permissions, email, activity log, purchases, supplier payments, stock adjustments, categories.

## Login security
- **No public sign-up** apart from the one-time admin setup. The admin creates staff accounts.
- **Temporary passwords:** accounts created by the admin and admin resets get a random password, shown once. Until it is changed, every route except change-password returns `403 PASSWORD_CHANGE_REQUIRED`.
- **Password rules:** 10+ characters with upper-case, lower-case and a number, and it can't contain the email name.
- **Lockout:** 5 wrong attempts locks the account for 15 minutes (`LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`). The admin can unlock with `PATCH /users/:id {"unlock":true}`.
- **Two-factor (authenticator app):** `POST /auth/2fa/setup`, then `POST /auth/2fa/enable {code}`. After that login needs `otp` (`401 OTP_REQUIRED` without it).
- **Admin IP allow-list (optional):** `ADMIN_ALLOWED_IPS=1.2.3.4`.
- **Sessions:** 15-minute access token plus 7-day refresh token in httpOnly cookies. Changing or resetting a password, deactivating a user or `POST /auth/logout-all` signs out every device.
- **Safeguards:** CSRF token on every write, rate limits, one "wrong email or password" message, the last active admin can't be removed, responses are never cached, and every login, failure, lockout and change is in the audit log.

## Branches
- Every product, sale, purchase, customer and refused payment belongs to a **branch**. Each branch keeps its **own stock and prices**.
- **Staff belong to one branch** and only ever see and sell that branch's products, customers and sales. Another branch's records look like they do not exist (404).
- **The admin sees every branch**, or one at a time (`?branchId=` on products, sales, customers, analytics, timeline and exports).
- The admin adds branches in the app (`POST /branches`), assigns staff to them (`PATCH /users/:id {"branchId"}`) and gives each product to a branch (`branchId` when creating it).
- `GET /branches/summary?range=` gives one line per branch: revenue, profit, margin, orders, stock value, low and out-of-stock counts, customers, staff, top products.
- **Upgrading an older database is automatic.** On startup the API adds the new columns, creates a "Main branch" and moves all existing products, sales and staff into it. Nothing is lost.

## Customers and the money timeline
- `POST /customers` (anyone), `PATCH/DELETE /customers/:id` (`customers.manage`). A sale can carry a `customerId`; the customer's name is kept on the sale even if the customer is deleted later.
- `GET /transactions` (admin, or staff with `transactions.view` for their branch) lists **everything that moved money**, newest first: sales (with payment method), refunds (cancelled sales), sale edits, stock purchases, supplier payments and **refused payments**. Filters: `from`, `to`, `type`, `method`, `status`, `customerId`, `branchId`, `q`. It also returns totals: money in, money out, net, refunds, refused count and amount, and totals per payment method.
- `POST /transactions/declined` records a payment that was refused (card declined, transfer never arrived). It does not touch stock or revenue.

## Reports and downloads
| Download | Who | What is inside |
|---|---|---|
| `GET /exports/sales.xlsx?metric=revenue\|profit\|orders\|units\|aov&range&branchId&category&staffId&payment` | `analytics.view` | Summary with previous period, the metric by day, breakdowns by product, category, staff, payment method and branch, every sale, inventory (profit per unit, margin, stock value, turnover), suppliers, low stock |
| `GET /exports/low-stock.pdf?range&branchId&targetDays` | `analytics.view` | Each low or out-of-stock item with **profit per unit, margin, business margin, stock turnover, days left, how much to buy, what it costs, what it could earn** and a plain verdict (worth restocking, restock a little, slow seller, low margin, do not restock). `low-stock.json` returns the same data |
| `GET /exports/transactions.xlsx` (same filters as the timeline) | `transactions.view` | Summary, full timeline, refused payments, refunds |
| `GET /exports/branches.xlsx?range&branchId` | admin | One summary line per branch with a total row, every sale of every branch, a sheet per branch, all inventory, all customers |

Turnover is how many times the average stock would sell through in a year at the recent pace (units sold per year divided by average units on hand). Staff can only download their own branch, and only with the permission.

## Calling the API
1. `GET /api/auth/csrf` returns `{ csrfToken }` and sets a cookie.
2. Send that token as `X-CSRF-Token` on every POST, PATCH, PUT and DELETE.
3. Use `credentials: 'include'` so the auth cookies travel.

## Endpoints (all under `/api`)
| Area | Endpoints |
|---|---|
| Auth | `GET /auth/csrf` · `GET /auth/setup-status` · `POST /auth/setup` · `POST /auth/login` · `/auth/refresh` · `/auth/logout` · `/auth/logout-all` · `/auth/change-password` · `GET /auth/me` · `POST /auth/2fa/setup` · `/auth/2fa/enable` · `/auth/2fa/disable` |
| Users | `GET /users/staff` · `PATCH /users/me` · admin: `GET/POST /users`, `PATCH/DELETE /users/:id`, `PUT /users/:id/permissions` |
| Products | `GET /products?q&category&status=ok\|low\|out&sort&page&limit` · `GET /products/:id` · `POST` (inventory.create) · `PATCH/DELETE /:id` (inventory.edit / inventory.delete) · admin: `POST /:id/adjust` |
| Sales | `GET /sales` (own, or all with sales.viewAll) · `POST /sales` · `GET /sales/:id` · `PATCH /sales/:id` (sales.edit) · `DELETE /sales/:id` (sales.delete) |
| Suppliers | all need `suppliers.manage`: `GET/POST /suppliers`, `PATCH/DELETE /:id` · admin: `POST /:id/payments` |
| Categories | `GET /categories` · admin: `POST`, `PATCH/DELETE /:id` |
| Purchases | admin: `GET/POST /purchases` |
| Analytics | `GET /analytics/summary?range=7D\|30D\|90D\|6M&category&staffId&payment` (analytics.view) |
| Branches | `GET /branches` · admin: `POST`, `PATCH /:id`, `GET /summary` |
| Customers | `GET/POST /customers` · `PATCH/DELETE /:id` (customers.manage) |
| Money timeline | `GET /transactions` (transactions.view) · `POST /transactions/declined` |
| Downloads | `GET /exports/sales.xlsx` · `/exports/low-stock.pdf` · `/exports/low-stock.json` · `/exports/transactions.xlsx` · `/exports/branches.xlsx` |
| Sync | `GET /sync/changes?since=<ISO time>`: what changed and what was deleted since then (products, sales, customers, suppliers), scoped to the caller's permissions and branch, plus branches and the caller's fresh `me` |
| Other | admin: `GET /stock-movements`, `GET /activity`, `GET /email/status`, `POST /email/report` |

Product JSON: `{ id, name, category, qty, min, price, status, … }` plus `cost`, `supplierId`, `supplier` only for callers with `costs.view`. Users come back with `permissions` (effective list) and `grants` (permission → expiry).

## Offline-safe creates
`POST /sales`, `/products` and `/suppliers` accept an optional client-made `id` (UUID). Sending the same id twice never creates a second record (the second call returns the first with `200` and `duplicate: true`), so the app can safely re-send changes it made while offline.

## Email system
**Set it up in the app:** an admin opens **Settings, Email reports, Set up email** and enters the address to send reports to, the Gmail address that sends them and its App Password (the form explains how to get one). The login is checked before anything is saved, a test email is sent, and nothing needs a restart or a `.env` edit.
- The App Password is stored **encrypted** in the database (AES-256-GCM, key derived from `JWT_SECRET`) and is never sent back to the browser. Changing `JWT_SECRET` means re-entering it.
- Only an admin can view or change email settings, and changing them needs the admin's sign-in password. When the report address is changed, the **old address is emailed a warning**, so a stolen session cannot quietly redirect your data.
- Endpoints (admin only): `GET /email/status`, `GET/PUT/DELETE /email/settings`, `POST /email/test`, `POST /email/report`.

**Or from `.env`** (fallback, used only when nothing is saved in the app): `EMAIL_TO`, `SMTP_USER`, `SMTP_PASS` and friends. For Gmail the password must be an App Password.

Once on, the API will:
- email every transaction (sales, edits, deletions, purchases, supplier payments, product, stock, supplier, account and permission changes), batched into one email every `EMAIL_BATCH_SECONDS`;
- email a **full report with every record attached as CSV** once a day at the chosen hour (default 20:00 `EMAIL_TZ`), and on demand.

CSV cells are protected against spreadsheet formula injection. If email is not set up, it is simply off and everything else works.

## Live alerts (Socket.io)
Connect with the same cookies. Admins receive `sale:new`, `stock:low` and `stock:out`, each with a ready-to-send `message`. For WhatsApp or SMS later, add a function to `channels` in `src/services/notifications.js`.

## Tests
`npm test` runs 36 end-to-end checks (first-time setup, login, 2FA, lockout, roles, permissions with expiry, sales, sale editing, stock, purchases, analytics, sync, in-app email setup, branches, customers, the money timeline and every download) against Postgres.
Run tests with `TEST_DATABASE_URL=postgres://user:pass@host/db npm test` (this **drops and recreates all tables** in that database, so use an empty test database).

## Deploy
- **Docker:** `docker build -t salon-api .` then run with your env vars. Health checks use `GET /health/ready`.
- **Any Node host** (Render, Railway, Fly, a VPS): build `npm install`, start `npm start`. Set `DB_SYNC=true` on the first run.
- Use HTTPS. Cookies are `Secure` and `SameSite=None` in production.

## Do not run `npm audit fix --force`
It "fixes" the Sequelize warning by downgrading Sequelize to version 3, which this code cannot run on. The 2 moderate `uuid` warnings that remain are not exploitable here. If you already ran it: delete `node_modules` and `package-lock.json`, then `npm install`.

## Before going live
- With `DB_SYNC=true` the API creates missing tables and adds missing columns by itself on every start, so upgrading just means replacing the code and running `npm install`. Rename any old `owner` or `manager` role to `admin` or `staff`. Use proper migrations once the structure settles.
- The analytics endpoint reads the last year of sales into memory, fine for a few thousand sales a month.
- Change any database password that was ever committed to git.
