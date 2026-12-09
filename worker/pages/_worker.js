// Backend do publicador (Cloudflare Worker). Guarda o client secret do app do TikTok (secret TT_CLIENT_SECRET),
// troca o código do login pelo acesso e repassa as chamadas da Content Posting API, que não aceitam o navegador
// direto. Não guarda nada: o acesso vive só na aba da pessoa, que pode sair a qualquer momento.
const API = "https://open.tiktokapis.com/v2";
const ORIGENS = ["https://maiconlourencoia.github.io", "http://localhost:8787", "http://127.0.0.1:5500"];
const MAX_VIDEO = 64 * 1024 * 1024; // um envio só (o TikTok aceita até 64 MB por parte)

function cors(req) {
  const o = req.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGENS.includes(o) ? o : ORIGENS[0],
    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (req, dados, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { "Content-Type": "application/json", ...cors(req) } });

async function tiktok(caminho, token, corpo) {
  const r = await fetch(API + caminho, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(corpo || {}),
  });
  return r.json();
}

function bearer(req) {
  const a = req.headers.get("Authorization") || "";
  return a.startsWith("Bearer ") ? a.slice(7) : "";
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === "/config") return json(req, { client_key: env.TT_CLIENT_KEY });

      if (p === "/token" && req.method === "POST") {
        const { code, redirect_uri } = await req.json();
        if (!code || !redirect_uri || !redirect_uri.startsWith("https://maiconlourencoia.github.io/"))
          return json(req, { error: "pedido inválido" }, 400);
        const r = await fetch(API + "/oauth/token/", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_key: env.TT_CLIENT_KEY, client_secret: env.TT_CLIENT_SECRET, code,
            grant_type: "authorization_code", redirect_uri,
          }),
        }).then((x) => x.json());
        if (!r.access_token) return json(req, { error: r.error_description || r.error || "falha" }, 400);
        // O refresh token não volta para o navegador: a sessão dura o acesso (24 h) e acaba ao sair.
        return json(req, { access_token: r.access_token, expires_in: r.expires_in, scope: r.scope, open_id: r.open_id });
      }

      if (p === "/revoke" && req.method === "POST") {
        const token = bearer(req);
        await fetch(API + "/oauth/revoke/", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_key: env.TT_CLIENT_KEY, client_secret: env.TT_CLIENT_SECRET, token }),
        });
        return json(req, { ok: true });
      }

      const token = bearer(req);
      if (!token) return json(req, { error: "sem acesso" }, 401);

      if (p === "/user" && req.method === "POST") {
        const r = await fetch(API + "/user/info/?fields=open_id,avatar_url,display_name", {
          headers: { Authorization: "Bearer " + token },
        }).then((x) => x.json());
        return json(req, r);
      }
      if (p === "/creator" && req.method === "POST")
        return json(req, await tiktok("/post/publish/creator_info/query/", token));

      if (p === "/videos" && req.method === "POST")
        return json(req, await tiktok("/video/list/?fields=id,title,cover_image_url,share_url,create_time,view_count,like_count", token, { max_count: 6 }));

      if (p === "/init" && req.method === "POST") {
        const { mode, post_info, video_size } = await req.json();
        if (!(video_size > 0 && video_size <= MAX_VIDEO)) return json(req, { error: "vídeo acima de 64 MB" }, 400);
        const source_info = { source: "FILE_UPLOAD", video_size, chunk_size: video_size, total_chunk_count: 1 };
        const r = mode === "inbox"
          ? await tiktok("/post/publish/inbox/video/init/", token, { source_info })
          : await tiktok("/post/publish/video/init/", token, { post_info, source_info });
        return json(req, r);
      }

      if (p === "/upload" && req.method === "PUT") {
        const destino = url.searchParams.get("u") || "";
        const host = new URL(destino).hostname;
        if (!host.endsWith(".tiktokapis.com")) return json(req, { error: "destino inválido" }, 400);
        const tam = Number(req.headers.get("Content-Length") || 0);
        if (!(tam > 0 && tam <= MAX_VIDEO)) return json(req, { error: "tamanho inválido" }, 400);
        const r = await fetch(destino, {
          method: "PUT",
          headers: { "Content-Type": req.headers.get("Content-Type") || "video/mp4",
                     "Content-Length": String(tam), "Content-Range": `bytes 0-${tam - 1}/${tam}` },
          body: req.body,
        });
        return json(req, { status: r.status }, r.ok ? 200 : 502);
      }

      if (p === "/status" && req.method === "POST") {
        const { publish_id } = await req.json();
        return json(req, await tiktok("/post/publish/status/fetch/", token, { publish_id }));
      }

      return json(req, { error: "não encontrado" }, 404);
    } catch (e) {
      return json(req, { error: String(e && e.message || e) }, 500);
    }
  },
};
