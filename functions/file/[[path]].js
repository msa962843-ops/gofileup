function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

async function sha256Hex(data) {
  const buf =
    typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256(keyBytes, msg) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return new Uint8Array(sig);
}

function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = await hmacSha256(new TextEncoder().encode('AWS4' + secretKey), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function encodeKeyPath(key) {
  return key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

async function buildPresignedS3Url(env, key, expiresSec = 900, downloadName = '') {
  const endpoint = String(env.S3_ENDPOINT || '').replace(/\/+$/, '');
  const bucket = String(env.S3_BUCKET || '').trim();
  const region = String(env.S3_REGION || 'us-east-1').trim();
  const accessKey = String(env.S3_ACCESS_KEY || '').trim();
  const secretKey = String(env.S3_SECRET_KEY || '').trim();

  if (!endpoint || !bucket || !accessKey || !secretKey) {
    return null;
  }

  const cleanKey = String(key || '').replace(/^\/+/, '');
  const encodedKey = encodeKeyPath(cleanKey);
  const canonicalUri = `/${bucket}/${encodedKey}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const endpointUrl = new URL(endpoint);
  const host = endpointUrl.host;

  const queryEntries = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKey}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(Math.min(Math.max(Number(expiresSec) || 900, 60), 604800))],
    ['X-Amz-SignedHeaders', 'host']
  ];

  if (downloadName) {
    const safeName = downloadName.replace(/["\r\n]/g, '_');
    queryEntries.push([
      'response-content-disposition',
      `attachment; filename="${safeName}"`
    ]);
  }

  queryEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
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

  const signingKey = await getSigningKey(secretKey, dateStamp, region, 's3');
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  return `${endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function handleFileRedirect(context, isHead = false) {
  const { params, env, request } = context;
  const url = new URL(request.url);
  const rawPath = Array.isArray(params.path)
    ? params.path.join('/')
    : String(params.path || '');

  const key = decodeURIComponent(rawPath).replace(/^\/+/, '');
  if (!key || key.includes('..')) {
    return new Response('Invalid file key', { status: 400 });
  }

  const forceDownload = url.searchParams.get('download') === '1';
  const fileName = key.split('/').pop() || 'file';
  const expiresSec = Number(env.S3_PRESIGN_TTL || 900);

  const presignedUrl = await buildPresignedS3Url(
    env,
    key,
    expiresSec,
    forceDownload ? fileName : ''
  );

  if (!presignedUrl) {
    return new Response('S3 configuration missing', { status: 500 });
  }

  // Jangan cache 302 di edge melebihi masa berlaku presigned URL
  const headers = {
    Location: presignedUrl,
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff'
  };

  return new Response(isHead ? null : '', {
    status: 302,
    headers
  });
}

export async function onRequestGet(context) {
  return handleFileRedirect(context, false);
}

export async function onRequestHead(context) {
  return handleFileRedirect(context, true);
}
