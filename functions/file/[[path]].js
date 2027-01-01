const MIME_BY_EXT = {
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

function getMimeFromKey(key) {
  const clean = key.split("?")[0].split("#")[0];
  const ext = (clean.split(".").pop() || "").toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodePathKeepSlash(path) {
  return path
    .split("/")
    .map((seg) => encodeRfc3986(seg))
    .join("/");
}

function safeDecodePath(rawPath) {
  const joined = Array.isArray(rawPath) ? rawPath.join("/") : String(rawPath || "");
  try {
    return decodeURIComponent(joined);
  } catch {
    return joined;
  }
}

async function hmacSha256(keyData, msg) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg))
  );
}

async function sha256Hex(msg) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(msg)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function createPresignedUrl({
  method,
  endpoint,
  region,
  bucket,
  key,
  accessKey,
  secretKey,
  expiresSec = 900,
  forceDownload = false,
}) {
  const urlObj = new URL(endpoint);
  const host = urlObj.host;
  const service = "s3";

  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const cleanKey = key.replace(/^\/+/, "");
  const basePath = urlObj.pathname.replace(/\/+$/, "");
  const canonicalUri = `${basePath}/${bucket}/${encodePathKeepSlash(cleanKey)}`;

  const queryEntries = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKey}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresSec)],
    ["X-Amz-SignedHeaders", "host"],
  ];

  if (forceDownload) {
    const filename = cleanKey.split("/").pop() || "file";
    queryEntries.push([
      "response-content-disposition",
      `attachment; filename="${filename.replace(/"/g, "")}"`,
    ]);
  }

  queryEntries.sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1
  );

  const canonicalQueryString = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = "host";
  const payloadHash = "UNSIGNED-PAYLOAD";

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmacSha256(
    new TextEncoder().encode(`AWS4${secretKey}`),
    dateStamp
  );
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `${urlObj.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

async function handleFileRequest(context, isHead = false) {
  const { params, env, request } = context;

  if (
    !env.S3_ENDPOINT ||
    !env.S3_BUCKET ||
    !env.S3_ACCESS_KEY ||
    !env.S3_SECRET_KEY
  ) {
    return new Response(isHead ? null : "Konfigurasi S3 belum lengkap", { status: 500 });
  }

  const decodedKey = safeDecodePath(params.path);
  if (!decodedKey) {
    return new Response(isHead ? null : "Path kosong", { status: 400 });
  }

  const reqUrl = new URL(request.url);
  const forceDownload = reqUrl.searchParams.get("download") === "1";
  const bypassCache = reqUrl.searchParams.get("nocache") === "1";

  const cache = caches.default;
  const cacheKey = new Request(
    `${reqUrl.origin}${reqUrl.pathname}${forceDownload ? "?download=1" : ""}`,
    { method: "GET" }
  );

  if (!bypassCache && !isHead) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const expiresSec = 900;
  let presignedUrl;
  try {
    presignedUrl = await createPresignedUrl({
      method: "GET",
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION || "auto",
      bucket: env.S3_BUCKET,
      key: decodedKey,
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
      expiresSec,
      forceDownload,
    });
  } catch {
    return new Response(isHead ? null : "Gagal membuat presigned URL", { status: 500 });
  }

  const mime = getMimeFromKey(decodedKey);
  const res = new Response(null, {
    status: 302,
    headers: {
      Location: presignedUrl,
      Vary: "Range",
      "X-Content-Type-Options": "nosniff",
      "X-File-Mime": mime,
      "Cache-Control": bypassCache ? "no-store" : "public, max-age=30, s-maxage=300",
      "Access-Control-Allow-Origin": "*",
    },
  });

  if (!bypassCache && !isHead) {
    context.waitUntil(cache.put(cacheKey, res.clone()));
  }
  return res;
}

export async function onRequestGet(context) {
  return handleFileRequest(context, false);
}

export async function onRequestHead(context) {
  return handleFileRequest(context, true);
}
