const $ = selector => document.querySelector(selector);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const demoPosts = [
  { id: "demo-1", handle: "luna.lynx", displayName: "Luna Lynx", body: "Finally finished this little moonlit forest study 🌙🌲 What do you think, pack?", createdAt: "12 min ago", demo: true },
  { id: "demo-2", handle: "byte.the.wolf", displayName: "Byte the Wolf", body: "Game night tonight? Drop your favorite co-op games below! 🎮", createdAt: "1 hr ago", demo: true }
];
let active = "home";
let user = null;
let posts = [...demoPosts];
let liked = new Set();
const commentCache = new Map();
const openComments = new Set();
let prefs = {};
let authMode = "login";

try { prefs = JSON.parse(localStorage.getItem("fuzzd-prefs") || "{}") || {}; } catch { prefs = {}; }

function toast(message) {
  $("#toast").textContent = message;
  $("#toast").style.display = "block";
  clearTimeout(window.fuzzdToastTimer);
  window.fuzzdToastTimer = setTimeout(() => { $("#toast").style.display = "none"; }, 2600);
}
async function api(route, options = {}) {
  const response = await fetch(route, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
}
function apply() {
  document.documentElement.style.setProperty("--accent", prefs.accent || "#b58cff");
  document.documentElement.style.setProperty("--accent2", prefs.accent2 || "#ff8fc7");
  document.documentElement.style.setProperty("--radius", (prefs.radius || 18) + "px");
  document.body.classList.toggle("compact", prefs.density === "compact");
  const values = prefs.theme === "light"
    ? { "--bg": "#f4f1f8", "--panel": "#fff", "--panel2": "#eee9f5", "--text": "#211b2a", "--muted": "#71697c", "--line": "#ded7e7" }
    : { "--bg": "#111019", "--panel": "#1b1a25", "--panel2": "#242231", "--text": "#f5f2fa", "--muted": "#aaa5b7", "--line": "#343140" };
  Object.entries(values).forEach(([key, value]) => document.documentElement.style.setProperty(key, value));
}
function go(page) {
  active = page;
  document.querySelectorAll("#nav button").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  render();
}
function avatarFor(handle) {
  return escapeHTML((handle || "?").slice(0, 1).toUpperCase());
}
function postCard(post, index) {
  const handle = escapeHTML(post.handle || "unknown");
  const displayName = escapeHTML(post.displayName || post.handle || "Fuzzd member");
  const body = escapeHTML(post.body || "").replace(/\n/g, "<br>");
  const id = escapeHTML(post.id);
  const likedNow = Boolean(post.likedByMe) || liked.has(String(post.id));
  const likeCount = Number(post.likeCount || 0);
  const commentCount = Number(post.commentCount || 0);
  const comments = commentCache.get(String(post.id)) || [];
  const commentsOpen = openComments.has(String(post.id));
  return `<article class="post">
    <div class="posthead"><div class="avatar">${avatarFor(post.handle)}</div><div><b>${displayName}</b><div class="muted">@${handle} · ${escapeHTML(post.createdAt || "just now")}</div></div>
      <button class="follow" type="button" data-action="report" data-user="${handle}" aria-label="Report @${handle}">•••</button>
    </div>
    <div class="postbody"><p>${body}</p><div class="postactions">
      <button type="button" data-action="like" data-post="${id}" aria-label="Like post">${likedNow ? "♥" : "♡"} ${likeCount}</button>
      <button type="button" data-action="comments" data-post="${id}" aria-label="Comments">♧ ${commentCount}</button>
      <button type="button" data-action="share" aria-label="Share post">↗</button>
      <button class="push" type="button" data-action="save" aria-label="Save post">♧</button>
    </div><section class="comments" ${commentsOpen ? "" : "hidden"}><div class="comment-list">${comments.map(comment => `<p><b>@${escapeHTML(comment.handle)}</b> ${escapeHTML(comment.body)}</p>`).join("")}</div>${user ? `<form class="comment-form" data-post-comment="${id}"><input name="body" maxlength="1000" placeholder="Add a comment…" required><button class="primary" type="submit">Send</button></form>` : `<p class="muted">Sign in to join the conversation.</p>`}</section><small class="muted">${post.demo ? "Preview post · demo content" : "Community post"}</small></div>
  </article>`;
}
function renderHome() {
  const stories = [["＋", "Your story"], ["M", "mossy"], ["K", "kiwi"], ["R", "river"], ["S", "sable"], ["P", "paws"]];
  return `<div class="stories">${stories.map(([avatar, label]) => `<div class="story"><div class="avatar">${avatar}</div>${label}</div>`).join("")}</div>` +
    (posts.length ? posts.map(postCard).join("") : '<section class="panel empty"><h2>Your den is quiet… for now.</h2><p>Be the first to share something with the pack.</p></section>');
}
function render() {
  const content = $("#content");
  if (active === "home") content.innerHTML = renderHome();
  else if (active === "explore") content.innerHTML = '<div class="page-title"><h1>Explore the den</h1><span class="muted">Discover</span></div><div class="tiles">' + ["🎨","🐺","🌌","🦊","🎮","🐾","🌿","🎧","✨"].map(item => '<div class="tile">' + item + '</div>').join("") + '</div><p class="muted">Find art, friends, makers, games, and communities.</p>';
  else if (active === "messages") content.innerHTML = '<div class="page-title"><h1>Messages</h1></div><section class="panel empty"><h2>Your conversations belong here.</h2><p>Private messaging is the next feature to build.</p></section>';
  else if (active === "groups") content.innerHTML = '<div class="page-title"><h1>Communities</h1></div>' + [["🎨","Furry Artists","Share art, WIPs and commissions"],["🎮","Cozy Gamers","Find your next co-op squad"],["🐾","Fursuit Makers","Build tips, care and craftsmanship"],["🎵","The Sound Den","Music makers and listeners"]].map(item => '<section class="panel row"><span>' + item[0] + '</span><div class="grow"><b>' + item[1] + '</b><div class="muted">' + item[2] + '</div></div><span class="muted">Coming soon</span></section>').join("");
  else if (active === "live") content.innerHTML = '<div class="page-title"><h1>Live & voice</h1></div><section class="panel"><h3>🔴 Live rooms</h3><p class="muted">Streaming will arrive after real-time infrastructure is ready.</p></section><section class="panel"><h3>🎙 Voice lounges</h3><p>Voice rooms are planned for a later release.</p></section>';
  else if (active === "music") content.innerHTML = '<div class="page-title"><h1>Music den</h1></div><section class="panel"><h3>🎧 Shared by your pack</h3><p class="muted">Music sharing integrations are planned for a later release.</p></section>';
  else if (active === "profile") content.innerHTML = user
    ? '<section class="panel profile"><div class="avatar">' + avatarFor(user.handle) + '</div><div><h1>' + escapeHTML(user.displayName) + '</h1><p class="muted">@' + escapeHTML(user.handle) + '</p><p>🌲 Welcome to your den.</p></div></section>'
    : '<section class="panel empty"><h2>Your fursona deserves a profile.</h2><p>Sign in or create an account to claim your handle.</p><button class="primary" type="button" data-action="open-auth">Get started</button></section>';
  else if (active === "settings") renderSettings(content);
}
function renderSettings(content) {
  content.innerHTML = '<div class="page-title"><h1>Make Fuzzd yours</h1></div><section class="panel"><h3>🎨 Appearance</h3><div class="settings"><div class="setting"><label for="theme">Color theme</label><select id="theme"><option value="dark">Midnight dark</option><option value="light">Cloud light</option></select></div><div class="setting"><label for="accent">Accent color</label><input type="color" id="accent"></div><div class="setting"><label for="accent2">Secondary accent</label><input type="color" id="accent2"></div><div class="setting"><label for="density">Layout density</label><select id="density"><option value="cozy">Cozy</option><option value="compact">Compact</option></select></div><div class="setting"><label for="radius">Corner radius</label><select id="radius"><option value="12">Tight</option><option value="18">Soft</option><option value="28">Extra round</option></select></div></div><p><button class="primary" id="savePrefs" type="button">Save appearance</button> <button class="plain" id="resetPrefs" type="button">Reset</button></p></section><section class="panel"><h3>🛡 Privacy & safety</h3><p class="muted">Reporting is available from the ••• menu on community posts. Reports are stored by the API for future moderator review.</p></section>';
  $("#theme").value = prefs.theme || "dark";
  $("#accent").value = prefs.accent || "#b58cff";
  $("#accent2").value = prefs.accent2 || "#ff8fc7";
  $("#density").value = prefs.density || "cozy";
  $("#radius").value = String(prefs.radius || 18);
  $("#savePrefs").onclick = () => {
    prefs = { theme: $("#theme").value, accent: $("#accent").value, accent2: $("#accent2").value, density: $("#density").value, radius: $("#radius").value };
    localStorage.setItem("fuzzd-prefs", JSON.stringify(prefs));
    apply(); toast("Your den, your rules — saved!");
  };
  $("#resetPrefs").onclick = () => { prefs = {}; localStorage.removeItem("fuzzd-prefs"); apply(); render(); };
}
async function refreshFeed() {
  try {
    const result = await api("/api/posts");
    posts = result.posts.length ? result.posts : [];
  } catch {
    posts = [...demoPosts];
  }
  if (active === "home") render();
}
function updateAccountButton() {
  $("#account").textContent = user ? "@" + user.handle + " · Sign out" : "Sign in";
}
function openAuth() {
  authMode = "login";
  renderAuthMode();
  $("#authDialog").showModal();
}
function renderAuthMode() {
  const registering = authMode === "register";
  $("#authTitle").textContent = registering ? "Join the pack" : "Welcome to Fuzzd";
  $("#authDescription").textContent = registering ? "Create your own corner of the den." : "Sign in to find your pack.";
  $("#loginField").hidden = registering;
  $("#authLogin").required = !registering;
  $("#registerFields").hidden = !registering;
  $("#authHandle").required = registering;
  $("#authEmail").required = registering;
  $("#authDisplayName").required = false;
  $("#authPassword").autocomplete = registering ? "new-password" : "current-password";
  $("#passwordHint").textContent = registering ? "Use at least 12 characters." : "Use your Fuzzd password.";
  $("#switchAuth").textContent = registering ? "I have an account" : "Create account";
  $("#authSubmit").textContent = registering ? "Create account" : "Sign in";
  $("#authLogin").placeholder = registering ? "Choose a login handle" : "Your handle or email";
  $("#authLogin").value = "";
  $("#authPassword").value = "";
}
$("#nav").addEventListener("click", event => { const button = event.target.closest("[data-page]"); if (button) go(button.dataset.page); });
$(".mobile").addEventListener("click", event => { const page = event.target.dataset.go; if (page) go(page); });
$("#account").addEventListener("click", async () => {
  if (!user) return openAuth();
  try { await api("/api/auth/logout", { method: "POST" }); user = null; updateAccountButton(); toast("Signed out."); }
  catch (error) { toast(error.message); }
});
$("#switchAuth").addEventListener("click", () => { authMode = authMode === "login" ? "register" : "login"; renderAuthMode(); });
$("#authForm").addEventListener("submit", async event => {
  event.preventDefault();
  const registering = authMode === "register";
  const payload = registering
    ? { handle: $("#authHandle").value, email: $("#authEmail").value, displayName: $("#authDisplayName").value, password: $("#authPassword").value }
    : { login: $("#authLogin").value, password: $("#authPassword").value };
  try {
    const result = await api(registering ? "/api/auth/register" : "/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
    user = result.user;
    updateAccountButton();
    $("#authDialog").close();
    await refreshFeed();
    toast("Welcome to the pack, " + user.displayName + "!");
    if (active === "profile") render();
  } catch (error) { toast(error.message); }
});
$("#newPost").addEventListener("click", () => user ? $("#dialog").showModal() : openAuth());
$("#mobilePost").addEventListener("click", () => user ? $("#dialog").showModal() : openAuth());
$("#postForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!user) return openAuth();
  const caption = $("#caption").value.trim();
  const art = $("#art").value.trim();
  const body = [caption, art].filter(Boolean).join("\n\n");
  if (!body) return toast("Add something to your post first.");
  try {
    await api("/api/posts", { method: "POST", body: JSON.stringify({ body }) });
    $("#dialog").close();
    $("#postForm").reset();
    await refreshFeed();
    go("home");
    toast("Your post is in the den!");
  } catch (error) { toast(error.message); }
});
$("#content").addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "report") {
    if (!user) return openAuth();
    const reason = prompt("Report @" + button.dataset.user + " for: harassment, hate, spam, impersonation, inappropriate content, or other");
    if (!reason) return;
    const details = prompt("Add any context for moderators (optional):") || "";
    try {
      await api("/api/reports", { method: "POST", body: JSON.stringify({ reportedHandle: button.dataset.user, reason, details }) });
      toast("Report submitted to the moderation queue.");
    } catch (error) { toast(error.message); }
  } else if (action === "like") {
    if (!user) return openAuth();
    try {
      await api(`/api/posts/${encodeURIComponent(button.dataset.post)}/likes`, { method: "POST" });
      await refreshFeed();
    } catch (error) { toast(error.message); }
  } else if (action === "comments") {
    const id = String(button.dataset.post);
    if (!openComments.has(id)) {
      openComments.add(id);
      try {
        const result = await api(`/api/posts/${encodeURIComponent(id)}/comments`);
        commentCache.set(id, result.comments);
      } catch (error) { toast(error.message); }
    } else openComments.delete(id);
    render();
  }
  else if (action === "share") toast("Post sharing links are coming soon.");
  else if (action === "save") toast("Post saving is coming soon.");
  else if (action === "open-auth") openAuth();
});
$("#content").addEventListener("submit", async event => {
  const form = event.target.closest("form[data-post-comment]");
  if (!form) return;
  event.preventDefault();
  if (!user) return openAuth();
  const postId = form.dataset.postComment;
  const input = form.elements.body;
  const body = input.value.trim();
  if (!body) return;
  try {
    await api(`/api/posts/${encodeURIComponent(postId)}/comments`, { method: "POST", body: JSON.stringify({ body }) });
    const result = await api(`/api/posts/${encodeURIComponent(postId)}/comments`);
    commentCache.set(String(postId), result.comments);
    await refreshFeed();
    render();
  } catch (error) { toast(error.message); }
});
document.querySelectorAll('[data-action="close-post"]').forEach(button => button.addEventListener("click", () => $("#dialog").close()));
document.querySelectorAll('[data-action="close-auth"]').forEach(button => button.addEventListener("click", () => $("#authDialog").close()));
$("#search").addEventListener("keydown", event => {
  if (event.key === "Enter") { go("explore"); toast("Explore search is not connected yet."); }
});

async function boot() {
  apply();
  try { user = (await api("/api/auth/me")).user; } catch { user = null; }
  updateAccountButton();
  await refreshFeed();
  render();
}
boot();
