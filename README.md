# Fuzzd 🐾

A customizable furry-community social app with a dark, responsive interface, custom themes, community posts, and a Cloudflare Workers + D1 backend.

## Free-tier hosting target

Fuzzd is being prepared for Cloudflare Workers and D1. The project does not require a paid plan or paid domain. A free `workers.dev` address can be used after the owner connects a Cloudflare account and deploys it. Free-tier quotas and feature limits apply; the app must not silently upgrade or incur paid usage.

## Local Cloudflare development

Requires Node.js 20 or newer and a Cloudflare account only for remote deployment. Local Worker development uses Wrangler and a local D1 database.

```bash
npm install
npm run db:migrate:local
npm run cf:dev
```

Open the local URL printed by Wrangler. Local D1 data is separate from any remote database.

## Set up a free Cloudflare deployment

1. Create a free Cloudflare account.
2. Run `npm run db:create` and copy the generated database ID into `wrangler.toml`, replacing the all-zero placeholder.
3. Run `npm run db:migrate:remote` to create the D1 schema.
4. Run `npm run cf:deploy` to publish the Worker and static assets to the free `workers.dev` subdomain.

Do not deploy until the database ID has been replaced and the migrations have been applied. No Cloudflare account, database, or deployment has been created by this repository change.

## Current implementation

- Static front end is packaged from `public/`; it includes the Fuzzd logo artwork.
- D1 migrations define users, sessions, posts, likes, comments, reports, profiles, friend requests, direct messages, shared API rate-limit windows, community membership/posts, and 24-hour text stories. A separate one-way follow graph supports Mastodon-style following without changing Fuzzd’s existing mutual friend-request system.
- Worker API includes registration/login/logout, session lookup, feed, post creation, likes, comments, reporting, public profiles, profile editing, friend requests, and friend-only direct messages. The feed also supports an authenticated `?scope=following` timeline, and account profiles expose follower/following counts.
- Passwords for new Worker accounts use PBKDF2-SHA-256 via the Web Crypto API; session tokens are random and only their SHA-256 hashes are stored.
- Browser theme preferences remain local to the device.
- The legacy Express/SQLite server remains in the repository for reference while the Worker migration is completed; it is no longer the Cloudflare entry point.

## Not finished / do not treat as production-ready

- Profile editing, friend requests, and friend-only direct messages are connected to the browser UI; realtime delivery, blocking/muting, attachments, and read receipts remain future work.
- Email verification, password recovery, account deletion/export, MFA, and a formal CSRF token flow are not implemented.
- D1-backed per-IP rate limits protect sign-in, posts, reports, comments, and direct messages. Account-specific abuse scoring and automated spam detection remain future work.
- A moderator queue is available only to handles explicitly listed in the Worker `MODERATOR_HANDLES` environment variable. This is basic triage tooling, not a staffed moderation operation or a substitute for safety policies.
- Communities now support creation, joining, member counts, and member-only group posts. Text stories expire after 24 hours. Post attachments support image/video uploads through R2. Live streaming, voice chat, and music sharing are not implemented.
- Media storage, moderation tooling, privacy controls, abuse prevention, backup/restore, security review, and load testing remain before public launch.
- Existing local SQLite accounts/data are not automatically migrated into D1. A deliberate export/import process is required if existing test data needs preserving.

## Tests

```bash
npm test
```

The test suite covers the legacy Express prototype, Worker health and request security, moderator authorization boundaries, D1-backed rate limiting, browser syntax, and all five D1 migrations and media-upload integration. Full integration tests against Wrangler local D1 are still required before deployment.

 
## Moderator setup
 
Set the Cloudflare Worker environment variable `MODERATOR_HANDLES` to a comma-separated allow-list of existing Fuzzd handles (for example, `owner_handle,backup_mod`). Only those accounts can open the moderation queue or change report statuses. Do not expose this variable in browser code or commit real moderator handles to the repository. After changing it, redeploy the Worker.


### Media storage setup
Create the R2 bucket before deploying: `npx wrangler r2 bucket create fuzzd-media`. The Worker uses the `MEDIA` R2 binding. Uploads accept JPG, PNG, WebP, GIF, MP4, and WebM; images are limited to 10 MB and videos to 25 MB. Fuzzd caps its own stored media at 5 GiB, uploads at 800,000 per month, and media reads at 50,000 per day to leave headroom under R2 standard free-tier allowances. Other apps on the same Cloudflare account share those allowances, and usage above the free tier can be billed.


## Mastodon-inspired social graph

Fuzzd remains a Cloudflare-native application; it does not run the Mastodon Rails server. The data model now separates one-way follows from mutual friend requests. Signed-in users can follow or unfollow accounts with `POST` or `DELETE /api/users/:handle/follow`, inspect their lists at `GET /api/follows`, and request a home timeline at `GET /api/posts?scope=following`. Public profile responses include `following`, `followerCount`, and `followingCount`. The follow graph is a local feature today, not ActivityPub federation.
