# Makazi | Kenya Real Estate Marketplace

A Kenya-first property marketplace for buyers, tenants, sellers, landlords and agents.

## Stack
- React + TypeScript + Vite + Tailwind CSS
- Node.js + Express + TypeScript
- PostgreSQL + Prisma
- JWT access authentication, bcrypt password hashing
- Cloudinary-ready image storage configuration

## Requirements
Node.js 24 LTS, npm 10+, PostgreSQL 15+. Node.js 25 is end-of-life and should not be used.

## Quick start (run from the repository root)
1. `npm install`
2. Copy `apps/api/.env.example` to `apps/api/.env` and set your PostgreSQL password in `DATABASE_URL`, plus a random `JWT_SECRET`.
3. Copy `apps/web/.env.example` to `apps/web/.env`.
4. `npm run db:generate -w @makazi/api`
5. `npm run db:migrate -w @makazi/api` (creates the database if needed and applies the migrations)
6. `npm run dev`

Web: http://localhost:5173  
API health (also checks the database): http://localhost:4000/api/health

## Environment variables
See each app's `.env.example`. Never commit real secrets. Production must use HTTPS origins and a high-entropy JWT secret.

## API overview
- `GET /api/health`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/properties` — paginated/filterable public listings
- `GET /api/properties/:slug`
- `POST /api/properties` — authenticated seller/agent/landlord
- `PATCH /api/properties/:id` — owner or admin
- `POST /api/favorites/:propertyId`
- `DELETE /api/favorites/:propertyId`
- `POST /api/inquiries`
- `GET /api/me`

The frontend includes a graceful demo catalogue when the API is not configured, so the interface can be reviewed before database setup. Demo data is not persisted.

## Production deployment
### PostgreSQL / Prisma
Set `DATABASE_URL` to your PostgreSQL connection string. For hosted databases, use the provider's pooled runtime URL where available and a direct URL for migrations if required by the provider. Run `npx prisma migrate deploy` during deployment.

### Render API
- Root directory: repository root
- Build command: `npm install --include=dev && npm run db:generate -w @makazi/api && npm run build -w @makazi/api && npm run db:deploy -w @makazi/api`
- Start command: `npm run start -w @makazi/api`
- Set `DATABASE_URL`, `JWT_SECRET`, `CLIENT_ORIGIN`, `NODE_ENV=production`.
- Configure a persistent database and HTTPS frontend origin.

### Vercel frontend
- Root directory: repository root
- Build command: `npm install && npm run build -w @makazi/web`
- Output directory: `apps/web/dist`
- Set `VITE_API_URL` to the HTTPS API origin plus `/api`.

## Security and operational notes
- Sessions are short-lived JWTs in an HttpOnly cookie. Logout invalidates all of the user's sessions. State-changing requests must send `X-Requested-With: makazi` from an allowed origin.
- Deployment: `vercel.app` and `onrender.com` are different sites, so the default `COOKIE_SAMESITE=lax` will not keep users signed in there. Prefer one custom domain (`app.` and `api.` subdomains). `COOKIE_SAMESITE=none` also works, but browsers that block third-party cookies will reject it. Set `TRUST_PROXY=1` on Render.
- Add email verification, password reset, MFA for administrators, and abuse monitoring before public launch.
- Configure Cloudinary upload signatures server-side; do not expose API secrets in the browser.
- Add a queue for email/notification delivery, Redis caching, request tracing, error tracking and load tests before scaling.
- Property ownership and agent credentials require a real verification workflow and human review. A verified platform account is not proof of title.
- Payments and M-Pesa are intentionally not enabled until merchant credentials, callback handling, reconciliation and compliance review are configured.

## Product scope / backlog
1. Foundation and schema — included.
2. Authentication and authorization — included.
3. Public property discovery, filters, detail pages — included.
4. Seller listing creation and ownership — included.
5. Favorites and inquiries — included.
6. Agent profiles, viewing workflow and admin moderation — next iteration.
7. Cloudinary signed uploads, email verification, saved searches, analytics — next iteration.
8. M-Pesa premium listing payments and map search — integration phase.

## Testing
Run `npm test`. Add integration tests against a disposable PostgreSQL database before production release.

## Dashboard, chat and calls
The dashboard at `/dashboard` shows features by role. Messages are delivered live over Socket.IO. Voice and video use WebRTC, directly between browsers, and need HTTPS (or localhost).

- Set `TURN_URL`, `TURN_USERNAME` and `TURN_CREDENTIAL` on the API so calls connect on mobile and office networks.
- Calls ring only while the other person has the site open.
- Run a single API instance. Scaling out needs the Socket.IO Redis adapter.

### Sample accounts
Run `npm run db:seed -w @makazi/api`. It creates a seller, buyer, agent, landlord, tenant and admin with the starting password `makazi@123` (`SEED_ADMIN_PASSWORD` sets a different one for the admin). Users change it under Profile & security. Running the seed again keeps their passwords unless `SEED_RESET_PASSWORDS=true`.
