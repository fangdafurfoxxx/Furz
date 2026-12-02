import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import Database from "better-sqlite3";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import path from "node:path";
import { mkdirSync } from "node:fs";

const scrypt = promisify(scryptCallback);
const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const appOrigin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
const databasePath = process.env.DATABASE_PATH || "./data/fuzzd.sqlite";
if (databasePath !== ":memory:") mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS posts_feed_idx ON posts(id DESC);
  CREATE TABLE IF NOT EXISTS post_likes (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS comments_post_idx ON comments(post_id, id);
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reported_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reviewing','resolved','dismissed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS reports_queue_idx ON reports(status, created_at);
`);


db.exec(`
  CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    bio TEXT NOT NULL DEFAULT '', species TEXT NOT NULL DEFAULT '', pronouns TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS friend_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK(requester_id <> recipient_id), UNIQUE(requester_id, recipient_id)
  );
  CREATE INDEX IF NOT EXISTS friend_requests_inbox_idx ON friend_requests(recipient_id,status,id DESC);
  CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS direct_messages_pair_idx ON direct_messages(sender_id,recipient_id,id);
`);
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb", type: "application/json" }));
app.use((req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.get("origin");
    const fetchSite = req.get("sec-fetch-site");
    if ((origin && origin !== appOrigin) || fetchSite === "cross-site") {
      return res.status(403).json({ error: "Request origin not allowed." });
    }
  }
  next();
});
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many attempts. Try again in 15 minutes." } });
const writeLimiter = rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
const sessionMaxAge = 7 * 24 * 60 * 60 * 1000;
const sessionCookie = { httpOnly: true, secure: isProduction, sameSite: "strict", path: "/", maxAge: sessionMaxAge };
const hashToken = token => createHash("sha256").update(token).digest("hex");
const clean = value => typeof value === "string" ? value.trim() : "";
const publicUser = row => ({ id: row.id, handle: row.handle, displayName: row.display_name, createdAt: row.created_at });

function parseCookies(header = "") {
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(raw); } catch { /* Ignore malformed cookie values. */ }
  }
  return cookies;
}
app.use((req, _res, next) => { req.cookies = parseCookies(req.headers.cookie); next(); });

async function passwordHash(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `${salt.toString("hex")}:${Buffer.from(derived).toString("hex")}`;
}
async function passwordMatches(password, stored) {
  const [saltHex, hashHex] = stored.split(":");
  if (!/^[a-f0-9]{32}$/i.test(saltHex || "") || !/^[a-f0-9]{128}$/i.test(hashHex || "")) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = Buffer.from(await scrypt(password, Buffer.from(saltHex, "hex"), expected.length));
  return timingSafeEqual(expected, actual);
}
function issueSession(userId, req, res) {
  const oldToken = req.cookies?.fuzzd_session;
  if (oldToken) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hashToken(oldToken));
  db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(Date.now());
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .run(hashToken(token), userId, Date.now() + sessionMaxAge);
  res.cookie("fuzzd_session", token, sessionCookie);
}
function findSession(token) {
  if (!token) return null;
  return db.prepare(`SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id
    WHERE sessions.token_hash=? AND sessions.expires_at>?`).get(hashToken(token), Date.now()) || null;
}
function optionalAuth(req, _res, next) {
  req.user = findSession(req.cookies?.fuzzd_session);
  next();
}
function requireAuth(req, res, next) {
  req.user = findSession(req.cookies?.fuzzd_session);
  if (!req.user) return res.status(401).json({ error: "Sign in to continue." });
  next();
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "fuzzd-api" }));
app.post("/api/auth/register", authLimiter, async (req, res, next) => {
  try {
    const handle = clean(req.body?.handle).toLowerCase();
    const email = clean(req.body?.email).toLowerCase();
    const displayName = clean(req.body?.displayName || handle);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!/^[a-z0-9_]{3,24}$/.test(handle)) return res.status(400).json({ error: "Handle must be 3–24 characters: letters, numbers, or underscores." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: "Enter a valid email address." });
    if (password.length < 12 || password.length > 128) return res.status(400).json({ error: "Password must be 12–128 characters." });
    if (displayName.length < 1 || displayName.length > 40) return res.status(400).json({ error: "Display name must be 1–40 characters." });
    const result = db.prepare("INSERT INTO users(handle,email,display_name,password_hash) VALUES(?,?,?,?)")
      .run(handle, email, displayName, await passwordHash(password));
    issueSession(result.lastInsertRowid, req, res);
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(result.lastInsertRowid);
    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (String(error.code).startsWith("SQLITE_CONSTRAINT")) return res.status(409).json({ error: "That handle or email is already registered." });
    next(error);
  }
});
app.post("/api/auth/login", authLimiter, async (req, res, next) => {
  try {
    const login = clean(req.body?.login).toLowerCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const user = db.prepare("SELECT * FROM users WHERE handle=? OR email=?").get(login, login);
    if (!user || !(await passwordMatches(password, user.password_hash))) return res.status(401).json({ error: "Incorrect handle/email or password." });
    issueSession(user.id, req, res);
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});
app.post("/api/auth/logout", (req, res) => {
  const token = req.cookies?.fuzzd_session;
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hashToken(token));
  res.clearCookie("fuzzd_session", { httpOnly: true, secure: isProduction, sameSite: "strict", path: "/" });
  res.status(204).end();
});
app.get("/api/auth/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

app.get("/api/posts", optionalAuth, (req, res) => {
  const rows = db.prepare(`SELECT posts.id, posts.body, posts.created_at AS createdAt,
    users.handle, users.display_name AS displayName,
    (SELECT COUNT(*) FROM post_likes WHERE post_id=posts.id) AS likeCount,
    (SELECT COUNT(*) FROM comments WHERE post_id=posts.id) AS commentCount,
    CASE WHEN ? IS NULL THEN 0 ELSE EXISTS(
      SELECT 1 FROM post_likes WHERE post_id=posts.id AND user_id=?
    ) END AS likedByMe
    FROM posts JOIN users ON users.id=posts.user_id ORDER BY posts.id DESC LIMIT 50`).all(req.user?.id ?? null, req.user?.id ?? null);
  res.json({ posts: rows });
});
app.post("/api/posts", requireAuth, writeLimiter, (req, res) => {
  const body = clean(req.body?.body);
  if (!body || body.length > 2000) return res.status(400).json({ error: "Posts must be 1–2,000 characters." });
  const result = db.prepare("INSERT INTO posts(user_id,body) VALUES(?,?)").run(req.user.id, body);
  const post = db.prepare("SELECT id,body,created_at AS createdAt FROM posts WHERE id=?").get(result.lastInsertRowid);
  res.status(201).json({ post: { ...post, handle: req.user.handle, displayName: req.user.display_name } });
});

app.post("/api/posts/:postId/likes", requireAuth, writeLimiter, (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isSafeInteger(postId) || postId < 1) return res.status(400).json({ error: "Invalid post ID." });
  if (!db.prepare("SELECT 1 FROM posts WHERE id=?").get(postId)) return res.status(404).json({ error: "Post not found." });
  const existing = db.prepare("SELECT 1 FROM post_likes WHERE post_id=? AND user_id=?").get(postId, req.user.id);
  if (existing) db.prepare("DELETE FROM post_likes WHERE post_id=? AND user_id=?").run(postId, req.user.id);
  else db.prepare("INSERT INTO post_likes(post_id,user_id) VALUES(?,?)").run(postId, req.user.id);
  const likeCount = db.prepare("SELECT COUNT(*) AS count FROM post_likes WHERE post_id=?").get(postId).count;
  res.json({ liked: !existing, likeCount });
});
app.get("/api/posts/:postId/comments", (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isSafeInteger(postId) || postId < 1) return res.status(400).json({ error: "Invalid post ID." });
  if (!db.prepare("SELECT 1 FROM posts WHERE id=?").get(postId)) return res.status(404).json({ error: "Post not found." });
  const comments = db.prepare(`SELECT comments.id, comments.body, comments.created_at AS createdAt,
    users.handle, users.display_name AS displayName
    FROM comments JOIN users ON users.id=comments.user_id
    WHERE comments.post_id=? ORDER BY comments.id ASC LIMIT 100`).all(postId);
  res.json({ comments });
});
app.post("/api/posts/:postId/comments", requireAuth, writeLimiter, (req, res) => {
  const postId = Number(req.params.postId);
  const body = clean(req.body?.body);
  if (!Number.isSafeInteger(postId) || postId < 1) return res.status(400).json({ error: "Invalid post ID." });
  if (!body || body.length > 1000) return res.status(400).json({ error: "Comments must be 1–1,000 characters." });
  if (!db.prepare("SELECT 1 FROM posts WHERE id=?").get(postId)) return res.status(404).json({ error: "Post not found." });
  const result = db.prepare("INSERT INTO comments(post_id,user_id,body) VALUES(?,?,?)").run(postId, req.user.id, body);
  const comment = db.prepare(`SELECT comments.id, comments.body, comments.created_at AS createdAt,
    users.handle, users.display_name AS displayName
    FROM comments JOIN users ON users.id=comments.user_id WHERE comments.id=?`).get(result.lastInsertRowid);
  res.status(201).json({ comment });
});

app.post("/api/reports", requireAuth, writeLimiter, (req, res) => {
  const reportedHandle = clean(req.body?.reportedHandle).toLowerCase();
  const reason = clean(req.body?.reason).toLowerCase();
  const details = clean(req.body?.details);
  const allowed = new Set(["harassment", "hate", "spam", "impersonation", "inappropriate content", "other"]);
  if (!reportedHandle || !allowed.has(reason) || details.length > 1000) return res.status(400).json({ error: "Choose a report reason and provide valid details (up to 1,000 characters)." });
  const target = db.prepare("SELECT id FROM users WHERE handle=?").get(reportedHandle);
  if (!target) return res.status(404).json({ error: "That account could not be found." });
  if (target.id === req.user.id) return res.status(400).json({ error: "You cannot report your own account." });
  const result = db.prepare("INSERT INTO reports(reporter_id,reported_user_id,reason,details) VALUES(?,?,?,?)")
    .run(req.user.id, target.id, reason, details);
  res.status(201).json({ reportId: result.lastInsertRowid, status: "pending", message: "Your report was sent to the moderation queue." });
});


function areFriends(firstId, secondId) {
  return Boolean(db.prepare(`SELECT 1 FROM friend_requests WHERE status='accepted'
    AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))`)
    .get(firstId, secondId, secondId, firstId));
}
function profileFor(userId) {
  return db.prepare("SELECT bio,species,pronouns,location,website,updated_at AS updatedAt FROM profiles WHERE user_id=?")
    .get(userId) || { bio: "", species: "", pronouns: "", location: "", website: "", updatedAt: null };
}
app.get("/api/users/:handle", optionalAuth, (req, res) => {
  const handle = clean(req.params.handle).toLowerCase();
  const target = db.prepare("SELECT id,handle,display_name,created_at FROM users WHERE handle=?").get(handle);
  if (!target) return res.status(404).json({ error: "Account not found." });
  const friendship = req.user && target.id !== req.user.id
    ? db.prepare("SELECT id,requester_id,recipient_id,status FROM friend_requests WHERE (requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1")
      .get(req.user.id,target.id,target.id,req.user.id) : null;
  res.json({ user: { id: target.id, handle: target.handle, displayName: target.display_name, createdAt: target.created_at,
    profile: profileFor(target.id), friendship: friendship ? { id: friendship.id, status: friendship.status,
      direction: friendship.requester_id === req.user.id ? "outgoing" : "incoming" } : null,
    isMe: Boolean(req.user && target.id === req.user.id) } });
});
app.put("/api/profile", requireAuth, writeLimiter, (req, res) => {
  const fields = {
    bio: clean(req.body?.bio), species: clean(req.body?.species), pronouns: clean(req.body?.pronouns),
    location: clean(req.body?.location), website: clean(req.body?.website)
  };
  const limits = { bio: 500, species: 60, pronouns: 40, location: 80, website: 200 };
  for (const [key, value] of Object.entries(fields)) {
    if (value.length > limits[key]) return res.status(400).json({ error: `${key} must be ${limits[key]} characters or fewer.` });
  }
  if (fields.website && !/^https:\/\//i.test(fields.website)) return res.status(400).json({ error: "Website must start with https://." });
  db.prepare(`INSERT INTO profiles(user_id,bio,species,pronouns,location,website,updated_at)
    VALUES(@userId,@bio,@species,@pronouns,@location,@website,CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,species=excluded.species,pronouns=excluded.pronouns,
    location=excluded.location,website=excluded.website,updated_at=CURRENT_TIMESTAMP`).run({ userId: req.user.id, ...fields });
  res.json({ profile: profileFor(req.user.id) });
});
app.get("/api/friends", requireAuth, (req, res) => {
  const friends = db.prepare(`SELECT u.id,u.handle,u.display_name AS displayName
    FROM friend_requests f JOIN users u ON u.id=CASE WHEN f.requester_id=? THEN f.recipient_id ELSE f.requester_id END
    WHERE f.status='accepted' AND (f.requester_id=? OR f.recipient_id=?) ORDER BY u.handle`)
    .all(req.user.id,req.user.id,req.user.id);
  const incoming = db.prepare(`SELECT f.id,u.handle,u.display_name AS displayName,f.created_at AS createdAt
    FROM friend_requests f JOIN users u ON u.id=f.requester_id
    WHERE f.recipient_id=? AND f.status='pending' ORDER BY f.id DESC`).all(req.user.id);
  const outgoing = db.prepare(`SELECT f.id,u.handle,u.display_name AS displayName,f.created_at AS createdAt
    FROM friend_requests f JOIN users u ON u.id=f.recipient_id
    WHERE f.requester_id=? AND f.status='pending' ORDER BY f.id DESC`).all(req.user.id);
  res.json({ friends, incoming, outgoing });
});
app.post("/api/friends/:handle", requireAuth, writeLimiter, (req, res) => {
  const target = db.prepare("SELECT id FROM users WHERE handle=?").get(clean(req.params.handle).toLowerCase());
  if (!target) return res.status(404).json({ error: "Account not found." });
  if (target.id === req.user.id) return res.status(400).json({ error: "You cannot add yourself." });
  const current = db.prepare("SELECT * FROM friend_requests WHERE (requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1")
    .get(req.user.id,target.id,target.id,req.user.id);
  if (current?.status === "accepted") return res.status(409).json({ error: "You are already friends." });
  if (current?.status === "pending" && current.recipient_id === req.user.id) return res.status(409).json({ error: "This person has already sent you a request." });
  if (current?.status === "pending") return res.status(409).json({ error: "Friend request already sent." });
  const result = db.prepare("INSERT INTO friend_requests(requester_id,recipient_id,status) VALUES(?,?,'pending')").run(req.user.id,target.id);
  res.status(201).json({ requestId: result.lastInsertRowid, status: "pending" });
});
app.post("/api/friends/requests/:requestId", requireAuth, writeLimiter, (req, res) => {
  const requestId = Number(req.params.requestId), action = clean(req.body?.action);
  if (!Number.isSafeInteger(requestId) || requestId < 1 || !["accept","decline"].includes(action))
    return res.status(400).json({ error: "Choose accept or decline for a valid request." });
  const request = db.prepare("SELECT * FROM friend_requests WHERE id=? AND recipient_id=? AND status='pending'").get(requestId,req.user.id);
  if (!request) return res.status(404).json({ error: "Pending request not found." });
  db.prepare("UPDATE friend_requests SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(action === "accept" ? "accepted" : "declined",requestId);
  res.json({ status: action === "accept" ? "accepted" : "declined" });
});
app.delete("/api/friends/:handle", requireAuth, writeLimiter, (req, res) => {
  const target = db.prepare("SELECT id FROM users WHERE handle=?").get(clean(req.params.handle).toLowerCase());
  if (!target) return res.status(404).json({ error: "Account not found." });
  db.prepare("DELETE FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))")
    .run(req.user.id,target.id,target.id,req.user.id);
  res.status(204).end();
});
app.get("/api/messages/:handle", requireAuth, (req, res) => {
  const target = db.prepare("SELECT id,handle,display_name AS displayName FROM users WHERE handle=?").get(clean(req.params.handle).toLowerCase());
  if (!target) return res.status(404).json({ error: "Account not found." });
  if (!areFriends(req.user.id,target.id)) return res.status(403).json({ error: "You can message friends only. Send or accept a friend request first." });
  const messages = db.prepare(`SELECT m.id,m.body,m.created_at AS createdAt,m.sender_id AS senderId,
    u.handle AS senderHandle FROM direct_messages m JOIN users u ON u.id=m.sender_id
    WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?)
    ORDER BY m.id DESC LIMIT 100`).all(req.user.id,target.id,target.id,req.user.id).reverse();
  res.json({ conversation: target, messages });
});
app.post("/api/messages/:handle", requireAuth, writeLimiter, (req, res) => {
  const target = db.prepare("SELECT id,handle FROM users WHERE handle=?").get(clean(req.params.handle).toLowerCase());
  if (!target) return res.status(404).json({ error: "Account not found." });
  if (!areFriends(req.user.id,target.id)) return res.status(403).json({ error: "You can message friends only." });
  const body = clean(req.body?.body);
  if (!body || body.length > 2000) return res.status(400).json({ error: "Messages must be 1–2,000 characters." });
  const result = db.prepare("INSERT INTO direct_messages(sender_id,recipient_id,body) VALUES(?,?,?)").run(req.user.id,target.id,body);
  const message = db.prepare("SELECT id,body,created_at AS createdAt,sender_id AS senderId FROM direct_messages WHERE id=?").get(result.lastInsertRowid);
  res.status(201).json({ message });
});

// Serve only the intended browser assets; never expose the project root or SQLite files.
app.get("/", (_req, res) => res.sendFile(path.resolve("index.html")));
app.get("/app.js", (_req, res) => res.sendFile(path.resolve("app.js")));
app.get("/styles.css", (_req, res) => res.sendFile(path.resolve("styles.css")));

app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && "body" in error) return res.status(400).json({ error: "Invalid JSON request body." });
  console.error(error);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

const server = app.listen(port, () => console.log(`Fuzzd listening on http://localhost:${server.address().port}`));
