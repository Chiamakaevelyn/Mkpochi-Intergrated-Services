# Mkpochi Resources API

This service backs the Mkpochi Resources document workspace. It provides the API consumed by `web`, including company hierarchy management, administrator-provisioned employees, email verification, isolated encrypted file storage, access-controlled sharing, folders, categories, uploads/downloads, sessions, and password recovery.

## Run locally

From `api`:

```text
npm install
```

Copy `.env.example` to `.env`. For production, set:

- `GUARDVAULT_RECOVERY_KEY`: a private recovery key, 32–1024 characters. Keep a backup in a secrets manager; anyone with this key can reset any account password or the legacy vault password.
- `GUARDVAULT_ENCRYPTION_KEY`: required in production; use a base64-encoded 32-byte key, generate it with `node -p "require('node:crypto').randomBytes(32).toString('base64')"`, and keep a secure backup. Local development generates a persistent key in the data directory (default `api/data/guardvault`) automatically; do not delete it while keeping that local data.
- `GUARDVAULT_ADMIN_EMAIL`: required before the first production account is created; only this address can create the initial administrator account.
- `GUARDVAULT_APP_URL`: the public web-app origin used by the API to build email verification links (HTTPS in production).
- `GUARDVAULT_SMTP_HOST`, `GUARDVAULT_SMTP_PORT`, `GUARDVAULT_SMTP_SECURE`, `GUARDVAULT_SMTP_USER`, `GUARDVAULT_SMTP_PASS`, and optionally `GUARDVAULT_EMAIL_FROM`: SMTP configuration owned by the API server. Set these in the API host's environment/secrets (or `api/.env` locally), never in the web app. `GUARDVAULT_EMAIL_FROM` defaults to the SMTP username. Use port 465 with `SECURE=true`, or port 587 with `SECURE=false`; Gmail requires the full account address and an App Password.
- `GUARDVAULT_PASSWORD` is optional and only enables password-only access to the original shared vault before the first company administrator is created. It is disabled after setup to prevent bypassing company boundaries.

Start the API with `npm start` (loopback address `127.0.0.1:4000`). Run the frontend separately with `npm run dev` from `web`; Vite proxies `/api` requests to the API on port 4000 and does not load API secrets or contain the server implementation.

The first account is the main-company administrator. It can be created before SMTP setup; an API administrator must configure email delivery in the API environment and restart the API. After that initial account exists, public sign-up is disabled: only a verified administrator can create employee accounts, assign them to a company, and issue an initial password. When email delivery is configured, Mkpochi Resources sends each employee a verification link that expires after 24 hours; tokens are stored only as hashes. Without SMTP, employees can still sign in, and an administrator can resend the verification link after the API email setup is complete. User administration and document-email sending remain restricted until verification. Password resets use the server recovery key and are not emailed.

In development, the first account becomes the administrator. In production, set `GUARDVAULT_ADMIN_EMAIL`; only that address can complete the first signup, and administrator controls become available after its email is verified. The administrator creates all subsequent employee accounts from **Users**, chooses a company, and can let the app generate a one-time initial password. Existing accounts and private vaults are migrated intact into the main company; accounts without previous verification data are treated as unverified.

The administrator creates a main company and any number of nested subsidiaries in **Company**, then assigns each employee to exactly one primary company in **Users**. New accounts start with no folders or sample documents. The platform administrator can view company folders and documents across employee vaults; a company administrator can view all documents in companies assigned to them. In the folder dialog, platform and company administrators can assign a top-level folder to an authorized company; documents uploaded into that folder inherit its company assignment. Employees and managers in that company can see company-admin-created folders, but document contents still require the appropriate view permission; files remain isolated from other companies.

## Installable PWA and offline use

Build and serve the frontend from the same HTTPS origin as the API (localhost is allowed for development), proxying `/api` to the API service. Open the app online once so its service worker can install and cache the app shell; use **Install app** when the browser offers it, or use the browser's install action. Afterward the installed app can launch offline and show a clear reconnect message. A workspace already open when connectivity drops can still display the data held in that session, but signing in, loading or downloading documents, emailing, and making changes require the API connection. Private API responses and document contents are deliberately not cached on the device, so a fresh offline launch cannot restore an account session or its documents. The Vite development server does not enable service-worker offline behavior; verify using a production build served over HTTPS or localhost.

