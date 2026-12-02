import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import worker from "../worker.js";

test("Cloudflare Worker entry point parses as valid JavaScript", () => {
  const result = spawnSync(process.execPath, ["--check", "worker.js"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("initial D1 migration creates the complete core schema", () => {
  const db = new Database(":memory:");
  db.exec(readFileSync("migrations/0001_initial.sql", "utf8"));\n  db.exec(readFileSync("migrations/0002_rate_limits.sql", "utf8"));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  for (const name of ["users","sessions","posts","post_likes","comments","reports","profiles","friend_requests","direct_messages","api_rate_limits"]) {
    assert.ok(tables.includes(name), "missing table: " + name);
  }
  db.close();
});


test("Worker health check fails closed when D1 is not configured", async () => {
  const response = await worker.fetch(new Request("https://fuzzd.example/api/health"), {});
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured/i);
});

test("Worker health check verifies the D1 binding before reporting healthy", async () => {
  const db = { prepare(sql) {
    assert.equal(sql, "SELECT 1 AS ok");
    return { first: async () => ({ ok: 1 }) };
  }};
  const response = await worker.fetch(new Request("https://fuzzd.example/api/health"), { DB: db });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", service: "fuzzd-worker", database: "connected" });
});

test("Worker health check reports an unavailable D1 database", async () => {
  const db = { prepare() { return { first: async () => { throw new Error("database unavailable"); } }; } };
  const response = await worker.fetch(new Request("https://fuzzd.example/api/health"), { DB: db });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /unavailable/i);
});

test("Worker rejects unsafe requests without a same-origin Origin header", async () => {
  const db = { prepare() { throw new Error("database should not be reached"); } };
  const request = new Request("https://fuzzd.example/api/auth/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const response = await worker.fetch(request, { DB: db });
  assert.equal(response.status, 403);
});

test("Worker rejects unsafe requests with a cross-origin Origin header", async () => {
  const db = { prepare() { throw new Error("database should not be reached"); } };
  const request = new Request("https://fuzzd.example/api/auth/logout", { method: "POST", headers: { origin: "https://attacker.example", "content-type": "application/json" }, body: "{}" });
  const response = await worker.fetch(request, { DB: db });
  assert.equal(response.status, 403);
});

test("Worker requires JSON content type for unsafe API requests", async () => {
  const db = { prepare() { throw new Error("database should not be reached"); } };
  const request = new Request("https://fuzzd.example/api/auth/logout", { method: "POST", headers: { origin: "https://fuzzd.example", "content-type": "text/plain" }, body: "{}" });
  const response = await worker.fetch(request, { DB: db });
  assert.equal(response.status, 415);
});


test("Moderator identity endpoint requires an authenticated session", async () => {
  const response = await worker.fetch(new Request("https://fuzzd.example/api/mod/me"), { DB: {} });
  assert.equal(response.status, 401);
});

test("Moderator report queue requires an authenticated session", async () => {
  const response = await worker.fetch(new Request("https://fuzzd.example/api/mod/reports"), { DB: {} });
  assert.equal(response.status, 401);
});

test("Moderator report updates require an authenticated session", async () => {
  const request = new Request("https://fuzzd.example/api/mod/reports/12", {
    method: "PATCH",
    headers: { origin: "https://fuzzd.example", "content-type": "application/json" },
    body: JSON.stringify({ status: "resolved" })
  });
  const response = await worker.fetch(request, { DB: {} });
  assert.equal(response.status, 401);
});


test("Worker applies a shared D1 rate limit to sign-in attempts", async () => {
  let count=0;
  const db={prepare(sql){
    if(sql.includes("INSERT INTO api_rate_limits")) return {bind(){return {first:async()=>({count:++count})};}};
    if(sql.includes("SELECT * FROM users")) return {bind(){return {first:async()=>null};}};
    throw new Error("Unexpected SQL: "+sql);
  }};
  const makeRequest=()=>new Request("https://fuzzd.example/api/auth/login",{
    method:"POST",
    headers:{origin:"https://fuzzd.example","content-type":"application/json","cf-connecting-ip":"203.0.113.5"},
    body:JSON.stringify({login:"nobody",password:"not-a-real-password"})
  });
  for(let i=0;i<8;i++) assert.equal((await worker.fetch(makeRequest(),{DB:db})).status,401);
  const limited=await worker.fetch(makeRequest(),{DB:db});
  assert.equal(limited.status,429);
});
