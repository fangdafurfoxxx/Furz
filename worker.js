const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
});
const clean = value => typeof value === "string" ? value.trim() : "";
const hash = async value => hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
};
async function passwordHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", hash:"SHA-256", salt, iterations:210000 }, key, 256);
  return "pbkdf2$210000$" + hex(salt) + "$" + hex(bits);
}
async function passwordMatches(password, stored) {
  const [scheme, rounds, saltHex, expectedHex] = String(stored || "").split("$");
  if (scheme !== "pbkdf2" || rounds !== "210000" || !/^[a-f0-9]{32}$/.test(saltHex || "") || !/^[a-f0-9]{64}$/.test(expectedHex || "")) return false;
  const salt = new Uint8Array(saltHex.match(/../g).map(x => parseInt(x,16)));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", hash:"SHA-256", salt, iterations:210000 }, key, 256);
  return hex(bits) === expectedHex;
}
function cookies(request) {
  return Object.fromEntries((request.headers.get("cookie") || "").split(";").map(part => {
    const i=part.indexOf("="); return i<0?["",""]:[part.slice(0,i).trim(),part.slice(i+1).trim()];
  }).filter(([k])=>k));
}
function cookie(token, maxAge=604800) {
  return "fuzzd_session="+token+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+maxAge;
}
function publicUser(row) { return { id:row.id, handle:row.handle, displayName:row.display_name, createdAt:row.created_at }; }
async function body(request) {
  const length=Number(request.headers.get("content-length") || 0);
  if(length>32768) throw new Error("Request body is too large.");
  return await request.json();
}
async function currentUser(request, db) {
  const token=cookies(request).fuzzd_session;
  if(!token) return null;
  return await db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?")
    .bind(await hash(token),Date.now()).first();
}
async function requireUser(request, db) {
  const user=await currentUser(request,db);
  return user || null;
}

async function rateLimit(request, db, scope, limit, windowMs=60000) {
  const ip=request.headers.get("cf-connecting-ip") || "unknown";
  const key=await hash("fuzzd-rate:"+scope+":"+ip);
  const now=Date.now(), cutoff=now-windowMs;
  const row=await db.prepare(`INSERT INTO api_rate_limits(rate_key,window_started_at,request_count)
    VALUES(?,?,1)
    ON CONFLICT(rate_key) DO UPDATE SET
      request_count=CASE WHEN window_started_at<=? THEN 1 ELSE request_count+1 END,
      window_started_at=CASE WHEN window_started_at<=? THEN excluded.window_started_at ELSE window_started_at END
    RETURNING request_count AS count`).bind(key,now,cutoff,cutoff).first();
  return Number(row?.count||0)<=limit;
}

const error = (message,status=400) => json({error:message},status);

