# GuardVault

Run the API and frontend as separate services. From `api`, install dependencies and start the API with `npm install` and `npm start`; from `web`, install dependencies and run `npm run dev` for the frontend at `http://localhost:5173`. Vite proxies `/api` to `http://127.0.0.1:4000`; the frontend does not load API secrets or run server code.

Copy `api/.env.example` to `api/.env` and configure `GUARDVAULT_RECOVERY_KEY` and `GUARDVAULT_ENCRYPTION_KEY` on the API server only. `GUARDVAULT_PASSWORD` is optional and only applies to the original shared vault.

## Security setup

Users create a private account with a name, email, and password; each account gets isolated folders and documents. The email is a login identifier and is not verified by email. Passwords must be at least 14 characters. The original password-only vault remains separate and can still be accessed using its existing password. Sessions use an `HttpOnly`, `SameSite=Strict` cookie, expire after eight hours, and authentication attempts are rate limited.

For a protected deployment, set both required environment variables on the **API server only**:

- `GUARDVAULT_RECOVERY_KEY`: a private key with 32–1024 characters for resetting account or legacy vault passwords. The key is not delivered by email; store it in a secrets manager. Anyone with this key can reset any account password.
- `GUARDVAULT_ENCRYPTION_KEY`: a private base64-encoded 32-byte key. Generate a key with `node -p "require('node:crypto').randomBytes(32).toString('base64')"` and keep a backup in a secrets manager; losing this key makes encrypted uploads and metadata unrecoverable.

Set `NODE_ENV=production` on the API. Production requests fail closed if either required secret is missing or invalid; no shared legacy password is needed for account sign-up. Account records, metadata, and uploaded files are encrypted with AES-256-GCM at rest; legacy files are migrated when the API starts with the key. Losing the key makes this data unrecoverable. The API binds to `127.0.0.1:4000` by default; put it behind an HTTPS reverse proxy and route same-origin `/api` requests to it. Do not expose the API over plain HTTP on a public network.

Sessions and login throttling are held in process memory, so run one API instance; a multi-instance deployment needs a shared session and rate-limit store.

## Optional Redis cache

Set `REDIS_URL` on the API server to enable a 30-second cache for serialized `/api/state` responses. Use a private Redis instance and `rediss://` for hosted Redis; cached state is encrypted with `GUARDVAULT_ENCRYPTION_KEY`. Redis is optional and the encrypted on-disk database remains the source of truth; the API falls back to disk-backed in-memory state when Redis is unavailable. The cache helps repeated state reads, but the performance gain depends on workload and Redis network latency.

Local development without secrets permits sign-up and keeps API access on loopback. Do not change its binding to `0.0.0.0` without configuring the secrets and a trusted HTTPS proxy. To intentionally bypass sign-in for a local demo, set `GUARDVAULT_DEV_BYPASS=true`; this option is ignored in production.

Netlify's current configuration publishes only the static frontend; it does not deploy this Node API or persist its files. The frontend and authenticated API must be served from the same origin, so a static-only Netlify deployment is not a complete secure production deployment. Configure an API service and same-origin proxy before putting real documents online.

These controls reduce common risks but do not make a system invulnerable. Use HTTPS, restrict server access, protect and rotate secrets, keep backups, and secure the host and deployment platform.
