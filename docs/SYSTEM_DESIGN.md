# Makazi — System Design

## Product definition
Kenya-first multi-sided property marketplace. Public visitors discover sale and rental properties; registered buyers and tenants save listings and submit inquiries; sellers, landlords and agents publish and manage listings; administrators moderate the marketplace.

## Actors and permissions
- Guest: read published property listings and property details.
- Buyer / Tenant: guest capabilities plus favorites and inquiries.
- Seller / Landlord / Agent: buyer capabilities plus create and manage own listings.
- Admin: moderation, user management and platform operations (admin moderation endpoints are a planned backlog item).

A user can hold more than one role. Role checks happen server-side; hiding a button is not authorization.

## Architecture
React + TypeScript + Vite + Tailwind frontend -> Express REST API -> Prisma -> PostgreSQL. Cloudinary is the planned signed-upload provider. Email, maps, M-Pesa and background jobs are integration boundaries, not enabled integrations in this starter.

## Data model
The Prisma schema is the source of truth. Core entities: User, UserRole, AgentProfile, Property, PropertyImage, Amenity, PropertyAmenity, Favorite, Inquiry, Viewing, SavedSearch, Verification and AuditLog. Property ownership references User. Favorites are unique per user/property. Property images cascade with their property. Published catalogue reads are paginated and filtered.

```mermaid
erDiagram
 USER ||--o{ USER_ROLE : has
 USER ||--o| AGENT_PROFILE : profile
 USER ||--o{ PROPERTY : publishes
 PROPERTY ||--o{ PROPERTY_IMAGE : contains
 PROPERTY ||--o{ PROPERTY_AMENITY : has
 AMENITY ||--o{ PROPERTY_AMENITY : describes
 USER ||--o{ FAVORITE : saves
 PROPERTY ||--o{ FAVORITE : receives
 USER ||--o{ INQUIRY : submits
 PROPERTY ||--o{ INQUIRY : receives
 USER ||--o{ SAVED_SEARCH : creates
```

## API contracts
- `POST /api/auth/register`: validated account creation, bcrypt password hash, JWT response.
- `POST /api/auth/login`: email/password authentication.
- `GET /api/me`: authenticated profile.
- `GET /api/properties`: public paginated catalogue; supports q, county, type, listing, minPrice and maxPrice.
- `GET /api/properties/:slug`: published property detail.
- `POST /api/properties`: authenticated seller/landlord/agent listing submission; new listing enters UNDER_REVIEW.
- `PATCH /api/properties/:id`: owner/admin update.
- `GET /api/my/properties`: authenticated owner's listings.
- `PATCH /api/admin/properties/:id/review`: admin approves or rejects a listing and writes an audit event.
- `POST/DELETE /api/favorites/:propertyId`: favorite toggle operations.
- `POST /api/inquiries`: authenticated inquiry creation.

## Search and performance
Indexes cover publication/type/listing, county/town, price, creation time, owner/status, favorites and inquiry queues. Catalogue endpoints cap page size at 24. Use `EXPLAIN ANALYZE` with production-like data before tuning further. Add Redis caching only after measuring repeated catalogue reads and define invalidation on listing updates.

## Security
Helmet, strict JSON body limit, CORS allowlist, API rate limiting, Zod validation, bcrypt hashing, JWT authentication and server-side role checks are included. Before public launch, move JWTs to HttpOnly Secure SameSite cookies with CSRF protection; add email verification, password reset, MFA for admin, audit coverage, signed image uploads, malware/content checks and dependency/security scanning.

## Kenya-specific data policy
Currency is KES; location is county/town/neighbourhood text. Add a governed county/town reference dataset before launch. Do not treat account verification as land-title verification. Property due diligence and legal ownership checks must be independently documented. M-Pesa payments require merchant onboarding, signed callback verification, idempotency, reconciliation and compliance review.

## Delivery backlog
### Included in this starter
- Monorepo foundation and environment templates.
- Prisma/PostgreSQL schema and indexes.
- Registration/login and role-based listing creation.
- Public responsive home, catalogue, search filters and detail views.
- Seller listing submission, owner dashboard, favorites UI state and inquiry CTA.
- Deployment notes and operational guidance.

### Next implementation increments
1. Automated API integration tests with disposable PostgreSQL and CI pipeline.
2. Secure cookie sessions, email verification, password reset and admin MFA.
3. Admin moderation queue and full audit event coverage.
4. Signed Cloudinary upload workflow and image transformations.
5. Persistent favorites, inquiry inbox, viewing appointment workflow and notifications.
6. County/town reference data, geospatial search and map integration.
7. Saved-search alerts, analytics, Redis cache and queue-backed notifications.
8. M-Pesa premium listing subscription with idempotent callbacks and reconciliation.
9. Load tests, observability, backups/restore drills and penetration testing.
