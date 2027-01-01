export async function onRequestGet(context) {
  const { params, env, request } = context;
  const code = params.code;

  if (!code) {
    return new Response("Kode tidak valid", { status: 400 });
  }

  const cache = caches.default;
  const url = new URL(request.url);
  const bypassCache = url.searchParams.get("nocache") === "1";
  const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: "GET" });

  if (!bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  // Selaras dengan admin.js yang menyimpan ke prefix folder:${code}
  let raw = await env.GOFILE_KV.get(`folder:${code}`);
  if (!raw) {
    raw = await env.GOFILE_KV.get(`d:${code}`);
  }
  if (!raw) {
    raw = await env.GOFILE_KV.get(code);
  }
  if (!raw) {
    return new Response("File atau folder tidak ditemukan", { status: 404 });
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Response("Data metadata rusak", { status: 500 });
  }

  const origin = url.origin;
  const files = Array.isArray(data.files) ? data.files : [data];

  const getExt = (name = "") => {
    const clean = name.split("?")[0].split("#")[0];
    const parts = clean.split(".");
    return parts.length > 1 ? parts.pop().toLowerCase() : "";
  };

  const getMimeType = (name = "", fallback = "") => {
    const ext = getExt(name);
    const map = {
      mp4: "video/mp4",
      m4v: "video/mp4",
      mov: "video/quicktime",
      webm: "video/webm",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      gif: "image/gif",
    };
    return map[ext] || fallback || "application/octet-stream";
  };

  const isVideoFile = (file) => {
    const name = file.name || file.key || "";
    const mime = (file.type || file.mimeType || "").toLowerCase();
    return mime.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(name);
  };

  const isImageFile = (file) => {
    const name = file.name || file.key || "";
    const mime = (file.type || file.mimeType || "").toLowerCase();
    return mime.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(name);
  };

  const escapeHtml = (str = "") =>
    String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const title = data.title || files[0]?.name || `File ${code}`;
  const description = data.description || "Lihat dan putar file secara langsung.";
  const ogImage = data.thumbnail || `${origin}/favicon.ico`;

  const itemsHtml = files
    .map((f, idx) => {
      const name = f.name || f.key || "file";
      const key = String(f.key || "").replace(/^\/+/, "");
      const encodedKey = encodeURIComponent(key).replace(/%2F/g, "/");
      const fileUrl = `${origin}/file/${encodedKey}${bypassCache ? "?nocache=1" : ""}`;
      const downloadUrl = `${origin}/file/${encodedKey}?download=1`;
      const mime = getMimeType(name, f.type || f.mimeType);

      if (!key) {
        return `
          <div class="media-card">
            <div class="media-title">${escapeHtml(name)}</div>
            <div class="hint">Key file kosong pada metadata.</div>
          </div>
        `;
      }

      if (isVideoFile(f)) {
        return `
          <div class="media-card">
            <div class="media-title">${escapeHtml(name)}</div>
            <video controls playsinline preload="metadata" class="player" data-err-id="err-${idx}">
              <source src="${escapeHtml(fileUrl)}" type="${escapeHtml(mime)}">
              Browser tidak mendukung pemutaran video ini.
            </video>
            <div id="err-${idx}" class="hint"></div>
            <div class="actions">
              <a class="btn" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(name)}">Download Video</a>
            </div>
          </div>
        `;
      }

      if (isImageFile(f)) {
        return `
          <div class="media-card">
            <div class="media-title">${escapeHtml(name)}</div>
            <img src="${escapeHtml(fileUrl)}" alt="${escapeHtml(name)}" class="preview-img" loading="lazy" />
            <div class="actions">
              <a class="btn" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(name)}">Download Gambar</a>
            </div>
          </div>
        `;
      }

      return `
        <div class="media-card">
          <div class="media-title">${escapeHtml(name)}</div>
          <div class="actions">
            <a class="btn" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(name)}">Download File</a>
          </div>
        </div>
      `;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta property="og:type" content="website" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; padding: 16px; }
    .container { max-width: 900px; margin: 0 auto; }
    .header h1 { font-size: 1.25rem; margin: 0 0 14px; word-break: break-word; }
    .media-card { background: #1e293b; border-radius: 12px; padding: 14px; margin-bottom: 16px; }
    .media-title { font-size: 0.95rem; color: #cbd5e1; margin-bottom: 10px; word-break: break-word; }
    .player, .preview-img { width: 100%; max-height: 75vh; border-radius: 8px; background: #000; display: block; }
    .hint { font-size: 0.8rem; color: #94a3b8; margin-top: 8px; }
    .actions { margin-top: 12px; display: flex; gap: 10px; flex-wrap: wrap; }
    .btn { display: inline-block; background: #2563eb; color: #fff; text-decoration: none; padding: 10px 16px; border-radius: 8px; font-size: 0.9rem; font-weight: 600; }
    .btn:hover { background: #1d4ed8; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>${escapeHtml(title)}</h1></div>
    ${itemsHtml}
  </div>
  <script>
    document.querySelectorAll("video.player").forEach((v) => {
      v.addEventListener("error", () => {
        const el = document.getElementById(v.dataset.errId);
        if (el) {
          el.textContent = "Video gagal dimuat di browser ini (cek /file/ presigned URL/CORS atau codec .mov).";
        }
      }, true);
    });
  </script>
</body>
</html>`;

  const res = new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": bypassCache ? "no-store" : "public, max-age=60, s-maxage=300",
    },
  });

  if (!bypassCache) {
    context.waitUntil(cache.put(cacheKey, res.clone()));
  }
  return res;
}