**Users → Permissions** lets an administrator or company manager grant employees view, download, and per-document delete access in the employee's company. Folder grants apply to viewing and downloading descendants, while direct blocks can exclude an individual resource. Managers can administer employee permissions only within companies they manage; their own document view/download still requires explicit grants. Employees can upload into folders in their assigned company, including companies they have been assigned to manage. Verified company managers and administrators can delete folders in their own vault and documents they can access within their managed companies; employees cannot delete folders and can delete a document only when an administrator or manager grants its document-level **Delete** permission. The platform administrator can assign verified employees as managers or company administrators for specific companies; company administrators can appoint managers in their own companies but cannot promote or demote company administrators. Employees see company-admin-created folders in their company; documents and other resources require the applicable grants, and cross-company access requires an authorized company role and its applicable permissions. The API checks company ownership and the complete folder path for state responses, grants, downloads, deletion, and email attachments. All signed-in users can create, edit, and delete custom categories in their own vault. Account records, company hierarchy, grants, vault data, and uploads are encrypted when the encryption key is configured. Do not lose or rotate the encryption key without first migrating the stored data.

Verified administrators and company managers can set, change, or remove an 8–1024 character password on folders they administer. A folder password protects the folder and descendants from browsing; employees enter it to see its contents, while their existing document view/download grants still apply. Administrators can also manage file passwords; an assigned, verified company manager can set file passwords on documents shared with them for viewing. Passwords use salted scrypt hashes and are never included in state responses. Locked folders block API downloads and email attachments until unlocked in the current session; protected files still require their file password for downloads and attachments. A downloaded or emailed copy itself is not password-encrypted, so share it accordingly.

The original password-only vault remains separate at `data/guardvault`. Its password login is available only until the first administrator account is created; afterward the legacy vault is not exposed to company employees. Legacy documents are not automatically imported into the new administrator's company vault, so back up or migrate any legacy documents before setting up the first administrator. Set `GUARDVAULT_DEV_BYPASS=true` only when intentionally running a local demo without account sign-in; it is disabled in production and after an account exists.

## Email setup and document delivery

The API reads SMTP host, port/security, login, password, sender address, and public app URL from its own environment. For local setup, put them in `api/.env`; for production, use the API host's secret/environment configuration, then restart the API. In the app, **Settings → Email delivery and verification** shows the server configuration status and can ask the API to verify its SMTP connection or send a test message; no SMTP credentials are entered in or sent from the browser. Gmail requires the full Gmail address and an App Password created after enabling 2-Step Verification. Set the encryption and recovery keys plus `GUARDVAULT_ADMIN_EMAIL` before first production signup.

Signed-in users get an **Email** workspace section. Only verified users can send; each address in a bulk list receives a separate message. A message can attach up to 10 documents and 20 MB total, with at most 25 recipients. The API rechecks document access when sending: users can email their own files, while shared documents require the administrator to grant both view and download access. Protected documents require their file password before attachment; emailed attachments are not encrypted with that password. `GET /api/email/status` reports whether sending is configured; `GET /api/admin/email/settings` returns safe status only, `POST /api/admin/email/verify` checks the API's configured SMTP connection, and `POST /api/admin/email/test` sends a test email.

## Authentication and password recovery

- `GET /api/auth/session` reports session state and whether recovery is configured.
- `POST /api/auth/signup` with `{ "name": "...", "email": "...", "password": "..." }` creates only the initial administrator; public signup is disabled once an administrator exists.
- `POST /api/auth/verify-email` with `{ "token": "..." }` verifies an email; `POST /api/auth/resend-verification` resends a link for the signed-in user.
- `POST /api/auth/login` with `{ "email": "...", "password": "..." }` signs in to an account; `{ "password": "..." }` signs into the legacy vault only before the first administrator account exists.
- `POST /api/auth/logout` ends the current session.
- `POST /api/auth/change-password` requires an active session and `{ "currentPassword": "...", "newPassword": "..." }`.
- `POST /api/auth/reset-password` accepts `{ "email": "...", "recoveryKey": "...", "newPassword": "..." }` to reset an account; omit `email` to reset the legacy vault only before company setup. The account reset flow is available from **Forgot password?** on the login screen.

