function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function encodeKeyPath(key) {
  return String(key || '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

function extractCleanKey(rawUrl) {
  if (!rawUrl) return '';
  const str = String(rawUrl).trim();
  if (/^https?:\/\//i.test(str)) {
    try {
      const parsed = new URL(str);
      return decodeURIComponent(parsed.pathname)
        .replace(/^\/?file\//i, '')
        .replace(/^\/+/, '')
        .split('?')[0];
    } catch {
      return '';
    }
  }
  return decodeURIComponent(str)
    .replace(/^\/?file\//i, '')
    .replace(/^\/+/, '')
    .split('?')[0];
}

export async function onRequestGet(context) {
  const { params, env, request, waitUntil } = context;
  const code = String(params.code || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const url = new URL(request.url);
  const origin = url.origin;
  const bypassCache = url.searchParams.get('nocache') === '1';

  if (!code) {
    return new Response('Invalid code', { status: 400 });
  }

  const cacheKey = new Request(`${origin}/d/${encodeURIComponent(code)}`, { method: 'GET' });
  const cache = caches.default;
  if (!bypassCache && cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    } catch {
      // Abaikan error cache API
    }
  }

  const kv = env?.GOFILE_KV;
  let rawData = null;
  if (kv && typeof kv.get === 'function') {
    rawData = await kv.get(`folder:${code}`);
    if (!rawData) rawData = await kv.get(`d:${code}`);
    if (!rawData) rawData = await kv.get(code);
  }

  let entry = null;
  if (rawData) {
    try {
      entry = JSON.parse(rawData);
    } catch {
      entry = null;
    }
  }

  const folderTitle = entry?.title || 'root Gofile';
  const metaDescription = 'permanen file video';
  const pageUrl = `${origin}/d/${encodeURIComponent(code)}`;
  const ogImage = `${origin}/assets/logo-small-og.png`;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[m]));

  const normalizedFiles = (entry?.files || []).map((f) => {
    const rawSource = f?.key || f?.path || f?.url || '';
    const cleanKey = extractCleanKey(rawSource);
    const fileUrl = cleanKey
      ? `${origin}/file/${encodeKeyPath(cleanKey)}`
      : String(f?.url || '');

    const cleanThumbKey = f?.thumb ? extractCleanKey(f.thumb) : '';
    const thumbUrl = cleanThumbKey
      ? `${origin}/file/${encodeKeyPath(cleanThumbKey)}`
      : '';

    return {
      ...f,
      url: fileUrl,
      downloadUrl: fileUrl
        ? `${fileUrl}${fileUrl.includes('?') ? '&' : '?'}download=1`
        : '',
      thumb: thumbUrl
    };
  });

  const payloadJson = JSON.stringify({
    found: Boolean(entry),
    code,
    title: folderTitle,
    created_at: entry?.created_at || '',
    files: normalizedFiles
  }).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(folderTitle)}</title>
  <meta name="description" content="${esc(metaDescription)}" />
  <meta name="robots" content="index, follow" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#162036" />

  <link rel="canonical" href="${esc(pageUrl)}" />

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${esc(url.host)}" />
  <meta property="og:url" content="${esc(pageUrl)}" />
  <meta property="og:title" content="${esc(folderTitle)}" />
  <meta property="og:description" content="${esc(metaDescription)}" />
  <meta property="og:image" content="${esc(ogImage)}" />
  <meta property="og:image:secure_url" content="${esc(ogImage)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="300" />
  <meta property="og:image:height" content="300" />

  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${esc(folderTitle)}" />
  <meta name="twitter:description" content="${esc(metaDescription)}" />
  <meta name="twitter:image" content="${esc(ogImage)}" />

  <link rel="icon" type="image/png" href="/assets/logo-small-og.png" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; min-height: 100vh; display: flex; flex-direction: column; }
    header { border-bottom: 1px solid #1e293b; padding: 10px 16px; background: #0f172a; position: sticky; top: 0; z-index: 30; }
    .nav { max-width: 1100px; margin: 0 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .brand { font-weight: 700; font-size: 20px; color: #60a5fa; flex-shrink: 0; }
    #ad-slot { width: 100%; max-width: 728px; min-height: 90px; display: flex; align-items: center; justify-content: center; overflow-x: auto; }
    main { flex: 1; width: 100%; max-width: 680px; margin: 0 auto; padding: 24px 16px 64px; display: flex; flex-direction: column; gap: 18px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
    .center-box { text-align: center; padding: 36px 20px; }
    h1 { font-size: 21px; font-weight: 700; color: #fff; }
    h2 { font-size: 16px; font-weight: 600; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 12px; color: #94a3b8; margin-top: 3px; }
    .file-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .file-info { min-width: 0; flex: 1; }
    .btn-dl { flex-shrink: 0; background: #059669; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; padding: 8px 16px; border-radius: 10px; }
    .media-wrap { background: #000; border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; }
    video, img.preview { width: 100%; max-height: 460px; object-fit: contain; background: #000; display: block; }
    .vid-fallback { display: none; width: 100%; padding: 14px 16px; text-align: center; font-size: 13px; color: #cbd5e1; background: #111827; border-top: 1px solid #1f2937; }
    .vid-fallback a { color: #34d399; font-weight: 600; text-decoration: underline; }
  </style>
</head>
<body>
  <header>
    <div class="nav">
      <span class="brand">Gofile</span>
      <div id="ad-slot"></div>
    </div>
  </header>
  <main id="app"></main>
  <script>
    const data = ${payloadJson};
    const app = document.getElementById('app');
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;' }[m]));

    if (!data.found) {
      app.innerHTML = \`<div class="card center-box"><h1>Folder tidak ditemukan</h1><p class="meta">Kode folder <code>\${esc(data.code)}</code> tidak ada.</p></div>\`;
    } else {
      const cards = (data.files || []).map((f, idx) => {
        let media = '';
        const mime = f.mime || (/\\.mov$/i.test(f.name || '') ? 'video/quicktime' : 'video/mp4');
        if (f.is_video || /\\.(mp4|mov|webm|m4v)$/i.test(f.name || '')) {
          const posterAttr = f.thumb ? \`poster="\${esc(f.thumb)}"\` : '';
          media = \`<div class="media-wrap">
            <video id="vid-\${idx}" controls playsinline preload="auto" \${posterAttr}>
              <source src="\${esc(f.url)}">
            </video>
            <div id="vid-err-\${idx}" class="vid-fallback">
              Codec video ini tidak didukung untuk diputar langsung di browser. <a href="\${esc(f.downloadUrl || f.url)}" download="\${esc(f.name)}">Download file</a> untuk memutarnya.
            </div>
          </div>\`;
        } else if (f.is_image || /\\.(jpe?g|png|webp|gif)$/i.test(f.name || '')) {
          media = \`<div class="media-wrap"><img class="preview" src="\${esc(f.url)}" alt="\${esc(f.name)}" loading="lazy" /></div>\`;
        }
        return \`<article class="card">
          <div class="file-head">
            <div class="file-info"><h2>\${esc(f.name)}</h2><p class="meta">\${esc(f.size_label || '')} &bull; \${esc(mime)}</p></div>
            <a href="\${esc(f.downloadUrl || f.url)}" target="_blank" download="\${esc(f.name)}" class="btn-dl">Download</a>
          </div>\${media}
        </article>\`;
      }).join('');

      app.innerHTML = \`<div class="card"><div><h1>\${esc(data.title)}</h1><p class="meta">/d/\${esc(data.code)} &bull; \${(data.files || []).length} file\${data.created_at ? ' &bull; ' + esc(data.created_at) : ''}</p></div></div>\${cards}\`;

      (data.files || []).forEach((f, idx) => {
        const vid = document.getElementById('vid-' + idx);
        const errBox = document.getElementById('vid-err-' + idx);
        if (!vid) return;

        const showFallback = () => {
          if (errBox) errBox.style.display = 'block';
        };

        let nudged = false;
        vid.addEventListener('loadedmetadata', () => {
          if (nudged || !isFinite(vid.duration) || vid.duration <= 0.2) return;
          if (vid.readyState < 2) {
            nudged = true;
            try { vid.currentTime = Math.min(0.1, vid.duration / 2); } catch {}
          }
        }, { once: true });

        vid.addEventListener('error', showFallback, true);
        const src = vid.querySelector('source');
        if (src) src.addEventListener('error', showFallback, true);
      });
    }

    const adSlot = document.getElementById('ad-slot');
    if (adSlot) {
      window.atOptions = { key: '64e783bd557c30cbf66293b5c5fda05f', format: 'iframe', height: 90, width: 728, params: {} };
      const adScript = document.createElement('script');
      adScript.async = true;
      adScript.setAttribute('data-cfasync', 'false');
      adScript.src = 'https://bancadeltempoidea.org/22/64e783bd557c30cbf66293b5c5fda05f';
      adSlot.appendChild(adScript);
    }

    var _Hasync = _Hasync || [];
    _Hasync.push(['Histats.start', '1,4971849,4,0,0,0,00010000']);
    _Hasync.push(['Histats.fasi', '1']);
    _Hasync.push(['Histats.track_hits', '']);
    (function() {
      var hs = document.createElement('script'); hs.type = 'text/javascript'; hs.async = true;
      hs.src = '//s10.histats.com/js15_as.js';
      (document.head || document.body).appendChild(hs);
    })();
  </script>

  <script async fetchpriority="high" data-cfasync="false" src="https://bancadeltempoidea.org/21/122b006ae61ef549a738f7e587027d5a"></script>
  <div id="container-122b006ae61ef549a738f7e587027d5a"></div>
</body>
</html>`;

  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': bypassCache
      ? 'no-store'
      : entry
        ? 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
        : 'no-store'
  };

  const response = new Response(html, {
    status: entry ? 200 : 404,
    headers
  });

  if (!bypassCache && entry && cache && typeof waitUntil === 'function') {
    waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
