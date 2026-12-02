import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";

test("Cloudflare Worker entry point parses as valid JavaScript", () => {
  const result = spawnSync(process.execPath, ["--check", "worker.js"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("initial D1 migration creates the complete core schema", () => {
  const db = new Database(":memory:");
  db.exec(readFileSync("migrations/0001_initial.sql", "utf8"));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  for (const name of ["users","sessions","posts","post_likes","comments","reports","profiles","friend_requests","direct_messages"]) {
    assert.ok(tables.includes(name), "missing table: " + name);
  }
  db.close();
});
