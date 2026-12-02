import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

test("account, session, feed and report API work end-to-end", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "fuzzd-test-"));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: "test", PORT: String(port), APP_ORIGIN: origin, DATABASE_PATH: path.join(directory, "db.sqlite") },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", chunk => { logs += chunk; });
  child.stderr.on("data", chunk => { logs += chunk; });
  const headers = { "content-type": "application/json", origin };
  const request = (route, options = {}) => fetch(origin + route, { ...options, headers: { ...headers, ...options.headers } });
  let cookie = "";
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (child.exitCode !== null) throw new Error(`Server exited early: ${logs}`);
      try {
        const response = await fetch(origin + "/api/health");
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, `Server did not start: ${logs}`);

    const weak = await request("/api/auth/register", { method: "POST", body: JSON.stringify({ handle: "tiny", email: "tiny@example.com", password: "short" }) });
    assert.equal(weak.status, 400);

    const first = await request("/api/auth/register", { method: "POST", body: JSON.stringify({ handle: "fox_friend", email: "fox@example.com", displayName: "Fox Friend", password: "a-long-unique-password" }) });
    assert.equal(first.status, 201);
    const firstData = await first.json();
    assert.equal(firstData.user.handle, "fox_friend");
    cookie = first.headers.get("set-cookie").match(/fuzzd_session=[^;]+/)[0];

    const me = await request("/api/auth/me", { headers: { cookie } });
    assert.equal((await me.json()).user.handle, "fox_friend");

    const second = await request("/api/auth/register", { method: "POST", body: JSON.stringify({ handle: "wolf_pal", email: "wolf@example.com", password: "another-long-password" }) });
    assert.equal(second.status, 201);

    const postText = '<img src=x onerror="alert(1)"> hello pack';
    const created = await request("/api/posts", { method: "POST", headers: { cookie }, body: JSON.stringify({ body: postText }) });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).post.body, postText);
    const feed = await request("/api/posts");
    assert.equal((await feed.json()).posts[0].body, postText);

    const report = await request("/api/reports", { method: "POST", headers: { cookie }, body: JSON.stringify({ reportedHandle: "wolf_pal", reason: "harassment", details: "Please review this account." }) });
    assert.equal(report.status, 201);

    const blocked = await fetch(origin + "/api/posts", { method: "POST", headers: { ...headers, "sec-fetch-site": "cross-site", cookie }, body: JSON.stringify({ body: "nope" }) });
    assert.equal(blocked.status, 403);

    const logout = await request("/api/auth/logout", { method: "POST", headers: { cookie } });
    assert.equal(logout.status, 204);
    const afterLogout = await request("/api/auth/me", { headers: { cookie } });
    assert.equal(afterLogout.status, 401);
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
