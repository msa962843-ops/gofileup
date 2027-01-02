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

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  try {
    const expectedPassword = String(env?.ADMIN_PASSWORD || '').trim();
    if (!expectedPassword) {
      return Response.json(
        { error: 'ADMIN_PASSWORD belum diatur di env' },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    const missingEnv = getMissingS3Env(env);
    if (missingEnv.length > 0) {
      return Response.json(
        { error: `Konfigurasi S3 belum lengkap: ${missingEnv.join(', ')}` },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    let body = {};
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: 'Body JSON tidak valid' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const headerPass =
      request.headers.get('x-admin-password') ||
      request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
      '';

    const suppliedPassword = String(
      body?.password ?? body?.adminPassword ?? headerPass ?? ''
    ).trim();

    if (!suppliedPassword || suppliedPassword !== expectedPassword) {
      return Response.json(
        { error: 'Password Admin salah!' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const rawName = String(body?.fileName || body?.filename || body?.name || 'video.mp4');
    const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'video.mp4';
    const contentType = detectMimeType(safeName, String(body?.contentType || body?.mimeType || ''));
    const code = String(body?.code || 'default').replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
    const method = String(body?.method || 'PUT').toUpperCase() === 'DELETE' ? 'DELETE' : 'PUT';

    const objectKey = body?.key
      ? String(body.key).replace(/^\/+/, '')
      : `${code}/${Date.now()}_${safeName}`;

    const uploadUrl = await signS3Url(env, method, objectKey, 3600);
    const encodedKey = encodePathKeepSlash(objectKey);
    const publicUrl = `${url.origin}/file/${encodedKey}`;

    return Response.json(
      {
        ok: true,
        uploadUrl,
        presignedUrl: uploadUrl,
        url: uploadUrl,
        objectKey,
        key: objectKey,
        contentType,
        publicUrl
      },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    return Response.json(
      { error: err?.message || 'Gagal membuat presigned URL' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
