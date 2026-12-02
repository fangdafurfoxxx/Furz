# Fuzzd 🐾

A dark, customizable furry-community social app. The original responsive frontend prototype remains available in `index.html`; a first persistent API foundation now lives in `server.js`.

## Run the API locally

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env
npm start
```

The API listens on `http://localhost:3000`. Check `GET /api/health` for its health status. SQLite creates its database and parent directory automatically at `DATABASE_PATH`.

## API foundation

- Account registration and login with Node's built-in scrypt password hashing.
- Random opaque sessions stored as SHA-256 hashes; HttpOnly, SameSite=Strict cookies; seven-day expiry.
- Authenticated `GET /api/auth/me` and `POST /api/auth/logout`.
- Persistent text posts: `GET /api/posts` and authenticated `POST /api/posts`.
- Authenticated user reports persisted in a moderation queue: `POST /api/reports`.
- SQLite schema for users, sessions, posts and reports, with foreign keys and queue indexes.
- Security headers, JSON size limit, auth/write rate limits, basic Origin checking and server-side validation.

### Example requests

Register:
```bash
curl -i -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"handle":"fox_friend","email":"fox@example.com","displayName":"Fox Friend","password":"a-long-unique-password"}' \
  http://localhost:3000/api/auth/register
```

Create a post using the saved session cookie:
```bash
curl -i -b cookies.txt -H 'Content-Type: application/json' \
  -d '{"body":"Hello, den!"}' http://localhost:3000/api/posts
```

Submit a report:
```bash
curl -i -b cookies.txt -H 'Content-Type: application/json' \
  -d '{"reportedHandle":"another_user","reason":"harassment","details":"Optional context"}' \
  http://localhost:3000/api/reports
```

## Production gaps

This is an initial backend foundation, not a production launch. The existing browser UI is still a local demo and is not yet wired to these API routes. There is not yet an admin/moderator dashboard, email verification, password reset, account deletion/export, CSRF token flow, media storage, DMs, group membership, friend requests, comments, stories, live streaming, voice chat, or music-provider integration.

Before public deployment: serve only over HTTPS; set `NODE_ENV=production` and the exact public `APP_ORIGIN`; use persistent encrypted database backups and a durable hosted database; add email verification and recovery; implement CSRF protection and moderator access controls; test abuse/rate-limit behavior; and connect a staffed moderation process. Never commit `.env` or secrets. Reports are durably queued but are not reviewed automatically.

## Existing frontend

Open `index.html` for the current responsive prototype, or serve the repository with a static web server. Theme, accent, density and corner-radius preferences are saved in browser localStorage.