async function api(request, env) {
  const db=env.DB, url=new URL(request.url), path=url.pathname, method=request.method;
  if(method==="GET" && path==="/api/health") {
    if(!db) return error("D1 database binding is not configured.",503);
    try { await db.prepare("SELECT 1 AS ok").first(); return json({status:"ok",service:"fuzzd-worker",database:"connected"}); }
    catch { return error("D1 database is unavailable.",503); }
  }
  if(!db) return error("D1 database binding is not configured.",503);
  const unsafe=["POST","PUT","PATCH","DELETE"].includes(method);
  const origin=request.headers.get("origin");
  if(unsafe && origin!==url.origin) return error("Request origin not allowed.",403);
  let data={},form=null;
  if(unsafe) {
    const contentType=request.headers.get("content-type")?.toLowerCase()||"";
    if(path==="/api/media") {
      if(!contentType.startsWith("multipart/form-data")) return error("Content-Type must be multipart/form-data.",415);
      if(!(await currentUser(request,db))) return error("Sign in to upload media.",401);
      const contentLength=Number(request.headers.get("content-length")||0);
      if(contentLength>26*1024*1024) return error("Uploads must be 25 MB or smaller.",413);
      try { form=await request.formData(); } catch { return error("Invalid media upload."); }
    } else {
      if(!contentType.startsWith("application/json")) return error("Content-Type must be application/json.",415);
      try { data=await body(request); } catch { return error("Invalid or oversized JSON request body."); }
    }
  }

  if(method==="POST" && (path==="/api/auth/password-reset" || path==="/api/auth/password-reset/confirm") && !(await rateLimit(request,db,"password-reset",5,3600000))) return error("Too many password reset attempts. Try again later.",429);
  if(method==="POST" && path==="/api/auth/password-reset") {
    const email=clean(data.email).toLowerCase();
    if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)||email.length>254) return error("Enter a valid email address.");
    const generic={message:"If an account exists for that email, a password reset link will be sent."};
    const account=await db.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
    if(!account) return json(generic);
    if(!env.RESEND_API_KEY || !env.FUZZD_FROM_EMAIL || !env.APP_URL) return error("Password recovery email is not configured yet. Please contact support.",503);
    const token=randomToken(),tokenHash=await hash(token),expiresAt=Date.now()+3600000;
    await db.prepare("DELETE FROM password_resets WHERE user_id=? OR expires_at<?").bind(account.id,Date.now()).run();
    await db.prepare("INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(tokenHash,account.id,expiresAt).run();
    const resetUrl=new URL("/?reset="+encodeURIComponent(token),env.APP_URL).toString();
    const mail=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"authorization":"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},body:JSON.stringify({from:env.FUZZD_FROM_EMAIL,to:[email],subject:"Reset your Fuzzd password",text:"We received a request to reset your Fuzzd password. This link expires in one hour:\\n\\n"+resetUrl+"\\n\\nIf you did not request this, you can ignore this email."})});
    if(!mail.ok) { await db.prepare("DELETE FROM password_resets WHERE token_hash=?").bind(tokenHash).run(); return error("We couldn't send the reset email. Please try again later.",502); }
    return json(generic);
  }
  if(method==="POST" && path==="/api/auth/password-reset/confirm") {
    const token=clean(data.token),password=typeof data.password==="string"?data.password:"";
    if(!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return error("This reset link is invalid or has expired.",400);
    if(password.length<12||password.length>128) return error("Password must be 12–128 characters.");
    const reset=await db.prepare("SELECT user_id FROM password_resets WHERE token_hash=? AND expires_at>?").bind(await hash(token),Date.now()).first();
    if(!reset) return error("This reset link is invalid or has expired.",400);
    await db.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await passwordHash(password),reset.user_id).run();
    await db.prepare("DELETE FROM password_resets WHERE user_id=?").bind(reset.user_id).run();
    await db.prepare("DELETE FROM sessions WHERE user_id=?").bind(reset.user_id).run();
    return json({message:"Password updated. Please sign in with your new password."});
  }
  if((method==="POST" && (path==="/api/auth/register" || path==="/api/auth/login")) && !(await rateLimit(request,db,"auth",8))) return error("Too many sign-in attempts. Try again in a minute.",429);
  if(method==="POST" && path==="/api/auth/register") {
    const handle=clean(data.handle).toLowerCase(), email=clean(data.email).toLowerCase();
    const displayName=clean(data.displayName || handle), password=typeof data.password==="string"?data.password:"";
    if(!/^[a-z0-9_]{3,24}$/.test(handle)) return error("Handle must be 3–24 characters: letters, numbers, or underscores.");
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254) return error("Enter a valid email address.");
    if(password.length<12||password.length>128) return error("Password must be 12–128 characters.");
    if(!displayName||displayName.length>40) return error("Display name must be 1–40 characters.");
    try {
      const result=await db.prepare("INSERT INTO users(handle,email,display_name,password_hash) VALUES(?,?,?,?)").bind(handle,email,displayName,await passwordHash(password)).run();
      const user=await db.prepare("SELECT * FROM users WHERE id=?").bind(result.meta.last_row_id).first();
      const token=randomToken();
      await db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await hash(token),user.id,Date.now()+SESSION_MS).run();
      return json({user:publicUser(user)},201,{"set-cookie":cookie(token)});
    } catch { return error("That handle or email is already registered.",409); }
  }
  if(method==="POST" && path==="/api/auth/login") {
    const login=clean(data.login).toLowerCase(), password=typeof data.password==="string"?data.password:"";
    const user=await db.prepare("SELECT * FROM users WHERE handle=? OR email=?").bind(login,login).first();
    if(!user || !(await passwordMatches(password,user.password_hash))) return error("Incorrect handle/email or password.",401);
    const token=randomToken();
    await db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await hash(token),user.id,Date.now()+SESSION_MS).run();
    return json({user:publicUser(user)},200,{"set-cookie":cookie(token)});
  }
  if(method==="POST" && path==="/api/auth/logout") {
    const token=cookies(request).fuzzd_session;
    if(token) await db.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(token)).run();
    return new Response(null,{status:204,headers:{"set-cookie":cookie("",0),"cache-control":"no-store"}});
  }
  if(method==="GET" && path==="/api/auth/me") {
    const user=await currentUser(request,db); return user?json({user:publicUser(user)}):error("Sign in to continue.",401);
  }
  if(method==="GET" && path==="/api/posts") {
    const user=await currentUser(request,db);
    const posts=await db.prepare(`SELECT p.id,p.body,p.media_key AS mediaKey,m.mime_type AS mediaType,p.created_at AS createdAt,u.handle,u.display_name AS displayName,
      (SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id) AS likeCount,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS commentCount,
      CASE WHEN ? IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) END AS likedByMe
      FROM posts p JOIN users u ON u.id=p.user_id LEFT JOIN media m ON m.object_key=p.media_key ORDER BY p.id DESC LIMIT 50`).bind(user?.id??null,user?.id??null).all();
    return json({posts:posts.results});
  }
  if(method==="POST" && path==="/api/posts" && !(await rateLimit(request,db,"posts",10))) return error("Too many posts. Please wait a minute.",429);
  if(method==="POST" && path==="/api/posts") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const text=clean(data.body),mediaKey=clean(data.mediaKey); if(text.length>2000||(!text&&!mediaKey)) return error("Add text or media to your post.");
    if(mediaKey){const media=await db.prepare("SELECT object_key FROM media WHERE object_key=? AND owner_id=?").bind(mediaKey,user.id).first();if(!media)return error("That upload is not available to your account.",403);}
    const result=await db.prepare("INSERT INTO posts(user_id,body,media_key) VALUES(?,?,?)").bind(user.id,text,mediaKey||null).run();
    const post=await db.prepare("SELECT p.id,p.body,p.media_key AS mediaKey,m.mime_type AS mediaType,p.created_at AS createdAt FROM posts p LEFT JOIN media m ON m.object_key=p.media_key WHERE p.id=?").bind(result.meta.last_row_id).first();
    return json({post:{...post,handle:user.handle,displayName:user.display_name}},201);
  }
  let match=path.match(/^\/api\/posts\/(\d+)\/likes$/);
  if(match && method==="POST") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const id=Number(match[1]), existing=await db.prepare("SELECT 1 FROM post_likes WHERE post_id=? AND user_id=?").bind(id,user.id).first();
    if(existing) await db.prepare("DELETE FROM post_likes WHERE post_id=? AND user_id=?").bind(id,user.id).run();
    else await db.prepare("INSERT INTO post_likes(post_id,user_id) VALUES(?,?)").bind(id,user.id).run();
    const count=await db.prepare("SELECT COUNT(*) AS count FROM post_likes WHERE post_id=?").bind(id).first();
    return json({liked:!existing,likeCount:count.count});
  }
  match=path.match(/^\/api\/posts\/(\d+)\/comments$/);
  if(match && method==="POST" && !(await rateLimit(request,db,"comments",20))) return error("Too many comments. Please wait a minute.",429);
  if(match && method==="GET") {
    const comments=await db.prepare("SELECT c.id,c.body,c.created_at AS createdAt,u.handle,u.display_name AS displayName FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id LIMIT 100").bind(Number(match[1])).all();
    return json({comments:comments.results});
  }
  if(match && method==="POST") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const text=clean(data.body), postId=Number(match[1]); if(!text||text.length>1000) return error("Comments must be 1–1,000 characters.");
    const post=await db.prepare("SELECT id FROM posts WHERE id=?").bind(postId).first(); if(!post) return error("Post not found.",404);
    const result=await db.prepare("INSERT INTO comments(post_id,user_id,body) VALUES(?,?,?)").bind(postId,user.id,text).run();
    const comment=await db.prepare("SELECT c.id,c.body,c.created_at AS createdAt,u.handle,u.display_name AS displayName FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=?").bind(result.meta.last_row_id).first();
    return json({comment},201);
  }


  if(method==="GET" && path==="/api/groups") {
    const viewer=await currentUser(request,db);
    const groups=await db.prepare(`SELECT g.id,g.name,g.slug,g.description,g.created_at AS createdAt,u.handle AS ownerHandle,
      (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id) AS memberCount,
      CASE WHEN ? IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?) END AS isMember
      FROM groups g JOIN users u ON u.id=g.created_by ORDER BY memberCount DESC,g.id DESC LIMIT 100`).bind(viewer?.id??null,viewer?.id??null).all();
    return json({groups:groups.results});
  }
  if(method==="POST" && path==="/api/groups" && !(await rateLimit(request,db,"groups-create",5))) return error("Too many community creations. Try again in a minute.",429);
  if(method==="POST" && path==="/api/groups") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to create a community.",401);
    const name=clean(data.name),description=clean(data.description);
    if(name.length<3||name.length>50) return error("Community names must be 3–50 characters.");
    if(description.length>300) return error("Community descriptions must be 300 characters or fewer.");
    const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,40)+"-"+randomToken().slice(0,5).toLowerCase();
    const result=await db.prepare("INSERT INTO groups(name,slug,description,created_by) VALUES(?,?,?,?)").bind(name,slug,description,user.id).run();
    const groupId=Number(result.meta.last_row_id);
    await db.prepare("INSERT INTO group_members(group_id,user_id,role) VALUES(?,?,'owner')").bind(groupId,user.id).run();
    return json({group:{id:groupId,name,slug,description,memberCount:1,isMember:true}},201);
  }
  match=path.match(/^\/api\/groups\/(\d+)$/);
  if(match && method==="GET") {
    const viewer=await currentUser(request,db), id=Number(match[1]);
    const group=await db.prepare(`SELECT g.id,g.name,g.slug,g.description,g.created_at AS createdAt,u.handle AS ownerHandle,
      (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id) AS memberCount,
      CASE WHEN ? IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?) END AS isMember
      FROM groups g JOIN users u ON u.id=g.created_by WHERE g.id=?`).bind(viewer?.id??null,viewer?.id??null,id).first();
    if(!group) return error("Community not found.",404);
    const posts=await db.prepare("SELECT p.id,p.body,p.created_at AS createdAt,u.handle,u.display_name AS displayName FROM group_posts p JOIN users u ON u.id=p.user_id WHERE p.group_id=? ORDER BY p.id DESC LIMIT 50").bind(id).all();
    return json({group,posts:posts.results});
  }
  match=path.match(/^\/api\/groups\/(\d+)\/join$/);
  if(match && method==="POST") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to join a community.",401);
    const id=Number(match[1]), group=await db.prepare("SELECT id FROM groups WHERE id=?").bind(id).first();
    if(!group) return error("Community not found.",404);
    await db.prepare("INSERT OR IGNORE INTO group_members(group_id,user_id,role) VALUES(?,?,'member')").bind(id,user.id).run();
    return json({joined:true});
  }
  match=path.match(/^\/api\/groups\/(\d+)\/posts$/);
  if(match && method==="POST") {
    if(!(await rateLimit(request,db,"group-posts",20))) return error("Too many community posts. Please wait a minute.",429);
    const user=await requireUser(request,db); if(!user) return error("Sign in to post in a community.",401);
    const id=Number(match[1]), member=await db.prepare("SELECT 1 FROM group_members WHERE group_id=? AND user_id=?").bind(id,user.id).first();
    if(!member) return error("Join this community before posting.",403);
    const text=clean(data.body); if(!text||text.length>2000) return error("Community posts must be 1–2,000 characters.");
    const result=await db.prepare("INSERT INTO group_posts(group_id,user_id,body) VALUES(?,?,?)").bind(id,user.id,text).run();
    const post=await db.prepare("SELECT id,body,created_at AS createdAt FROM group_posts WHERE id=?").bind(result.meta.last_row_id).first();
    return json({post:{...post,handle:user.handle,displayName:user.display_name}},201);
  }



  if(method==="POST" && path==="/api/media" && !(await rateLimit(request,db,"media-upload",10))) return error("Too many uploads. Try again in a minute.",429);
  if(method==="POST" && path==="/api/media") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to upload media.",401);
    if(!env.MEDIA) return error("Media storage is not configured yet.",503);
    const file=form?.get("file");
    if(!file || typeof file.arrayBuffer!=="function") return error("Choose an image or video to upload.");
    const mime=String(file.type||"").toLowerCase();
    const extensions={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/gif":"gif","video/mp4":"mp4","video/webm":"webm"};
    if(!extensions[mime]) return error("Use a JPG, PNG, WebP, GIF, MP4, or WebM file.");
    const maxSize=mime.startsWith("video/")?25*1024*1024:10*1024*1024;
    if(!file.size||file.size>maxSize) return error(mime.startsWith("video/")?"Videos must be 25 MB or smaller.":"Images must be 10 MB or smaller.",413);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const starts=(values)=>values.every((v,i)=>bytes[i]===v);
    const valid=mime==="image/jpeg"?starts([0xff,0xd8,0xff]):
      mime==="image/png"?starts([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]):
      mime==="image/gif"?(starts([0x47,0x49,0x46,0x38,0x37,0x61])||starts([0x47,0x49,0x46,0x38,0x39,0x61])):
      mime==="image/webp"?starts([0x52,0x49,0x46,0x46])&&String.fromCharCode(...bytes.slice(8,12))==="WEBP":
      mime==="video/mp4"?String.fromCharCode(...bytes.slice(4,8))==="ftyp":
      starts([0x1a,0x45,0xdf,0xa3]);
    if(!valid) return error("The file contents do not match the selected media type.");
    const month=new Date().toISOString().slice(0,7);
    const operation=await db.prepare("INSERT INTO media_operations(month,uploads) VALUES(?,1) ON CONFLICT(month) DO UPDATE SET uploads=uploads+1 WHERE uploads<800000 RETURNING uploads").bind(month).first();
    if(!operation) return error("Monthly free upload capacity has been reached. Try again next month.",429);
    const reserved=await db.prepare("UPDATE media_storage SET bytes=bytes+? WHERE id=1 AND bytes+?<=5368709120 RETURNING bytes").bind(file.size,file.size).first();
    if(!reserved){await db.prepare("UPDATE media_operations SET uploads=uploads-1 WHERE month=?").bind(month).run();return error("Fuzzd has reached its free media storage allowance.",413);}
    const key="uploads/"+user.id+"/"+randomToken().slice(0,24)+"."+extensions[mime];
    try {
      await env.MEDIA.put(key,bytes,{httpMetadata:{contentType:mime,cacheControl:"public, max-age=31536000, immutable"}});
      await db.prepare("INSERT INTO media(object_key,owner_id,mime_type,size_bytes) VALUES(?,?,?,?)").bind(key,user.id,mime,file.size).run();
    } catch(cause) {
      await env.MEDIA.delete(key).catch(()=>{});
      await db.prepare("UPDATE media_storage SET bytes=MAX(0,bytes-?) WHERE id=1").bind(file.size).run();
      await db.prepare("UPDATE media_operations SET uploads=MAX(0,uploads-1) WHERE month=?").bind(month).run();
      throw cause;
    }
    return json({mediaKey:key,mediaType:mime,size:file.size,url:"/api/media/"+key},201);
  }
  match=path.match(/^\/api\/media\/(uploads\/\d+\/[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif|mp4|webm))$/);
  if(match && method==="GET") {
    if(!env.MEDIA) return error("Media storage is not configured.",503);
    const key=match[1],meta=await db.prepare("SELECT mime_type AS mimeType,size_bytes AS sizeBytes FROM media WHERE object_key=?").bind(key).first();
    if(!meta) return error("Media not found.",404);
    const day=new Date().toISOString().slice(0,10);
    const readQuota=await db.prepare("INSERT INTO media_daily_reads(day,reads) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET reads=reads+1 WHERE reads<50000 RETURNING reads").bind(day).first();
    if(!readQuota) return error("Daily media viewing capacity has been reached. Try again tomorrow.",429);
    const object=await env.MEDIA.get(key);
    if(!object) return error("Media not found.",404);
    return new Response(object.body,{headers:{
      "content-type":meta.mimeType,
      "content-length":String(meta.sizeBytes),
      "cache-control":"public, max-age=31536000, immutable",
      "x-content-type-options":"nosniff",
      "content-security-policy":"default-src 'none'; sandbox"
    }});
  }

  if(method==="GET" && path==="/api/stories") {
    const now=Math.floor(Date.now()/1000);
    const rows=await db.prepare("SELECT s.id,s.body,s.created_at AS createdAt,s.expires_at AS expiresAt,u.handle,u.display_name AS displayName FROM stories s JOIN users u ON u.id=s.user_id WHERE s.expires_at>? ORDER BY s.id DESC LIMIT 100").bind(now).all();
    return json({stories:rows.results});
  }
  if(method==="POST" && path==="/api/stories" && !(await rateLimit(request,db,"stories",10))) return error("Too many stories. Try again in a minute.",429);
  if(method==="POST" && path==="/api/stories") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to share a story.",401);
    const body=clean(data.body);
    if(!body||body.length>280) return error("Stories must be 1–280 characters.");
    const now=Math.floor(Date.now()/1000),expiresAt=now+86400;
    const result=await db.prepare("INSERT INTO stories(user_id,body,expires_at) VALUES(?,?,?)").bind(user.id,body,expiresAt).run();
    const story=await db.prepare("SELECT s.id,s.body,s.created_at AS createdAt,s.expires_at AS expiresAt,u.handle,u.display_name AS displayName FROM stories s JOIN users u ON u.id=s.user_id WHERE s.id=?").bind(result.meta.last_row_id).first();
    return json({story},201);
  }

  if(method==="GET" && path==="/api/mod/me") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const allowed=(env.MODERATOR_HANDLES||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
    return json({isModerator:allowed.includes(user.handle.toLowerCase())});
  }
  if(path==="/api/mod/reports" && method==="GET") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const allowed=(env.MODERATOR_HANDLES||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
    if(!allowed.includes(user.handle.toLowerCase())) return error("Moderator access required.",403);
    const status=clean(url.searchParams.get("status")||"pending").toLowerCase();
    if(!["pending","reviewing","resolved","dismissed","all"].includes(status)) return error("Invalid report status.");
    const query=`SELECT r.id,r.reason,r.details,r.status,r.created_at AS createdAt,
      reporter.handle AS reporterHandle,reported.handle AS reportedHandle
      FROM reports r JOIN users reporter ON reporter.id=r.reporter_id
      JOIN users reported ON reported.id=r.reported_user_id
      ${status==="all"?"":"WHERE r.status=?"} ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,r.id DESC LIMIT 100`;
    const rows=status==="all"?await db.prepare(query).all():await db.prepare(query).bind(status).all();
    return json({reports:rows.results});
  }
  match=path.match(/^\/api\/mod\/reports\/(\d+)$/);
  if(match && method==="PATCH") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const allowed=(env.MODERATOR_HANDLES||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);
    if(!allowed.includes(user.handle.toLowerCase())) return error("Moderator access required.",403);
    const status=clean(data.status).toLowerCase();
    if(!["reviewing","resolved","dismissed","pending"].includes(status)) return error("Choose a valid report status.");
    const result=await db.prepare("UPDATE reports SET status=? WHERE id=?").bind(status,Number(match[1])).run();
    if(!result.meta?.changes) return error("Report not found.",404);
    return json({id:Number(match[1]),status});
  }
  if(method==="POST" && path==="/api/reports" && !(await rateLimit(request,db,"reports",5))) return error("Too many reports. Please wait a minute.",429);
  if(method==="POST" && path==="/api/reports") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const handle=clean(data.reportedHandle).toLowerCase(), reason=clean(data.reason).toLowerCase(), details=clean(data.details);
    const allowed=["harassment","hate","spam","impersonation","inappropriate content","other"];
    if(!handle||!allowed.includes(reason)||details.length>1000) return error("Choose a report reason and provide valid details (up to 1,000 characters).");
    const target=await db.prepare("SELECT id FROM users WHERE handle=?").bind(handle).first();
    if(!target) return error("That account could not be found.",404);
    if(target.id===user.id) return error("You cannot report your own account.");
    const result=await db.prepare("INSERT INTO reports(reporter_id,reported_user_id,reason,details) VALUES(?,?,?,?)").bind(user.id,target.id,reason,details).run();
    return json({reportId:result.meta.last_row_id,status:"pending",message:"Your report was sent to the moderation queue."},201);
  }
  if(method==="GET" && path==="/api/friends") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const [friends,incoming,outgoing]=await Promise.all([
      db.prepare("SELECT u.id,u.handle,u.display_name AS displayName FROM friend_requests f JOIN users u ON u.id=CASE WHEN f.requester_id=? THEN f.recipient_id ELSE f.requester_id END WHERE f.status='accepted' AND (f.requester_id=? OR f.recipient_id=?) ORDER BY u.handle").bind(user.id,user.id,user.id).all(),
      db.prepare("SELECT f.id,u.handle,u.display_name AS displayName,f.created_at AS createdAt FROM friend_requests f JOIN users u ON u.id=f.requester_id WHERE f.recipient_id=? AND f.status='pending' ORDER BY f.id DESC").bind(user.id).all(),
      db.prepare("SELECT f.id,u.handle,u.display_name AS displayName,f.created_at AS createdAt FROM friend_requests f JOIN users u ON u.id=f.recipient_id WHERE f.requester_id=? AND f.status='pending' ORDER BY f.id DESC").bind(user.id).all()
    ]);
    return json({friends:friends.results,incoming:incoming.results,outgoing:outgoing.results});
  }
  if(method==="PUT" && path==="/api/profile") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const p={bio:clean(data.bio),species:clean(data.species),pronouns:clean(data.pronouns),location:clean(data.location),website:clean(data.website)};
    const limits={bio:500,species:60,pronouns:40,location:80,website:200};
    for(const [key,value] of Object.entries(p)) if(value.length>limits[key]) return error(key+" must be "+limits[key]+" characters or fewer.");
    if(p.website&&!/^https:\/\//i.test(p.website)) return error("Website must start with https://.");
    await db.prepare("INSERT INTO profiles(user_id,bio,species,pronouns,location,website,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,species=excluded.species,pronouns=excluded.pronouns,location=excluded.location,website=excluded.website,updated_at=CURRENT_TIMESTAMP").bind(user.id,p.bio,p.species,p.pronouns,p.location,p.website).run();
    const profile=await db.prepare("SELECT bio,species,pronouns,location,website,updated_at AS updatedAt FROM profiles WHERE user_id=?").bind(user.id).first();
    return json({profile});
  }
  match=path.match(/^\/api\/users\/([a-z0-9_]{3,24})$/);
  if(match && method==="GET") {
    const viewer=await currentUser(request,db), target=await db.prepare("SELECT id,handle,display_name,created_at FROM users WHERE handle=?").bind(match[1].toLowerCase()).first();
    if(!target) return error("Account not found.",404);
    const profile=await db.prepare("SELECT bio,species,pronouns,location,website,updated_at AS updatedAt FROM profiles WHERE user_id=?").bind(target.id).first();
    const friendship=viewer&&viewer.id!==target.id?await db.prepare("SELECT id,requester_id,recipient_id,status FROM friend_requests WHERE (requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1").bind(viewer.id,target.id,target.id,viewer.id).first():null;
    return json({user:{id:target.id,handle:target.handle,displayName:target.display_name,createdAt:target.created_at,profile:profile||{bio:"",species:"",pronouns:"",location:"",website:"",updatedAt:null},friendship:friendship?{id:friendship.id,status:friendship.status,direction:friendship.requester_id===viewer.id?"outgoing":"incoming"}:null,isMe:Boolean(viewer&&viewer.id===target.id)}});
  }

  if(method==="POST" && path.startsWith("/api/friends/") && !path.includes("/requests/")) {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const handle=path.split("/").pop().toLowerCase(), target=await db.prepare("SELECT id FROM users WHERE handle=?").bind(handle).first();
    if(!target) return error("Account not found.",404);
    if(target.id===user.id) return error("You cannot add yourself.");
    const current=await db.prepare("SELECT * FROM friend_requests WHERE (requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1").bind(user.id,target.id,target.id,user.id).first();
    if(current?.status==="accepted") return error("You are already friends.",409);
    if(current?.status==="pending") return error(current.recipient_id===user.id?"This person has already sent you a request.":"Friend request already sent.",409);
    if(current) {
      await db.prepare("UPDATE friend_requests SET requester_id=?,recipient_id=?,status='pending',created_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(user.id,target.id,current.id).run();
      return json({requestId:current.id,status:"pending"},201);
    }
    const result=await db.prepare("INSERT INTO friend_requests(requester_id,recipient_id,status) VALUES(?,?,'pending')").bind(user.id,target.id).run();
    return json({requestId:result.meta.last_row_id,status:"pending"},201);
  }
  match=path.startsWith("/api/friends/requests/") ? [null,path.split("/").pop()] : null;
  if(match && method==="POST") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const action=clean(data.action);
    if(!["accept","decline"].includes(action)) return error("Choose accept or decline for a valid request.");
    const reqRow=await db.prepare("SELECT id FROM friend_requests WHERE id=? AND recipient_id=? AND status='pending'").bind(Number(match[1]),user.id).first();
    if(!reqRow) return error("Pending request not found.",404);
    await db.prepare("UPDATE friend_requests SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(action==="accept"?"accepted":"declined",reqRow.id).run();
    return json({status:action==="accept"?"accepted":"declined"});
  }
  match=path.startsWith("/api/friends/") ? [null,path.split("/").pop()] : null;
  if(match && method==="DELETE") {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const target=await db.prepare("SELECT id FROM users WHERE handle=?").bind(match[1].toLowerCase()).first();
    if(!target) return error("Account not found.",404);
    await db.prepare("DELETE FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(user.id,target.id,target.id,user.id).run();
    return new Response(null,{status:204});
  }
  match=path.startsWith("/api/messages/") ? [null,path.split("/").pop()] : null;
  if(match && method==="POST" && !(await rateLimit(request,db,"messages",30))) return error("Too many messages. Please wait a minute.",429);
  if(match && (method==="GET" || method==="POST")) {
    const user=await requireUser(request,db); if(!user) return error("Sign in to continue.",401);
    const target=await db.prepare("SELECT id,handle,display_name AS displayName FROM users WHERE handle=?").bind(match[1].toLowerCase()).first();
    if(!target) return error("Account not found.",404);
    const friendship=await db.prepare("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(user.id,target.id,target.id,user.id).first();
    if(!friendship) return error("You can message friends only. Send or accept a friend request first.",403);
    if(method==="GET") {
      const messages=await db.prepare("SELECT m.id,m.body,m.created_at AS createdAt,m.sender_id AS senderId,u.handle AS senderHandle FROM direct_messages m JOIN users u ON u.id=m.sender_id WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?) ORDER BY m.id DESC LIMIT 100").bind(user.id,target.id,target.id,user.id).all();
      return json({conversation:target,messages:messages.results.reverse()});
    }
    const text=clean(data.body); if(!text||text.length>2000) return error("Messages must be 1–2,000 characters.");
    const result=await db.prepare("INSERT INTO direct_messages(sender_id,recipient_id,body) VALUES(?,?,?)").bind(user.id,target.id,text).run();
    const message=await db.prepare("SELECT id,body,created_at AS createdAt,sender_id AS senderId FROM direct_messages WHERE id=?").bind(result.meta.last_row_id).first();
    return json({message},201);
  }
  return error("Not found.",404);
}

export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if(url.pathname.startsWith("/api/")) {
      try { return await api(request,env); }
      catch (cause) { console.error("Fuzzd Worker error",cause); return error("Something went wrong. Please try again.",500); }
    }
    return env.ASSETS.fetch(request);
  }
};
