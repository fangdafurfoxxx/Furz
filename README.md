# Fuzzd 🐾

A customizable furry-community social app with a dark, responsive interface and an actively developed API.

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env
npm start
```

Open http://localhost:3000. The Express app serves the frontend and API from the same origin. SQLite creates its database and parent directory automatically at `DATABASE_PATH`.

Run automated integration tests with:

```bash
npm test
```

GitHub Actions runs the test suite on pushes to `main` and pull requests targeting `main`.

## Working features

- Sign-up and sign-in with scrypt password hashing.
- Random opaque sessions stored as SHA-256 hashes in HttpOnly, SameSite=Strict cookies.
- Session lookup and logout.
- Persistent text posts and a shared feed.
- User reports stored in a moderation queue.\n- Editable fursona profiles with bio, species, pronouns, location and HTTPS website fields.\n- Friend requests with incoming/outgoing lists, accept/decline and removal.\n- Persistent one-to-one direct messages restricted to accepted friends.
- User-generated post text is HTML-escaped before it is rendered.
- Dark/light themes, accent colors, layout density and corner-radius preferences saved in browser localStorage.
- API security headers, request size limits, validation, rate limits and basic same-origin / Fetch Metadata checks.

## API routes

- `GET /api/health`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `GET /api/posts`
- `POST /api/posts` (authenticated)
- `POST /api/reports` (authenticated)\n- `GET /api/users/:handle` (public profile)\n- `PUT /api/profile` (authenticated profile edit)\n- `GET /api/friends` (authenticated friend list and requests)\n- `POST /api/friends/:handle` (send request)\n- `POST /api/friends/requests/:requestId` (accept/decline)\n- `DELETE /api/friends/:handle` (remove friend)\n- `GET /api/messages/:handle` and `POST /api/messages/:handle` (accepted friends only)

## Current limitations — not ready for public launch

This is still an early build. Do not treat it as a production social network yet.

- No email verification, password reset, account deletion/export, MFA, or formal CSRF token flow.
- No moderator dashboard, report triage tooling, or staffed moderation operation. Reports are saved but not yet reviewed.
- The profile, friend-request and one-to-one text messaging APIs are implemented; the current browser UI still needs dedicated profile and inbox screens.\n- No groups, stories, image/video uploads, live streaming, voice chat, or music integrations.
- SQLite is suitable for local development and a small prototype, not a multi-instance production deployment.
- The in-memory rate limiter is per-process and resets on restart.
- Demo content may appear when the API cannot be reached; it is not real user content.

Before public deployment: use HTTPS; set `NODE_ENV=production` and the exact public `APP_ORIGIN`; use a managed database and durable backups; add email verification/recovery and CSRF protection; implement moderator-only access controls and a real review process; add media validation/scanning; and run security and load testing. Never commit `.env`, database files, or secrets.

## Repository safety

The project ignores `.env`, SQLite files, local data and `node_modules`. Keep production credentials in your deployment provider's secret manager.
