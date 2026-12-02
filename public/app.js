const $ = selector => document.querySelector(selector);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const demoPosts = [
  {id:"demo-1",handle:"luna.lynx",displayName:"Luna Lynx",body:"Finally finished this little moonlit forest study 🌙🌲 What do you think, pack?",createdAt:"Preview",demo:true},
  {id:"demo-2",handle:"byte.the.wolf",displayName:"Byte the Wolf",body:"Game night tonight? Drop your favorite co-op games below! 🎮",createdAt:"Preview",demo:true}
];
let active="home", user=null, posts=[...demoPosts], stories=[], prefs={}, authMode="login", selectedConversation="", selectedGroupId="";
const liked=new Set(), commentCache=new Map(), openComments=new Set();
try { prefs=JSON.parse(localStorage.getItem("fuzzd-prefs")||"{}")||{}; } catch {}
function toast(message){$("#toast").textContent=message;$("#toast").style.display="block";clearTimeout(window.fuzzdToastTimer);window.fuzzdToastTimer=setTimeout(()=>$("#toast").style.display="none",2600);}
const PREVIEW_MODE=location.hostname.endsWith("github.io")||new URLSearchParams(location.search).has("preview");
const previewSeed={posts:[...demoPosts],stories:[],groups:[{id:1,name:"Furry Artists",slug:"furry-artists",description:"Share art, WIPs and commissions",ownerHandle:"luna.lynx",memberCount:128,isMember:false},{id:2,name:"Cozy Gamers",slug:"cozy-gamers",description:"Find your next co-op squad",ownerHandle:"byte.the.wolf",memberCount:86,isMember:false},{id:3,name:"Fursuit Makers",slug:"fursuit-makers",description:"Build tips, care and craftsmanship",ownerHandle:"mossy.mutt",memberCount:54,isMember:false}],comments:{},reports:[],friends:[],messages:{}};
function previewState(){try{return JSON.parse(localStorage.getItem("fuzzd-preview-state"))||structuredClone(previewSeed);}catch{return structuredClone(previewSeed);}}
function savePreview(s){localStorage.setItem("fuzzd-preview-state",JSON.stringify(s));}
async function previewApi(route,options={}){
  const s=previewState(),method=(options.method||"GET").toUpperCase(),url=new URL(route,location.href),path=url.pathname,body=(()=>{try{return JSON.parse(options.body||"{}");}catch{return {};}})();
  const ok=data=>{savePreview(s);return data;};
  if(path==="/api/auth/me")return {user:s.user||null};
  if(path==="/api/auth/register"||path==="/api/auth/login"){const handle=(body.handle||body.login||"preview.paw").toLowerCase().replace(/^@/,"").split("@")[0].replace(/[^a-z0-9_.-]/g,"").slice(0,24)||"preview.paw";s.user={id:9001,handle,displayName:body.displayName||handle};return ok({user:s.user});}
  if(path==="/api/auth/logout"){s.user=null;return ok({});}
  if(path==="/api/posts"&&method==="GET")return {posts:s.posts};
  if(path==="/api/posts"&&method==="POST"){const post={id:"local-"+Date.now(),handle:s.user?.handle||"you",displayName:s.user?.displayName||"You",body:body.body||"",createdAt:"Just now",likeCount:0,commentCount:0,mediaKey:"",demo:false};s.posts.unshift(post);return ok({post});}
  if(path==="/api/stories"&&method==="GET")return {stories:s.stories};
  if(path==="/api/stories"&&method==="POST"){const story={id:"story-"+Date.now(),handle:s.user?.handle||"you",body:body.body,createdAt:"Just now"};s.stories.unshift(story);return ok({story});}
  let m=path.match(/^\/api\/posts\/([^/]+)\/likes$/);if(m&&method==="POST"){const p=s.posts.find(x=>String(x.id)===m[1]);if(p){p.likedByMe=!p.likedByMe;p.likeCount=Math.max(0,(p.likeCount||0)+(p.likedByMe?1:-1));}return ok({liked:!!p?.likedByMe,likeCount:p?.likeCount||0});}
  m=path.match(/^\/api\/posts\/([^/]+)\/comments$/);if(m&&method==="GET")return {comments:s.comments[m[1]]||[]};if(m&&method==="POST"){const list=s.comments[m[1]]||(s.comments[m[1]]=[]);list.push({id:Date.now(),handle:s.user?.handle||"you",body:body.body});const p=s.posts.find(x=>String(x.id)===m[1]);if(p)p.commentCount=list.length;return ok({comment:list.at(-1)});}
  if(path==="/api/groups"&&method==="GET")return {groups:s.groups};
  if(path==="/api/groups"&&method==="POST"){const id=Date.now();const group={id,name:body.name,slug:"preview-"+id,description:body.description||"",ownerHandle:s.user?.handle||"you",memberCount:1,isMember:true};s.groups.unshift(group);s.groupPosts=s.groupPosts||{};return ok({group});}
  m=path.match(/^\/api\/groups\/(\d+)$/);if(m&&method==="GET"){const group=s.groups.find(g=>String(g.id)===m[1]);return group?{group,posts:(s.groupPosts||{})[m[1]]||[]}:{error:"Community not found."};}
  m=path.match(/^\/api\/groups\/(\d+)\/join$/);if(m&&method==="POST"){const g=s.groups.find(x=>String(x.id)===m[1]);if(g&&!g.isMember){g.isMember=true;g.memberCount++;}return ok({joined:true});}
  m=path.match(/^\/api\/groups\/(\d+)\/posts$/);if(m&&method==="POST"){const list=s.groupPosts||(s.groupPosts={});(list[m[1]]||(list[m[1]]=[])).unshift({id:Date.now(),body:body.body,handle:s.user?.handle||"you",displayName:s.user?.displayName||"You",createdAt:"Just now"});return ok({post:list[m[1]][0]});}
  if(path==="/api/friends"&&method==="GET")return {incoming:[],friends:s.friends||[]};
  m=path.match(/^\/api\/friends\/([^/]+)$/);if(m&&method==="POST"){s.friends=s.friends||[];s.friends.push({handle:m[1],displayName:m[1]});return ok({sent:true});}
  if(path==="/api/profile"&&method==="PUT")return ok({saved:true});
  m=path.match(/^\/api\/users\/([^/]+)$/);if(m&&method==="GET")return {user:{handle:m[1],createdAt:"Preview member",profile:{}}};
  m=path.match(/^\/api\/messages\/([^/]+)$/);if(m&&method==="GET")return {conversation:{handle:m[1]},messages:(s.messages||{})[m[1]]||[]};if(m&&method==="POST"){const list=s.messages||(s.messages={});(list[m[1]]||(list[m[1]]=[])).push({senderId:s.user?.id,senderHandle:s.user?.handle,body:body.body});return ok({message:list[m[1]].at(-1)});}
  if(path==="/api/reports"&&method==="POST"){s.reports.push({...body,createdAt:"Just now",status:"pending"});return ok({submitted:true});}
  if(path==="/api/mod/me")return {isModerator:false};
  if(path.startsWith("/api/mod/reports"))return {reports:[]};
  return {};
}
async function api(route,options={}){if(PREVIEW_MODE)return previewApi(route,options);const response=await fetch(route,{credentials:"same-origin",...options,headers:{...(options.body?{"Content-Type":"application/json"}:{}),...(options.headers||{})}});if(response.status===204)return null;const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"The request could not be completed.");return data;}
function apply(){document.documentElement.style.setProperty("--accent",prefs.accent||"#b58cff");document.documentElement.style.setProperty("--accent2",prefs.accent2||"#ff8fc7");document.documentElement.style.setProperty("--radius",(prefs.radius||18)+"px");document.body.classList.toggle("compact",prefs.density==="compact");const values=prefs.theme==="light"?{"--bg":"#f4f1f8","--panel":"#fff","--panel2":"#eee9f5","--text":"#211b2a","--muted":"#71697c","--line":"#ded7e7"}:{"--bg":"#111019","--panel":"#1b1a25","--panel2":"#242231","--text":"#f5f2fa","--muted":"#aaa5b7","--line":"#343140"};Object.entries(values).forEach(([k,v])=>document.documentElement.style.setProperty(k,v));}
function go(page){active=page;if(page==="groups")selectedGroupId="";document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("active",b.dataset.page===page));render();}
function avatarFor(handle){return escapeHTML((handle||"?").slice(0,1).toUpperCase());}
function postCard(post){const handle=escapeHTML(post.handle||"unknown"),display=escapeHTML(post.displayName||post.handle||"Fuzzd member"),body=escapeHTML(post.body||"").replace(/\n/g,"<br>"),id=escapeHTML(post.id),mediaMarkup=post.mediaKey?(String(post.mediaType||"").startsWith("video/")?'<video class="post-media" src="/api/media/'+escapeHTML(post.mediaKey)+'" controls playsinline preload="metadata"></video>':'<img class="post-media" src="/api/media/'+escapeHTML(post.mediaKey)+'" alt="Post attachment" loading="lazy">'):"",likedNow=Boolean(post.likedByMe)||liked.has(String(post.id)),comments=commentCache.get(String(post.id))||[],opened=openComments.has(String(post.id));return `<article class="post"><div class="posthead"><div class="avatar">${avatarFor(post.handle)}</div><div><b>${display}</b><div class="muted">@${handle} · ${escapeHTML(post.createdAt||"just now")}</div></div><button class="follow" type="button" data-action="report" data-user="${handle}" aria-label="Report @${handle}">•••</button></div><div class="postbody"><p>${body}</p>${mediaMarkup}<div class="postactions"><button type="button" data-action="like" data-post="${id}">${likedNow?"♥":"♡"} ${Number(post.likeCount||0)}</button><button type="button" data-action="comments" data-post="${id}">♧ ${Number(post.commentCount||0)}</button><button type="button" data-action="share">↗</button><button class="push" type="button" data-action="save">♧</button></div><section class="comments" ${opened?"":"hidden"}><div class="comment-list">${comments.map(c=>`<p><b>@${escapeHTML(c.handle)}</b> ${escapeHTML(c.body)}</p>`).join("")}</div>${user?`<form class="comment-form" data-post-comment="${id}"><input name="body" maxlength="1000" placeholder="Add a comment…" required><button class="primary">Send</button></form>`:"<p class=\"muted\">Sign in to join the conversation.</p>"}</section><small class="muted">${post.demo?"Preview post · demo content":"Community post"}</small></div></article>`;}
function renderHome(){const storyStrip='<div class="stories"><button class="story" data-action="story-create"><div class="avatar">＋</div>Your story</button>'+stories.map(story=>'<button class="story" data-action="story-open" data-story="'+story.id+'"><div class="avatar">'+avatarFor(story.handle)+'</div>'+escapeHTML(story.handle)+'</button>').join("")+'</div>';return storyStrip+(posts.length?posts.map(postCard).join(""):'<section class="panel empty"><h2>Your den is quiet… for now.</h2><p>Be the first to share something with the pack.</p></section>');}
function render(){const c=$("#content");if(active==="home")c.innerHTML=renderHome();else if(active==="explore")c.innerHTML='<div class="page-title"><h1>Explore the den</h1><span class="muted">Discover</span></div><div class="tiles">'+["🎨","🐺","🌌","🦊","🎮","🐾","🌿","🎧","✨"].map(x=>'<div class="tile">'+x+'</div>').join("")+'</div><p class="muted">Find art, friends, makers, games, and communities.</p>';else if(active==="messages")renderMessages(c);else if(active==="friends")renderFriends(c);else if(active==="groups"){if(selectedGroupId)renderGroup(c,selectedGroupId);else renderGroups(c);}else if(active==="live")c.innerHTML='<div class="page-title"><h1>Live & voice</h1></div><section class="panel"><h3>🔴 Live rooms</h3><p class="muted">Streaming is planned after the core app is stable.</p></section><section class="panel"><h3>🎙 Voice lounges</h3><p>Voice rooms are planned for a later release.</p></section>';else if(active==="music")c.innerHTML='<div class="page-title"><h1>Music den</h1></div><section class="panel"><h3>🎧 Shared by your pack</h3><p class="muted">Music sharing is planned for a later release.</p></section>';else if(active==="profile")renderProfile(c);else if(active==="settings")renderSettings(c);else if(active==="moderation")renderModeration(c);}

