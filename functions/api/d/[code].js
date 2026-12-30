export async function onRequestGet(context) {
  const { params, env, request } = context;
  const code = String(params.code || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const url = new URL(request.url);
  const origin = url.origin;

  const rawData = code ? await env.GOFILE_KV.get(`folder:${code}`) : null;
  const entry = rawData ? JSON.parse(rawData) : null;

  const folderTitle = entry?.title || 'root Gofile';
  const metaDescription = 'permanen file video';
  const pageUrl = `${origin}/d/${encodeURIComponent(code)}`;
  const ogImage = `${origin}/assets/logo-small-og.png`;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[m]));

  const payloadJson = JSON.stringify({
    found: Boolean(entry),
    code,
    title: folderTitle,
    created_at: entry?.created_at || '',
    files: entry?.files || []
  }).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="id" class="h-full">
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
  <meta property="og:image:width" content="300" />
  <meta property="og:image:height" content="300" />
  <meta property="og:image:alt" content="Gofile logo" />

  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${esc(folderTitle)}" />
  <meta name="twitter:description" content="${esc(metaDescription)}" />
  <meta name="twitter:image" content="${esc(ogImage)}" />

  <link rel="icon" type="image/png" href="/assets/logo-small-og.png" />
  <script src="https://tailwindcss.com"></script>
</head>
<body class="min-h-screen bg-[#0f172a] text-slate-200 antialiased flex flex-col">
  <header class="border-b border-slate-800 px-3 sm:px-6 py-2 bg-[#0f172a]/95 backdrop-blur sticky top-0 z-30">
    <div class="max-w-6xl mx-auto flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
      <span class="font-bold text-xl text-blue-400 shrink-0">Gofile</span>
      <div id="ad-slot" class="w-full sm:w-auto max-w-[728px] min-h-[90px] flex items-center justify-center sm:justify-end overflow-x-auto"></div>
    </div>
  </header>

  <main id="app" class="flex-1 w-full max-w-2xl mx-auto px-4 py-6 pb-16 space-y-5">
    <div class="flex-1 flex items-center justify-center p-6">
      <div class="h-10 w-10 animate-spin rounded-full border-2 border-slate-700 border-t-blue-400" role="status" aria-label="Loading"></div>
    </div>
  </main>

  <script>
    const data = ${payloadJson};
    const app = document.getElementById('app');
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[m]));

    if (!data.found) {
      app.innerHTML = \`
        <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-8 text-center space-y-2">
          <h1 class="text-2xl font-bold">Folder tidak ditemukan</h1>
          <p class="text-sm text-slate-400">Kode folder <code class="text-slate-200">\${esc(data.code)}</code> tidak ada atau sudah dihapus.</p>
        </div>\`;
    } else {
      const cards = (data.files || []).map(f => {
        let media = '';
        if (f.is_video) {
          media = \`
            <div class="bg-black rounded-xl overflow-hidden flex items-center justify-center">
              <video controls playsinline preload="metadata" poster="/assets/logo-small-og.png" class="w-full max-h-[460px] object-contain bg-black">
                <source src="\${esc(f.url)}" type="\${esc(f.mime)}">
              </video>
            </div>\`;
        } else if (f.is_image) {
          media = \`
            <div class="bg-black rounded-xl overflow-hidden flex items-center justify-center">
              <img src="\${esc(f.url)}" alt="\${esc(f.name)}" class="w-full max-h-[460px] object-contain" loading="lazy" />
            </div>\`;
        }

        return \`
          <article class="bg-slate-900/85 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h2 class="font-semibold text-base sm:text-lg text-white truncate">\${esc(f.name)}</h2>
                <p class="text-xs sm:text-sm text-slate-400">\${esc(f.size_label)} &bull; \${esc(f.mime)}</p>
              </div>
              <a href="\${esc(f.url)}" target="_blank" download="\${esc(f.name)}" class="shrink-0 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-4 py-2 rounded-xl transition">
                Download
              </a>
            </div>
            \${media}
          </article>\`;
      }).join('');

      app.innerHTML = \`
        <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 sm:p-5">
          <h1 class="text-xl sm:text-2xl font-bold">\${esc(data.title)}</h1>
          <p class="text-xs sm:text-sm text-slate-400 mt-0.5">
            /d/\${esc(data.code)} &bull; \${(data.files || []).length} file\${data.created_at ? ' &bull; ' + esc(data.created_at) : ''}
          </p>
        </div>
        <div class="space-y-4">\${cards}</div>\`;
    }

    const adSlot = document.getElementById('ad-slot');
    if (adSlot) {
      window.atOptions = {
        key: '64e783bd557c30cbf66293b5c5fda05f',
        format: 'iframe',
        height: 90,
        width: 728,
        params: {}
      };
      const adScript = document.createElement('script');
      adScript.async = true;
      adScript.setAttribute('data-cfasync', 'false');
      adScript.src = 'https://bancadeltempoidea.org';
      adSlot.appendChild(adScript);
    }

    window._Hasync = window._Hasync || [];
    window._Hasync.push(['Histats.start', '1,4971849,4,0,0,0,00010000']);
    window._Hasync.push(['Histats.fasi', '1']);
    window._Hasync.push(['Histats.track_hits', '']);
    const hs = document.createElement('script');
    hs.type = 'text/javascript';
    hs.async = true;
    hs.src = 'https://histats.com';
    (document.head || document.body).appendChild(hs);
  </script>
  <noscript><a href="/" target="_blank"><img src="https://histats.com" alt="histats" border="0"></a></noscript>
</body>
</html>`;

  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}
