const MIME_MAP = {
  mp4: "video/mp4",
  webm: "video/webm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  json: "application/json; charset=utf-8",
  mp3: "audio/mpeg",
};

function guessContentType(key) {
  const ext = (key.split(".").pop() || "").toLowerCase();
  return MIME_MAP[ext] || "application/octet-stream";
}

function getBucket(env) {
  return env.MEDIA_BUCKET || env.R2_BUCKET || env.UCUZAKAL_MEDIA || env.R2 || null;
}

export async function onRequest(context) {
  const { request, env, params } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Content-Type",
      },
    });
  }

  const bucket = getBucket(env);
  if (!bucket) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "missing_binding",
        message: "يرجى ربط R2 Bucket (ucuzakal-media) باسم المتغير MEDIA_BUCKET من إعدادات Cloudflare Pages.",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const rawPath = Array.isArray(params.path) ? params.path.join("/") : String(params.path || "");
  const key = decodeURIComponent(rawPath).replace(/^\/+/, "");

  if (!key) {
    return new Response("Missing object key", { status: 400 });
  }

  // Endpoint lists all videos & covers currently stored in reels/ on R2
  if (key === "_list") {
    const listed = await bucket.list({ prefix: "reels/", limit: 200 });
    const items = (listed.objects || [])
      .map((o) => ({
        key: o.key,
        size: o.size,
        uploaded: o.uploaded,
      }))
      .sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded));
    return new Response(JSON.stringify({ ok: true, count: items.length, items }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  }

  const isJson = key.endsWith(".json");
  const cacheControl = isJson ? "no-store" : "public, max-age=86400";

  if (request.method === "HEAD") {
    const head = await bucket.head(key);
    if (!head) return new Response("Not Found", { status: 404 });
    const headers = new Headers();
    head.writeHttpMetadata(headers);
    if (!headers.get("content-type")) headers.set("content-type", guessContentType(key));
    headers.set("etag", head.httpEtag);
    headers.set("accept-ranges", "bytes");
    headers.set("content-length", String(head.size));
    headers.set("access-control-allow-origin", "*");
    headers.set("cache-control", cacheControl);
    return new Response(null, { status: 200, headers });
  }

  // Full RFC HTTP Range support (206 Partial Content) for smooth instant MP4 playback
  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const head = await bucket.head(key);
    if (!head) return new Response("Not Found", { status: 404 });
    const size = head.size;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      let start = match[1] ? parseInt(match[1], 10) : 0;
      let end = match[2] ? parseInt(match[2], 10) : size - 1;
      if (!match[1] && match[2]) {
        const suffixLen = parseInt(match[2], 10);
        start = Math.max(0, size - suffixLen);
        end = size - 1;
      }
      if (isNaN(start) || isNaN(end) || start > end || start >= size) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${size}` },
        });
      }
      end = Math.min(end, size - 1);
      const length = end - start + 1;
      const obj = await bucket.get(key, { range: { offset: start, length } });
      if (!obj) return new Response("Not Found", { status: 404 });
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      if (!headers.get("content-type")) headers.set("content-type", guessContentType(key));
      headers.set("etag", obj.httpEtag);
      headers.set("accept-ranges", "bytes");
      headers.set("content-range", `bytes ${start}-${end}/${size}`);
      headers.set("content-length", String(length));
      headers.set("access-control-allow-origin", "*");
      headers.set("cache-control", cacheControl);
      return new Response(obj.body, { status: 206, headers });
    }
  }

  const obj = await bucket.get(key);
  if (!obj) return new Response("Not Found", { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.get("content-type")) headers.set("content-type", guessContentType(key));
  headers.set("etag", obj.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("content-length", String(obj.size));
  headers.set("access-control-allow-origin", "*");
  headers.set("cache-control", cacheControl);
  return new Response(obj.body, { status: 200, headers });
}
