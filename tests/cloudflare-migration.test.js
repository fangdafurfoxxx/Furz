import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import worker from "../worker.js";


function d1Adapter(sqlite) {
  return {
    prepare(sql) {
      const statement=sqlite.prepare(sql);
      let values=[];
      return {
        bind(...args) { values=args; return this; },
        first() { return statement.get(...values) ?? null; },
        all() { return { results: statement.all(...values) }; },
        run() {
          const result=statement.run(...values);
          return { meta: { last_row_id: Number(result.lastInsertRowid || 0), changes: result.changes } };
        }
      };
    }
  };
}

async function workerRequest(env, path, {method="GET", body:payload, cookie}={}) {
  const headers={};
  if(method!=="GET") {
    headers.origin="https://fuzzd.example";
    headers["content-type"]="application/json";
  }
  if(cookie) headers.cookie=cookie;
  if(method!=="GET" && payload!==undefined) headers["cf-connecting-ip"]="203.0.113.10";
  const request=new Request("https://fuzzd.example"+path,{
    method,headers,
    ...(payload===undefined?{}:{body:JSON.stringify(payload)})
  });
  return worker.fetch(request,env);
}

test("Cloudflare Worker entry point parses as valid JavaScript", () => {
  const result = spawnSync(process.execPath, ["--check", "worker.js"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("initial D1 migration creates the complete core schema", () => {
  const db = new Database(":memory:");
  db.exec(readFileSync("migrations/0001_initial.sql", "utf8"));
  db.exec(readFileSync("migrations/0002_rate_limits.sql", "utf8"));
  db.exec(readFileSync("migrations/0003_groups.sql", "utf8"));
  db.exec(readFileSync("migrations/0004_stories.sql", "utf8"));
  db.exec(readFileSync("migrations/0005_media.sql", "utf8"));
  db.exec(readFileSync("migrations/0006_follow_graph.sql", "utf8"));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  for (const name of ["users","sessions","posts","post_likes","comments","reports","profiles","friend_requests","direct_messages","api_rate_limits","groups","group_members","group_posts","stories","media","follows"]) {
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


test("D1 integration: registration, reports, and moderator triage work end to end", async () => {
  const sqlite=new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(readFileSync("migrations/0001_initial.sql","utf8"));
  sqlite.exec(readFileSync("migrations/0002_rate_limits.sql","utf8"));
  const env={DB:d1Adapter(sqlite),MODERATOR_HANDLES:"pack_admin"};
  async function register(handle,email) {
    const response=await workerRequest(env,"/api/auth/register",{
      method:"POST",
      body:{handle,email,displayName:handle,password:"correct-horse-battery"}
    });
    assert.equal(response.status,201,await response.text());
    const token=response.headers.get("set-cookie").split(";")[0];
    return {cookie:token};
  }
  const reporter=await register("reporter","reporter@example.test");
  await register("target","target@example.test");
  const moderator=await register("pack_admin","admin@example.test");
  const submitted=await workerRequest(env,"/api/reports",{
    method:"POST",cookie:reporter.cookie,
    body:{reportedHandle:"target",reason:"harassment",details:"Repeated unwanted messages."}
  });
  assert.equal(submitted.status,201);
  const modCheck=await workerRequest(env,"/api/mod/me",{cookie:moderator.cookie});
  assert.deepEqual(await modCheck.json(),{isModerator:true});
  const queue=await workerRequest(env,"/api/mod/reports",{cookie:moderator.cookie});
  assert.equal(queue.status,200);
  const reports=(await queue.json()).reports;
  assert.equal(reports.length,1);
  assert.equal(reports[0].reportedHandle,"target");
  const update=await workerRequest(env,"/api/mod/reports/"+reports[0].id,{
    method:"PATCH",cookie:moderator.cookie,body:{status:"resolved"}
  });
  assert.equal(update.status,200);
  assert.deepEqual(await update.json(),{id:reports[0].id,status:"resolved"});
  const nonModerator=await workerRequest(env,"/api/mod/reports",{cookie:reporter.cookie});
  assert.equal(nonModerator.status,403);
  sqlite.close();
});




test("D1 integration: image upload is stored, attached to a post, and served safely", async () => {
  const sqlite=new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  for(const file of ["0001_initial.sql","0002_rate_limits.sql","0003_groups.sql","0004_stories.sql","0005_media.sql"]) sqlite.exec(readFileSync("migrations/"+file,"utf8"));
  const objects=new Map();
  const MEDIA={
    async put(key,value,options){objects.set(key,{bytes:new Uint8Array(value),httpMetadata:options.httpMetadata});},
    async get(key){const item=objects.get(key);return item?{body:new Response(item.bytes).body,httpMetadata:item.httpMetadata}:null;},
    async delete(key){objects.delete(key);}
  };
  const env={DB:d1Adapter(sqlite),MEDIA};
  const registration=await workerRequest(env,"/api/auth/register",{
    method:"POST",body:{handle:"media_artist",email:"media@example.test",displayName:"Media Artist",password:"correct-horse-battery"}
  });
  assert.equal(registration.status,201);
  const cookie=registration.headers.get("set-cookie").split(";")[0];
  const form=new FormData();
  form.set("file",new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00])],"art.png",{type:"image/png"}));
  const uploadRequest=new Request("https://fuzzd.example/api/media",{method:"POST",headers:{origin:"https://fuzzd.example",cookie,"cf-connecting-ip":"203.0.113.11"},body:form});
  const uploaded=await worker.fetch(uploadRequest,env);
  assert.equal(uploaded.status,201);
  const media=await uploaded.json();
  assert.equal(media.mediaType,"image/png");
  const post=await workerRequest(env,"/api/posts",{method:"POST",cookie,body:{body:"Fresh art!",mediaKey:media.mediaKey}});
  assert.equal(post.status,201);
  const feed=await workerRequest(env,"/api/posts");
  const item=(await feed.json()).posts[0];
  assert.equal(item.mediaKey,media.mediaKey);
  assert.equal(item.mediaType,"image/png");
  const served=await workerRequest(env,media.url);
  assert.equal(served.status,200);
  assert.equal(served.headers.get("content-type"),"image/png");
  assert.equal((await served.arrayBuffer()).byteLength,9);
  const servedAgain=await workerRequest(env,media.url);
  assert.equal(servedAgain.status,200);
  assert.equal(sqlite.prepare("SELECT reads FROM media_daily_reads").get().reads,2);
  sqlite.close();
});

test("D1 integration: stories publish, appear in the feed, and expire after 24 hours", async () => {
  const sqlite=new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  for(const file of ["0001_initial.sql","0002_rate_limits.sql","0003_groups.sql","0004_stories.sql"]) sqlite.exec(readFileSync("migrations/"+file,"utf8"));
  const env={DB:d1Adapter(sqlite)};
  const registration=await workerRequest(env,"/api/auth/register",{
    method:"POST",body:{handle:"story_teller",email:"stories@example.test",displayName:"Story Teller",password:"correct-horse-battery"}
  });
  assert.equal(registration.status,201);
  const cookie=registration.headers.get("set-cookie").split(";")[0];
  const created=await workerRequest(env,"/api/stories",{
    method:"POST",cookie,body:{body:"A little update from my den 🐾"}
  });
  assert.equal(created.status,201);
  const story=(await created.json()).story;
  assert.equal(story.body,"A little update from my den 🐾");
  assert.ok(story.expiresAt>Date.now()/1000);
  const feed=await workerRequest(env,"/api/stories");
  assert.equal((await feed.json()).stories.length,1);
  sqlite.prepare("UPDATE stories SET expires_at=? WHERE id=?").run(Math.floor(Date.now()/1000)-1,story.id);
  const expired=await workerRequest(env,"/api/stories");
  assert.equal((await expired.json()).stories.length,0);
  sqlite.close();
});

test("D1 integration: create a community, join it, and publish a group post", async () => {
  const sqlite=new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  for(const file of ["0001_initial.sql","0002_rate_limits.sql","0003_groups.sql"]) sqlite.exec(readFileSync("migrations/"+file,"utf8"));
  const env={DB:d1Adapter(sqlite)};
  const registration=await workerRequest(env,"/api/auth/register",{
    method:"POST",body:{handle:"group_owner",email:"owner@example.test",displayName:"Group Owner",password:"correct-horse-battery"}
  });
  assert.equal(registration.status,201,await registration.text());
  const ownerCookie=registration.headers.get("set-cookie").split(";")[0];
  const created=await workerRequest(env,"/api/groups",{
    method:"POST",cookie:ownerCookie,body:{name:"Furry Artists",description:"Art, sketches, and friendly feedback."}
  });
  assert.equal(created.status,201);
  const group=(await created.json()).group;
  assert.equal(group.memberCount,1);
  const list=await workerRequest(env,"/api/groups");
  assert.equal((await list.json()).groups.length,1);
  const secondRegistration=await workerRequest(env,"/api/auth/register",{
    method:"POST",body:{handle:"group_guest",email:"guest@example.test",displayName:"Group Guest",password:"correct-horse-battery"}
  });
  assert.equal(secondRegistration.status,201);
  const guestCookie=secondRegistration.headers.get("set-cookie").split(";")[0];
  const deniedPost=await workerRequest(env,"/api/groups/"+group.id+"/posts",{
    method:"POST",cookie:guestCookie,body:{body:"Trying before joining"}
  });
  assert.equal(deniedPost.status,403);
  const joined=await workerRequest(env,"/api/groups/"+group.id+"/join",{method:"POST",cookie:guestCookie,body:{}});
  assert.equal(joined.status,200);
  const post=await workerRequest(env,"/api/groups/"+group.id+"/posts",{
    method:"POST",cookie:ownerCookie,body:{body:"Welcome to our new art den!"}
  });
  assert.equal(post.status,201);
  const detail=await workerRequest(env,"/api/groups/"+group.id);
  const payload=await detail.json();
  assert.equal(payload.posts.length,1);
  assert.equal(payload.posts[0].body,"Welcome to our new art den!");
  sqlite.close();
});


test("D1 integration: one-way follows and following-only timeline work", async () => {
  const sqlite=new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  for (const file of ["0001_initial.sql","0002_rate_limits.sql","0003_groups.sql","0004_stories.sql","0005_media.sql","0006_follow_graph.sql"]) {
    sqlite.exec(readFileSync("migrations/"+file,"utf8"));
  }
  const env={DB:d1Adapter(sqlite)};
  async function register(handle) {
    const response=await workerRequest(env,"/api/auth/register",{
      method:"POST",
      body:{handle,email:handle+"@example.test",displayName:handle,password:"correct-horse-battery"}
    });
    assert.equal(response.status,201,await response.text());
    return {cookie:response.headers.get("set-cookie").split(";")[0]};
  }
  const fox=await register("foxfriend");
  const wolf=await register("wolfpal");
  const cat=await register("catfriend");

  const self=await workerRequest(env,"/api/users/foxfriend/follow",{method:"POST",cookie:fox.cookie,body:{}});
  assert.equal(self.status,400);

  const follow=await workerRequest(env,"/api/users/wolfpal/follow",{method:"POST",cookie:fox.cookie,body:{}});
  assert.equal(follow.status,200,await follow.clone().text());
  assert.deepEqual(await follow.json(),{following:true,handle:"wolfpal"});
  const duplicate=await workerRequest(env,"/api/users/wolfpal/follow",{method:"POST",cookie:fox.cookie,body:{}});
  assert.equal(duplicate.status,200);

  await sqlite.prepare("INSERT INTO posts(user_id,body) VALUES(?,?)").run(2,"A post from someone I follow");
  await sqlite.prepare("INSERT INTO posts(user_id,body) VALUES(?,?)").run(3,"A post from someone I do not follow");
  const timeline=await workerRequest(env,"/api/posts?scope=following",{cookie:fox.cookie});
  assert.equal(timeline.status,200);
  const posts=(await timeline.json()).posts;
  assert.equal(posts.length,1);
  assert.equal(posts[0].handle,"wolfpal");

  const profile=await workerRequest(env,"/api/users/wolfpal");
  const profileUser=(await profile.json()).user;
  assert.equal(profileUser.followerCount,1);
  assert.equal(profileUser.followingCount,0);

  const lists=await workerRequest(env,"/api/follows",{cookie:fox.cookie});
  assert.equal(lists.status,200);
  assert.equal((await lists.json()).following[0].handle,"wolfpal");

  const unfollow=await workerRequest(env,"/api/users/wolfpal/follow",{method:"DELETE",cookie:fox.cookie,body:{}});
  assert.deepEqual(await unfollow.json(),{following:false,handle:"wolfpal"});
  const emptyTimeline=await workerRequest(env,"/api/posts?scope=following",{cookie:fox.cookie});
  assert.equal((await emptyTimeline.json()).posts.length,0);
  sqlite.close();
});
