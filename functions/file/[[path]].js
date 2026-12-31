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
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function encodeS3Key(key) {
  return key
    .split('/')
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

export async function onRequestGet(context) {
  const { params, env, request, waitUntil } = context;
  const rawPath = Array.isArray(params.path) ? params.path.join('/') : String(params.path || '');
  const objectKey = rawPath.replace(/^\/+/, '').replace(/\.\./g, '');

  if (!objectKey) {
    return new Response('Not found', { status: 404 });
  }

  const endpoint = new URL(env.S3_ENDPOINT);
  const bucket = env.S3_BUCKET;
  const region = env.S3_REGION || 'auto';
  const service = 's3';

  const encodedKey = encodeS3Key(objectKey);
  const canonicalUri = `/${bucket}/${encodedKey}`;
  const host = endpoint.host;

  // 1. Cek Edge Cache untuk respons 302 (lebih pendek dari X-Amz-Expires)
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(request.url).origin}/file/${encodedKey}`, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  // 2. Hitung AWS SigV4 Presigned URL hanya saat cache miss
  const expiresSec = 14400; // 4 jam
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${env.S3_ACCESS_KEY}/${credentialScope}`;

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': credential,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSec),
    'X-Amz-SignedHeaders': 'host'
  });
  queryParams.sort();

  const canonicalQueryString = queryParams.toString();
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = `GET\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;

  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${await sha256Hex(canonicalRequest)}`;
  const kDate = await hmacSha256(`AWS4${env.S3_SECRET_KEY}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const signedGetUrl = `${endpoint.origin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;

  const response = new Response(null, {
    status: 302,
    headers: {
      'Location': signedGetUrl,
      'Cache-Control': 'public, max-age=600, s-maxage=900',
      'X-Robots-Tag': 'noindex, nofollow'
    }
  });

  if (typeof waitUntil === 'function') {
    waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