async function renderProfile(c){
  if(!user){c.innerHTML='<section class="panel empty"><h2>Your fursona deserves a profile.</h2><p>Sign in or create an account to claim your handle.</p><button class="primary" data-action="open-auth">Get started</button></section>';return;}
  c.innerHTML='<section class="panel empty">Loading your profile…</section>';
  try{
    const result=await api("/api/users/"+encodeURIComponent(user.handle)), p=result.user.profile||{};
    c.innerHTML='<div class="page-title"><h1>Your fursona profile</h1><span class="muted">@'+escapeHTML(user.handle)+'</span></div><section class="panel profile"><div class="avatar">'+avatarFor(user.handle)+'</div><div><h2>'+escapeHTML(user.displayName)+'</h2><p class="muted">Member since '+escapeHTML(result.user.createdAt||"")+'</p></div></section><section class="panel"><h3>✏️ Edit your profile</h3><form id="profileEdit"><label for="profileBio">Bio</label><textarea id="profileBio" name="bio" maxlength="500">'+escapeHTML(p.bio||"")+'</textarea><label for="profileSpecies">Species / fursona</label><input id="profileSpecies" name="species" maxlength="60" value="'+escapeHTML(p.species||"")+'"><label for="profilePronouns">Pronouns</label><input id="profilePronouns" name="pronouns" maxlength="40" value="'+escapeHTML(p.pronouns||"")+'"><label for="profileLocation">Location (optional)</label><input id="profileLocation" name="location" maxlength="80" value="'+escapeHTML(p.location||"")+'"><label for="profileWebsite">Website (HTTPS)</label><input id="profileWebsite" name="website" type="url" maxlength="200" placeholder="https://" value="'+escapeHTML(p.website||"")+'"><p><button class="primary" type="submit">Save profile</button></p></form></section>';
  }catch(err){c.innerHTML='<section class="panel empty"><p>'+escapeHTML(err.message)+'</p><button class="plain" data-action="retry-profile">Try again</button></section>';}
}
async function renderFriends(c){
  if(!user){c.innerHTML='<section class="panel empty"><h2>Find your pack</h2><p>Sign in to manage friend requests.</p><button class="primary" data-action="open-auth">Sign in</button></section>';return;}
  c.innerHTML='<section class="panel empty">Loading your pack…</section>';
  try{
    const data=await api("/api/friends");
    c.innerHTML='<div class="page-title"><h1>Your pack</h1><span class="muted">Friends & requests</span></div><section class="panel"><h3>＋ Add a friend</h3><form id="friendAdd"><input name="handle" maxlength="24" placeholder="Their Fuzzd handle" required><button class="primary" type="submit">Send request</button></form></section><section class="panel"><h3>Incoming requests ('+data.incoming.length+')</h3>'+(data.incoming.length?data.incoming.map(x=>'<div class="row"><div class="grow"><b>@'+escapeHTML(x.handle)+'</b><div class="muted">'+escapeHTML(x.displayName)+'</div></div><button class="primary" data-action="friend-request" data-request="'+x.id+'" data-choice="accept">Accept</button><button class="plain" data-action="friend-request" data-request="'+x.id+'" data-choice="decline">Decline</button></div>').join(""):'<p class="muted">No incoming requests.</p>')+'</section><section class="panel"><h3>Friends ('+data.friends.length+')</h3>'+(data.friends.length?data.friends.map(x=>'<div class="row"><div class="grow"><b>'+escapeHTML(x.displayName)+'</b><div class="muted">@'+escapeHTML(x.handle)+'</div></div><button class="plain" data-action="message-user" data-user="'+escapeHTML(x.handle)+'">Message</button></div>').join(""):'<p class="muted">Your pack is waiting to grow.</p>')+'</section>';
  }catch(err){c.innerHTML='<section class="panel empty"><p>'+escapeHTML(err.message)+'</p></section>';}
}
async function renderMessages(c){
  if(!user){c.innerHTML='<section class="panel empty"><h2>Your conversations</h2><p>Sign in to message your friends.</p><button class="primary" data-action="open-auth">Sign in</button></section>';return;}
  if(!selectedConversation){c.innerHTML='<div class="page-title"><h1>Messages</h1></div><section class="panel"><h3>Open a conversation</h3><form id="openConversation"><input name="handle" maxlength="24" placeholder="Friend handle" required><button class="primary" type="submit">Open</button></form><p class="muted">You can message accepted friends only.</p></section>';return;}
  c.innerHTML='<section class="panel empty">Loading conversation…</section>';
  try{
    const data=await api("/api/messages/"+encodeURIComponent(selectedConversation));
    c.innerHTML='<div class="page-title"><h1>Messages</h1><button class="plain" data-action="back-messages">← All messages</button></div><section class="panel"><h3>@'+escapeHTML(data.conversation.handle)+'</h3><div class="message-list">'+(data.messages.length?data.messages.map(m=>'<p><b>'+(m.senderId===user.id?'You':'@'+escapeHTML(m.senderHandle))+'</b> '+escapeHTML(m.body)+'</p>').join(""):'<p class="muted">Say hello to your friend.</p>')+'</div><form id="sendMessage"><textarea name="body" maxlength="2000" placeholder="Write a message…" required></textarea><button class="primary" type="submit">Send</button></form></section>';
  }catch(err){c.innerHTML='<section class="panel empty"><p>'+escapeHTML(err.message)+'</p><button class="plain" data-action="back-messages">Choose another conversation</button></section>';}
}