Passwords must be 14–1024 characters. Resetting an account password invalidates that account's sessions; changing it preserves the current session and invalidates that account's other sessions. Login, signup, and reset attempts are rate limited. The shared recovery key is not emailed and must be kept separate from account passwords and the encryption key.

The session is an `HttpOnly`, `SameSite=Strict` cookie, expires after eight hours, and is held in process memory. Run one API instance unless you add shared session and rate-limit storage. Production requires the recovery and encryption keys (not the optional legacy password), HTTPS behind a trusted reverse proxy, and persistent storage for `/app/data` (Docker) or `api/data/guardvault` (local).

## API features

- `GET /api/state`: folders, files, and categories.
- `POST /api/folders` and `PATCH|DELETE /api/folders/:id`: folder management; signed-in employees can create folders in their assigned or managed company, and verified company managers/administrators can delete folders in their own vault. Platform and company administrators may assign a top-level folder to an authorized company with `companyId`, and subfolders inherit their parent's company. Employees in that company can see the company folder.
- `PUT /api/admin/folders/:id/password?owner=<folder-owner-id>` with `{ "password": "..." }` sets or changes a folder password; use an empty password to remove protection. `POST /api/folders/:id/unlock?owner=<folder-owner-id>` with `{ "password": "..." }` unlocks a folder and its subtree for the current session.
- `POST /api/categories` and `PATCH|DELETE /api/categories/:id`: manage categories in the signed-in user's own vault.
- `POST /api/upload?name=...&type=...&folder=...`: upload a file into a folder in the caller's assigned or managed company (20 MB maximum).
- `GET|PATCH|DELETE /api/files/:id`: download unprotected files, move/position, or delete a document; deletion is limited to verified managers/administrators or employees granted document-level delete permission. `POST /api/files/:id` with `{ "password": "..." }` downloads protected files.
- `PUT /api/admin/files/:id/password` with `{ "password": "..." }` sets or changes a file password; use an empty password to remove protection. Administrators manage their own vault; an assigned company manager must include `?owner=<company-admin-id>` and have view access to that document.
- `POST /api/auto-sort`: automatically file documents by inferred category.
- Verified platform admin: `POST /api/admin/companies`, `PATCH|DELETE /api/admin/companies/:id` manage the company hierarchy; `GET /api/admin/companies` lists companies the caller administers. `GET|POST /api/admin/users` list and provision employees; `PUT /api/admin/users/:id/company` reassigns an employee and their document metadata.
- Verified platform admin: `PUT /api/admin/users/:id/company-role` with `{ "companyId": "...", "role": "staff|manager|admin" }` assigns a verified employee's company role. A company administrator may use this route to appoint or remove managers only within their administered companies.
- Verified company managers and administrators: `GET /api/admin/users` lists employees in managed companies; `GET /api/admin/access?userId=...` and `PUT /api/admin/access` show and set per-user view/download grants and file-level delete permissions for resources in the employee's assigned company. Managers do not gain automatic document access from their role.
- `GET /health` and `GET /health/ready`: liveness and configuration readiness.

API writes reject cross-origin requests. Responses are not cached by browsers, uploads and metadata use AES-256-GCM at rest when configured, and the optional Redis state cache is encrypted and never the source of truth.

## Existing GuardVault data

Legacy document data and uploads remain stored in the API data directory (`api/data/guardvault`) and are separate from company accounts. Creating the first administrator disables legacy password access; legacy files are not automatically assigned to a company or copied into the admin vault. To import another legacy store before setup, set `GUARDVAULT_LEGACY_DATA_DIR` to its directory; when the API store is empty, the API copies its `data.json` and UUID-named files from `uploads` without modifying the source. With the encryption key configured, plaintext data is encrypted during startup.

Tests run with `npm test` from `api`.