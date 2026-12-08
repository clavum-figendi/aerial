// Aerial relay for the web app: fetches a stream or API on the page's behalf and adds CORS headers,
// so stations that block cross-origin access (or only stream over plain http) can still be analysed.
//
// Deploy:  npx wrangler deploy proxy/cloudflare-worker.js --name aerial-relay --compatibility-date 2026-01-01
// Then paste  https://aerial-relay.<you>.workers.dev/?url=  into Aerial → Settings → Reaching stations.
// Optional: set the ALLOWED_ORIGIN variable (e.g. https://you.github.io) so only your site can use it.

const FORWARD = ['accept', 'content-type', 'icy-metadata', 'authorization', 'range'];
const RETURN = ['content-type', 'content-range', 'accept-ranges'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request, env) {
    if (env.ALLOWED_ORIGIN && request.headers.get('Origin') !== env.ALLOWED_ORIGIN) {
      return new Response('Origin not allowed', { status: 403 });
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const target = new URL(request.url).searchParams.get('url');
    if (!/^https?:\/\//i.test(target ?? '')) {
      return new Response('Usage: ?url=<encoded http(s) address>', { status: 400, headers: CORS });
    }

    const headers = new Headers({ 'User-Agent': 'Aerial-Relay/1.0' });
    for (const name of FORWARD) if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'GET' ? undefined : request.body,
      redirect: 'follow',
    });

    const out = new Headers({ ...CORS, 'Cache-Control': 'no-store' });
    for (const [name, value] of upstream.headers) {
      if (RETURN.includes(name) || name.startsWith('icy-')) out.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