async function renderGroups(c){
  c.innerHTML='<section class="panel empty">Loading communities…</section>';
  try{
    const data=await api("/api/groups");
    c.innerHTML='<div class="page-title"><h1>Communities</h1><span class="muted">'+data.groups.length+' communities</span></div>'+
      (user?'<section class="panel"><h3>＋ Create a community</h3><form id="groupCreate"><input name="name" maxlength="50" minlength="3" placeholder="Community name" required><textarea name="description" maxlength="300" placeholder="What is this community about?"></textarea><button class="primary" type="submit">Create community</button></form></section>':'<section class="panel"><p>Sign in to create or join communities.</p><button class="primary" data-action="open-auth">Sign in</button></section>')+
      (data.groups.length?data.groups.map(g=>'<section class="panel"><div class="row"><div class="grow"><h3>'+escapeHTML(g.name)+'</h3><p>'+escapeHTML(g.description||"A new place to find your pack.")+'</p><small class="muted">Created by @'+escapeHTML(g.ownerHandle)+' · '+g.memberCount+' members</small></div></div><p><button class="primary" data-action="group-open" data-group="'+g.id+'">Open community</button>'+(user&&!g.isMember?' <button class="plain" data-action="group-join" data-group="'+g.id+'">Join</button>':'')+'</p></section>').join(""):'<section class="panel empty"><h3>No communities yet</h3><p>Create the first one for your interests.</p></section>');
  }catch(err){c.innerHTML='<section class="panel empty"><p>'+escapeHTML(err.message)+'</p></section>';}
}
async function renderGroup(c,id){
  c.innerHTML='<section class="panel empty">Loading community…</section>';
  try{
    const data=await api("/api/groups/"+encodeURIComponent(id)),g=data.group;
    c.innerHTML='<div class="page-title"><button class="plain" data-action="groups-back">← Communities</button><span class="muted">'+g.memberCount+' members</span></div>'+
      '<section class="panel"><h1>'+escapeHTML(g.name)+'</h1><p>'+escapeHTML(g.description||"A place for the pack.")+'</p><small class="muted">Created by @'+escapeHTML(g.ownerHandle)+'</small>'+(user&&!g.isMember?'<p><button class="primary" data-action="group-join" data-group="'+g.id+'">Join community</button></p>':'')+'</section>'+
      (g.isMember?'<section class="panel"><h3>Share with this community</h3><form id="groupPost"><textarea name="body" maxlength="2000" placeholder="Share something with the group…" required></textarea><button class="primary" type="submit">Post</button></form></section>':'<section class="panel"><p>Join this community to publish posts.</p></section>')+
      (data.posts.length?data.posts.map(p=>'<article class="post"><div class="posthead"><div class="avatar">'+avatarFor(p.handle)+'</div><div><b>'+escapeHTML(p.displayName)+'</b><div class="muted">@'+escapeHTML(p.handle)+' · '+escapeHTML(p.createdAt)+'</div></div></div><div class="postbody"><p>'+escapeHTML(p.body).replace(/\n/g,"<br>")+'</p></div></article>').join(""):'<section class="panel empty"><p>No posts yet. Start the conversation!</p></section>');
  }catch(err){c.innerHTML='<section class="panel empty"><p>'+escapeHTML(err.message)+'</p><button class="plain" data-action="groups-back">Back to communities</button></section>';}
}

