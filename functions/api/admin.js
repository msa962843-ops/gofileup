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
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodePathKeepSlash(path) {
  return String(path || '')
    .replace(/^\/+/, '')
    .split('/')
    .map(seg => encodeRfc3986(seg))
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
  return await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

async function sha256Hex(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signS3Url(env, method, objectKey, expires = 3600) {
  const endpoint = new URL(env.S3_ENDPOINT);
  const host = endpoint.host;
  const bucket = env.S3_BUCKET;
  const region = env.S3_REGION || 'auto';
  const service = 's3';

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${env.S3_ACCESS_KEY}/${credentialScope}`;

  const cleanKey = String(objectKey || '').replace(/^\/+/, '');
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${bucket}/${encodePathKeepSlash(cleanKey)}`;

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': credential,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  });
  queryParams.sort();

  const canonicalQueryString = queryParams.toString();
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;

  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${await sha256Hex(canonicalRequest)}`;
  const kDate = await hmacSha256(`AWS4${env.S3_SECRET_KEY}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `${endpoint.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const contentType = request.headers.get('content-type') || '';

  try {
    // Jalur Upload File Langsung via FormData (Bebas CORS!)
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const password = String(formData.get('password') || '');
      if (!env.ADMIN_PASSWORD || password !== env.ADMIN_PASSWORD) {
        return Response.json({ error: 'Password Admin salah!' }, { status: 401 });
      }

      const file = formData.get('file');
      const code = String(formData.get('code') || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!file || typeof file === 'string') {
        return Response.json({ error: 'File tidak ditemukan' }, { status: 400 });
      }

      const safeName = (file.name || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
      const mimeType = detectMimeType(safeName, file.type);
      const objectKey = `${code}/${Date.now()}_${safeName}`;
      const uploadUrl = await signS3Url(env, 'PUT', objectKey, 3600);

      const s3Res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(file.size)
        },
        body: file.stream()
      });

      if (!s3Res.ok) {
        const errTxt = await s3Res.text();
        return Response.json({ error: `S3 Error (${s3Res.status}): ${errTxt}` }, { status: 500 });
      }

      const encodedKey = encodePathKeepSlash(objectKey);
      const publicUrl = `${url.origin}/file/${encodedKey}`;
      return Response.json({
        ok: true,
        publicUrl,
        objectKey,
        mimeType,
        size: file.size
      });
    }

    // Jalur Aksi JSON (List, Save, Rename, Delete)
    const body = await request.json();
    if (!env.ADMIN_PASSWORD || body.password !== env.ADMIN_PASSWORD) {
      return Response.json({ error: 'Password Admin salah!' }, { status: 401 });
    }

    if (body.action === 'save') {
      const code = String(body.code || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!code) return Response.json({ error: 'Kode folder tidak valid' }, { status: 400 });

      const folderData = {
        code,
        title: body.title || 'root Gofile',
        created_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
        files: Array.isArray(body.files) ? body.files : []
      };
      await env.GOFILE_KV.put(`folder:${code}`, JSON.stringify(folderData));
      return Response.json({ ok: true, code });
    }

    if (body.action === 'list') {
      const list = await env.GOFILE_KV.list({ prefix: 'folder:' });
      const folders = [];
      for (const k of list.keys) {
        const raw = await env.GOFILE_KV.get(k.name);
        if (raw) folders.push(JSON.parse(raw));
      }
      folders.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
      return Response.json({ folders });
    }

    if (body.action === 'rename') {
      const raw = await env.GOFILE_KV.get(`folder:${body.code}`);
      if (!raw) return Response.json({ error: 'Folder tidak ditemukan' }, { status: 404 });
      const data = JSON.parse(raw);
      data.title = body.title;
      await env.GOFILE_KV.put(`folder:${body.code}`, JSON.stringify(data));
      return Response.json({ ok: true });
    }

    if (body.action === 'delete') {
      const raw = await env.GOFILE_KV.get(`folder:${body.code}`);
      if (raw) {
        const data = JSON.parse(raw);
        for (const f of (data.files || [])) {
          if (f.key) {
            const delUrl = await signS3Url(env, 'DELETE', f.key, 300);
            await fetch(delUrl, { method: 'DELETE' }).catch(() => {});
          }
        }
      }
      await env.GOFILE_KV.delete(`folder:${body.code}`);
      return Response.json({ ok: true });
    }

    return Response.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
}
