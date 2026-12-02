const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "GET" && url.pathname === "/api/health") {
        return json({ status: "ok", service: "fuzzd-worker", database: Boolean(env.DB) });
      }
      if (!env.DB) return json({ error: "Database binding is not configured." }, 503);
      return json({ error: "The Cloudflare API migration is in progress." }, 501);
    }
    return env.ASSETS.fetch(request);
  }
};