async function renderModeration(c){
  c.innerHTML='<section class="panel empty">Loading moderation queue…</section>';
  try{
    const status=new URLSearchParams({status:"pending"});
    const data=await api("/api/mod/reports?"+status.toString());
    c.innerHTML='<div class="page-title"><h1>🛡 Moderation queue</h1><span class="muted">'+data.reports.length+' pending reports</span></div><section class="panel"><label for="reportFilter">Filter reports</label><select id="reportFilter"><option value="pending">Pending</option><option value="reviewing">Reviewing</option><option value="resolved">Resolved</option><option value="dismissed">Dismissed</option><option value="all">All reports</option></select></section><div id="reportQueue">'+(data.reports.length?data.reports.map(reportCard).join(""):'<section class="panel empty"><h3>All clear!</h3><p>No reports in this queue.</p></section>')+'</div>';
    $("#reportFilter").addEventListener("change",async e=>{try{const next=await api("/api/mod/reports?status="+encodeURIComponent(e.target.value));$("#reportQueue").innerHTML=next.reports.length?next.reports.map(reportCard).join(""):'<section class="panel empty"><h3>No reports</h3></section>';}catch(err){toast(err.message);}});
  }catch(err){c.innerHTML='<section class="panel empty"><h2>Moderation unavailable</h2><p>'+escapeHTML(err.message)+'</p></section>';}
}
function reportCard(r){
  return '<section class="panel"><div class="row"><div class="grow"><b>Report #'+r.id+' · '+escapeHTML(r.reason)+'</b><div class="muted">Reported @'+escapeHTML(r.reportedHandle)+' by @'+escapeHTML(r.reporterHandle)+' · '+escapeHTML(r.createdAt)+'</div></div><span class="muted">'+escapeHTML(r.status)+'</span></div><p>'+escapeHTML(r.details||"No additional details provided.")+'</p><div class="row"><button class="plain" data-action="report-status" data-id="'+r.id+'" data-status="reviewing">Mark reviewing</button><button class="primary" data-action="report-status" data-id="'+r.id+'" data-status="resolved">Resolve</button><button class="plain" data-action="report-status" data-id="'+r.id+'" data-status="dismissed">Dismiss</button></div></section>';
}
function renderSettings(c){c.innerHTML='<div class="page-title"><h1>Make Fuzzd yours</h1></div><section class="panel"><h3>🎨 Appearance</h3><div class="settings"><div class="setting"><label for="theme">Color theme</label><select id="theme"><option value="dark">Midnight dark</option><option value="light">Cloud light</option></select></div><div class="setting"><label for="accent">Accent color</label><input type="color" id="accent"></div><div class="setting"><label for="accent2">Secondary accent</label><input type="color" id="accent2"></div><div class="setting"><label for="density">Layout density</label><select id="density"><option value="cozy">Cozy</option><option value="compact">Compact</option></select></div><div class="setting"><label for="radius">Corner radius</label><select id="radius"><option value="12">Tight</option><option value="18">Soft</option><option value="28">Extra round</option></select></div></div><p><button class="primary" id="savePrefs">Save appearance</button> <button class="plain" id="resetPrefs">Reset</button></p></section><section class="panel"><h3>🛡 Privacy & safety</h3><p class="muted">Report accounts from the ••• menu on posts. Reports are queued for moderator review.</p></section>';$("#theme").value=prefs.theme||"dark";$("#accent").value=prefs.accent||"#b58cff";$("#accent2").value=prefs.accent2||"#ff8fc7";$("#density").value=prefs.density||"cozy";$("#radius").value=String(prefs.radius||18);$("#savePrefs").onclick=()=>{prefs={theme:$("#theme").value,accent:$("#accent").value,accent2:$("#accent2").value,density:$("#density").value,radius:$("#radius").value};localStorage.setItem("fuzzd-prefs",JSON.stringify(prefs));apply();toast("Your den, your rules — saved!");};$("#resetPrefs").onclick=()=>{prefs={};localStorage.removeItem("fuzzd-prefs");apply();render();};}
async function refreshFeed(){try{const r=await api("/api/posts");posts=r.posts.length?r.posts:[];}catch{posts=[...demoPosts];}try{stories=(await api("/api/stories")).stories||[];}catch{stories=[];}if(active==="home")render();}
function updateAccount(){ $("#account").textContent=user?"@"+user.handle+" · Sign out":"Sign in";}
function openAuth(){authMode="login";renderAuth();$("#authDialog").showModal();}
function renderAuth(){const reg=authMode==="register";$("#authTitle").textContent=reg?"Join the pack":"Welcome to Fuzzd";$("#authDescription").textContent=reg?"Create your own corner of the den.":"Sign in to find your pack.";$("#loginField").hidden=reg;$("#authLogin").required=!reg;$("#registerFields").hidden=!reg;$("#authHandle").required=reg;$("#authEmail").required=reg;$("#authPassword").autocomplete=reg?"new-password":"current-password";$("#passwordHint").textContent=reg?"Use at least 12 characters.":"Use your Fuzzd password.";$("#switchAuth").textContent=reg?"I have an account":"Create account";$("#authSubmit").textContent=reg?"Create account":"Sign in";$("#authLogin").value="";$("#authPassword").value="";}
$("#nav").addEventListener("click",e=>{const b=e.target.closest("[data-page]");if(b)go(b.dataset.page);});$(".mobile").addEventListener("click",e=>{if(e.target.dataset.go)go(e.target.dataset.go);});
$("#account").addEventListener("click",async()=>{if(!user)return openAuth();try{await api("/api/auth/logout",{method:"POST"});user=null;selectedConversation="";updateAccount();await refreshModeratorNav();if(["profile","friends","messages","moderation"].includes(active))go("home");toast("Signed out.");}catch(e){toast(e.message);}});
$("#switchAuth").addEventListener("click",()=>{authMode=authMode==="login"?"register":"login";renderAuth();});
$("#authForm").addEventListener("submit",async e=>{e.preventDefault();const reg=authMode==="register",payload=reg?{handle:$("#authHandle").value,email:$("#authEmail").value,displayName:$("#authDisplayName").value,password:$("#authPassword").value}:{login:$("#authLogin").value,password:$("#authPassword").value};try{const r=await api(reg?"/api/auth/register":"/api/auth/login",{method:"POST",body:JSON.stringify(payload)});user=r.user;updateAccount();await refreshModeratorNav();$("#authDialog").close();await refreshFeed();toast("Welcome to the pack, "+user.displayName+"!");if(["profile","friends","messages"].includes(active))render();}catch(err){toast(err.message);}});
$("#newPost").addEventListener("click",()=>user?$("#dialog").showModal():openAuth());$("#mobilePost").addEventListener("click",()=>user?$("#dialog").showModal():openAuth());
$("#postForm").addEventListener("submit",async e=>{e.preventDefault();if(!user)return openAuth();const body=[$("#caption").value.trim(),$("#art").value.trim()].filter(Boolean).join("\n\n"),file=$("#mediaFile").files[0];if(!body&&!file)return toast("Add text or attach media first.");try{let mediaKey="";if(file&&!PREVIEW_MODE){const formData=new FormData();formData.set("file",file);const response=await fetch("/api/media",{method:"POST",credentials:"same-origin",body:formData});const uploaded=await response.json().catch(()=>({}));if(!response.ok)throw new Error(uploaded.error||"Upload failed.");mediaKey=uploaded.mediaKey;}else if(file&&PREVIEW_MODE){toast("Media uploads need the live backend; sharing the text preview instead.");}await api("/api/posts",{method:"POST",body:JSON.stringify({body,mediaKey})});$("#dialog").close();$("#postForm").reset();await refreshFeed();go("home");toast("Your post is in the den!");}catch(err){toast(err.message);}});
$("#content").addEventListener("click",async e=>{const b=e.target.closest("[data-action]");if(!b)return;const a=b.dataset.action;if(a==="story-create"){if(!user)return openAuth();const body=prompt("Share a short story (up to 280 characters):");if(!body||!body.trim())return;try{await api("/api/stories",{method:"POST",body:JSON.stringify({body})});await refreshFeed();toast("Your story is live for 24 hours!");}catch(err){toast(err.message);}}else if(a==="story-open"){const story=stories.find(x=>String(x.id)===b.dataset.story);if(story)alert("@"+story.handle+"\n\n"+story.body);}else if(a==="report"){if(!user)return openAuth();const reason=prompt("Report @"+b.dataset.user+" for: harassment, hate, spam, impersonation, inappropriate content, or other");if(!reason)return;const details=prompt("Add context for moderators (optional):")||"";try{await api("/api/reports",{method:"POST",body:JSON.stringify({reportedHandle:b.dataset.user,reason,details})});toast("Report submitted.");}catch(err){toast(err.message);}}else if(a==="like"){if(!user)return openAuth();try{await api("/api/posts/"+encodeURIComponent(b.dataset.post)+"/likes",{method:"POST"});await refreshFeed();}catch(err){toast(err.message);}}else if(a==="comments"){const id=String(b.dataset.post);if(!openComments.has(id)){openComments.add(id);try{commentCache.set(id,(await api("/api/posts/"+encodeURIComponent(id)+"/comments")).comments);}catch(err){toast(err.message);}}else openComments.delete(id);render();}else if(a==="share")toast("Sharing links are coming soon.");else if(a==="save")toast("Saved posts are coming soon.");else if(a==="open-auth")openAuth();else if(a==="message-user"){selectedConversation=b.dataset.user;go("messages");}else if(a==="back-messages"){selectedConversation="";renderMessages($("#content"));}else if(a==="retry-profile")renderProfile($("#content"));else if(a==="friend-request"){try{await api("/api/friends/requests/"+encodeURIComponent(b.dataset.request),{method:"POST",body:JSON.stringify({action:b.dataset.choice})});toast(b.dataset.choice==="accept"?"Friend request accepted.":"Request declined.");renderFriends($("#content"));}catch(err){toast(err.message);}}else if(a==="report-status"){try{await api("/api/mod/reports/"+encodeURIComponent(b.dataset.id),{method:"PATCH",body:JSON.stringify({status:b.dataset.status})});toast("Report updated.");renderModeration($("#content"));}catch(err){toast(err.message);}}else if(a==="group-open"){selectedGroupId=b.dataset.group;renderGroup($("#content"),selectedGroupId);}else if(a==="groups-back"){selectedGroupId="";renderGroups($("#content"));}else if(a==="group-join"){try{await api("/api/groups/"+encodeURIComponent(b.dataset.group)+"/join",{method:"POST",body:"{}"});selectedGroupId=b.dataset.group;toast("You joined the community!");await renderGroup($("#content"),selectedGroupId);}catch(err){toast(err.message);}}});
$("#content").addEventListener("submit",async e=>{
  const profile=e.target.closest("#profileEdit");
  const friend=e.target.closest("#friendAdd");
  const open=e.target.closest("#openConversation");
  const send=e.target.closest("#sendMessage");
  const comment=e.target.closest("form[data-post-comment]");
  const groupCreate=e.target.closest("#groupCreate");
  const groupPost=e.target.closest("#groupPost");
  if(!profile&&!friend&&!open&&!send&&!comment&&!groupCreate&&!groupPost)return;
  e.preventDefault();
  if(!user)return openAuth();
  try{
    if(groupCreate){
      const values=Object.fromEntries(new FormData(groupCreate).entries());
      const result=await api("/api/groups",{method:"POST",body:JSON.stringify(values)});
      selectedGroupId=String(result.group.id);toast("Community created!");await renderGroup($("#content"),selectedGroupId);
    }else if(groupPost){
      const body=groupPost.elements.body.value.trim();if(!body)return;
      await api("/api/groups/"+encodeURIComponent(selectedGroupId)+"/posts",{method:"POST",body:JSON.stringify({body})});
      toast("Posted to your community.");await renderGroup($("#content"),selectedGroupId);
    }else if(profile){
      const values=Object.fromEntries(new FormData(profile).entries());
      await api("/api/profile",{method:"PUT",body:JSON.stringify(values)});
      toast("Profile saved.");await renderProfile($("#content"));
    }else if(friend){
      const handle=friend.elements.handle.value.trim().replace(/^@/,"");
      await api("/api/friends/"+encodeURIComponent(handle),{method:"POST",body:"{}"});
      toast("Friend request sent.");await renderFriends($("#content"));
    }else if(open){
      selectedConversation=open.elements.handle.value.trim().replace(/^@/,"");
      await renderMessages($("#content"));
    }else if(send){
      const body=send.elements.body.value.trim();if(!body)return;
      await api("/api/messages/"+encodeURIComponent(selectedConversation),{method:"POST",body:JSON.stringify({body})});
      await renderMessages($("#content"));
    }else if(comment){
      const id=comment.dataset.postComment,body=comment.elements.body.value.trim();if(!body)return;
      await api("/api/posts/"+encodeURIComponent(id)+"/comments",{method:"POST",body:JSON.stringify({body})});
      commentCache.set(String(id),(await api("/api/posts/"+encodeURIComponent(id)+"/comments")).comments);
      await refreshFeed();render();
    }
  }catch(err){toast(err.message);}
});
document.querySelectorAll('[data-action="close-post"]').forEach(b=>b.addEventListener("click",()=>$("#dialog").close()));document.querySelectorAll('[data-action="close-auth"]').forEach(b=>b.addEventListener("click",()=>$("#authDialog").close()));
$("#search").addEventListener("keydown",e=>{if(e.key==="Enter"){go("explore");toast("Search is not connected yet.");}});
async function refreshModeratorNav(){const nav=$("#moderationNav");if(!nav)return;nav.hidden=true;if(!user)return;try{const result=await api("/api/mod/me");nav.hidden=!result.isModerator;}catch{nav.hidden=true;}}
async function boot(){apply();try{user=(await api("/api/auth/me")).user;}catch{user=null;}updateAccount();await refreshModeratorNav();await refreshFeed();render();}
boot();
