const MIME_BY_EXT = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
};

function detectMimeType(fileName = '', fileType = '') {
  if (fileType && fileType !== 'application/octet-stream') return fileType;
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodePathKeepSlash(path) {
  return String(path || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

async function hmacSha256(key, data) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    typeof key === 'string' ? new TextEncoder().encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

async function sha256Hex(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getMissingS3Env(env) {
  const required = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'];
  return required.filter((k) => !String(env?.[k] || '').trim());
}

async function signS3Url(env, method, objectKey, expires = 3600) {
  const endpoint = new URL(String(env.S3_ENDPOINT).replace(/\/+$/, ''));
  const host = endpoint.host;
  const bucket = String(env.S3_BUCKET).trim();
  const region = String(env.S3_REGION || 'auto').trim();
  const service = 's3';

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${String(env.S3_ACCESS_KEY).trim()}/${credentialScope}`;

  const cleanKey = String(objectKey || '').replace(/^\/+/, '');
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${bucket}/${encodePathKeepSlash(cleanKey)}`;

  const entries = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', credential],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(Math.min(Math.max(Number(expires) || 3600, 60), 604800))],
    ['X-Amz-SignedHeaders', 'host']
  ];
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalQueryString = entries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    'host',
    'UNSIGNED-PAYLOAD'
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${String(env.S3_SECRET_KEY).trim()}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `${endpoint.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Password'
};

function extractPassword(request, body = null) {
  const headerPass =
    request.headers.get('x-admin-password') ||
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    '';

  return String(
    body?.password ?? body?.adminPassword ?? headerPass ?? ''
  ).trim();
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const contentType = request.headers.get('content-type') || '';

  try {
    const expectedPassword = String(env?.ADMIN_PASSWORD || '').trim();
    if (!expectedPassword) {
      return Response.json(
        { error: 'ADMIN_PASSWORD belum diatur di env' },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    // 1. Jalur Upload File Langsung via FormData (tanpa CORS S3 dari browser)
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const suppliedPassword = extractPassword(request, {
        password: formData.get('password'),
        adminPassword: formData.get('adminPassword')
      });

      if (!suppliedPassword || suppliedPassword !== expectedPassword) {
        return Response.json(
          { error: 'Password Admin salah!' },
          { status: 401, headers: CORS_HEADERS }
        );
      }

      const missingEnv = getMissingS3Env(env);
      if (missingEnv.length > 0) {
        return Response.json(
          { error: `Konfigurasi S3 belum lengkap: ${missingEnv.join(', ')}` },
          { status: 500, headers: CORS_HEADERS }
        );
      }

      const file = formData.get('file');
      const code =
        String(formData.get('code') || '')
          .replace(/[^a-zA-Z0-9_-]/g, '') ||
        Math.random().toString(36).slice(2, 8);

      if (!file || typeof file === 'string') {
        return Response.json(
          { error: 'File tidak ditemukan' },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const safeName = (file.name || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_') || 'video.mp4';
      const mimeType = detectMimeType(safeName, file.type);
      const objectKey = `${code}/${Date.now()}_${safeName}`;
      const uploadUrl = await signS3Url(env, 'PUT', objectKey, 3600);

      // Jangan set Content-Length manual saat memakai stream()
      const s3Res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType
        },
        body: file.stream()
      });

      if (!s3Res.ok) {
        const errTxt = await s3Res.text().catch(() => '');
        return Response.json(
          { error: `S3 Error (${s3Res.status}): ${errTxt || 'Upload gagal'}` },
          { status: 502, headers: CORS_HEADERS }
        );
      }

      const encodedKey = encodePathKeepSlash(objectKey);
      const publicUrl = `${url.origin}/file/${encodedKey}`;

      return Response.json(
        {
          ok: true,
          code,
          publicUrl,
          objectKey,
          mimeType,
          size: file.size
        },
        { status: 200, headers: CORS_HEADERS }
      );
    }

    // 2. Jalur Aksi JSON (save, list, rename, delete)
    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: 'Body JSON tidak valid' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const suppliedPassword = extractPassword(request, body);
    if (!suppliedPassword || suppliedPassword !== expectedPassword) {
      return Response.json(
        { error: 'Password Admin salah!' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const kv = env?.GOFILE_KV;
    if (!kv) {
      return Response.json(
        { error: 'Binding GOFILE_KV belum diatur' },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    if (body?.action === 'save') {
      const code = String(body.code || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!code) {
        return Response.json(
          { error: 'Kode folder tidak valid' },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const folderData = {
        code,
        title: body.title || 'root Gofile',
        created_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
        files: Array.isArray(body.files) ? body.files : []
      };

      await kv.put(`folder:${code}`, JSON.stringify(folderData));
      return Response.json({ ok: true, code }, { status: 200, headers: CORS_HEADERS });
    }

    if (body?.action === 'list') {
      const list = await kv.list({ prefix: 'folder:' });
      const folders = [];
      for (const k of list.keys) {
        const raw = await kv.get(k.name);
        if (raw) {
          try {
            folders.push(JSON.parse(raw));
          } catch {
            // Lewati entri korup
          }
        }
      }
      folders.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
      return Response.json({ folders }, { status: 200, headers: CORS_HEADERS });
    }

    if (body?.action === 'rename') {
      const raw = await kv.get(`folder:${body.code}`);
      if (!raw) {
        return Response.json(
          { error: 'Folder tidak ditemukan' },
          { status: 404, headers: CORS_HEADERS }
        );
      }
      const data = JSON.parse(raw);
      data.title = body.title;
      await kv.put(`folder:${body.code}`, JSON.stringify(data));
      return Response.json({ ok: true }, { status: 200, headers: CORS_HEADERS });
    }

    if (body?.action === 'delete') {
      const raw = await kv.get(`folder:${body.code}`);
      if (raw) {
        const data = JSON.parse(raw);
        const missingEnv = getMissingS3Env(env);
        if (missingEnv.length === 0) {
          for (const f of data.files || []) {
            if (f.key) {
              const delUrl = await signS3Url(env, 'DELETE', f.key, 300);
              await fetch(delUrl, { method: 'DELETE' }).catch(() => {});
            }
          }
        }
      }
      await kv.delete(`folder:${body.code}`);
      return Response.json({ ok: true }, { status: 200, headers: CORS_HEADERS });
    }

    return Response.json(
      { error: 'Aksi tidak dikenal' },
      { status: 400, headers: CORS_HEADERS }
    );
  } catch (err) {
    return Response.json(
      { error: err?.message || 'Internal Server Error' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
