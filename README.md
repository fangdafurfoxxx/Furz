# Fuzzd 🐾

A dark, customizable furry-community social app prototype with an Instagram-inspired feed and Discord-inspired community navigation.

## Run locally
No build step is required. Open `index.html` in a browser, or serve this folder:
```bash
python -m http.server 8000
```
Then visit http://localhost:8000.

## Included in this first UI prototype
- Responsive desktop and mobile navigation
- Feed cards, story strip, demo post creation, likes
- Explore, community, message, music, live/voice and profile screens
- Theme, accent colors, density and corner-radius preferences saved in localStorage
- Report-user entry points and privacy preference UI

## Prototype boundaries
This is a frontend prototype. It does **not** yet provide real user accounts, server-persisted posts, private messaging, friend requests, group membership, comments, story/video uploads, live streaming, voice chat, music playback integration, or a staffed moderation/report pipeline. Those require a backend, storage, authentication, media processing and real-time service integrations. Report actions currently show a local demo acknowledgement only; do not rely on this as a safety/moderation channel.

## Suggested next architecture
- Frontend: keep the current vanilla JS prototype or migrate to React/Next.js.
- Backend: authenticated API plus PostgreSQL for users, relationships, posts, comments, groups and reports.
- Media: object storage and upload validation/transcoding for image/video.
- Realtime: WebSocket service for DMs/presence and a WebRTC/managed SFU provider for voice/live.
- Safety: durable report queue, moderator tools, block/mute, rate limits, audit logs and clear community guidelines.
- Secrets: store provider credentials only in server environment variables; never commit secrets.

## Customization
Open **Customize** in the app. Theme preferences are saved in the current browser's localStorage.
