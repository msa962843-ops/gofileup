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
  const ext = (key.split(".").pop() || "").toLowerCase();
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
  responseContentType,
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
  const canonicalUri = `${urlObj.pathname.replace(/\/+$/, "")}/${bucket}/${encodePathKeepSlash(cleanKey)}`;

  const queryEntries = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKey}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresSec)],
    ["X-Amz-SignedHeaders", "host"],
  ];

  if (responseContentType) {
    queryEntries.push(["response-content-type", responseContentType]);
  }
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

export async function onRequestGet(context) {
  const { params, env, request } = context;
  const rawPath = Array.isArray(params.path) ? params.path.join("/") : params.path;
  if (!rawPath) {
    return new Response("Path kosong", { status: 400 });
  }

  const reqUrl = new URL(request.url);
  const forceDownload = reqUrl.searchParams.get("download") === "1";
  const mime = getMimeFromKey(rawPath);

  const cache = caches.default;
  const cacheKey = new Request(
    `${reqUrl.origin}${reqUrl.pathname}${forceDownload ? "?download=1" : ""}`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    return cached;
  }

  const expiresSec = 900; // 15 menit
  const presignedUrl = await createPresignedUrl({
    method: "GET",
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION || "auto",
    bucket: env.S3_BUCKET,
    key: decodeURIComponent(rawPath),
    accessKey: env.S3_ACCESS_KEY,
    secretKey: env.S3_SECRET_KEY,
    expiresSec,
    responseContentType: mime,
    forceDownload,
  });

  const res = new Response(null, {
    status: 302,
    headers: {
      Location: presignedUrl,
      // Lebih pendek dari expiresSec agar tidak redirect ke URL yang sudah expired
      "Cache-Control": "public, max-age=60, s-maxage=600",
      "Access-Control-Allow-Origin": "*",
    },
  });

  context.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
