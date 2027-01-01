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

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodePathKeepSlash(path) {
  return path.split("/").map(encodeRfc3986).join("/");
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

export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "JSON tidak valid" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { filename, contentType, adminPassword, code, title } = body || {};
  if (!adminPassword || adminPassword !== env.ADMIN_PASSWORD) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const safeName = (filename || "video.mov").replace(/[^a-zA-Z0-9._-]/g, "_");
  const ext = (safeName.split(".").pop() || "").toLowerCase();
  const resolvedType =
    contentType && contentType !== "application/octet-stream"
      ? contentType
      : MIME_BY_EXT[ext] || "application/octet-stream";

  const folderCode = code || Math.random().toString(36).slice(2, 8);
  const key = `uploads/${folderCode}/${Date.now()}-${safeName}`;

  const urlObj = new URL(env.S3_ENDPOINT);
  const host = urlObj.host;
  const region = env.S3_REGION || "auto";
  const service = "s3";
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const canonicalUri = `${urlObj.pathname.replace(/\/+$/, "")}/${env.S3_BUCKET}/${encodePathKeepSlash(key)}`;
  const queryEntries = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${env.S3_ACCESS_KEY}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", "900"],
    ["X-Amz-SignedHeaders", "host"],
  ].sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));

  const canonicalQueryString = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQueryString,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmacSha256(
    new TextEncoder().encode(`AWS4${env.S3_SECRET_KEY}`),
    dateStamp
  );
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const uploadUrl = `${urlObj.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;

  // Simpan / perbarui metadata di KV
  const existingRaw = await env.GOFILE_KV.get(`d:${folderCode}`);
  let meta = existingRaw ? JSON.parse(existingRaw) : {
    title: title || safeName,
    files: [],
  };
  if (title) meta.title = title;
  meta.files.push({ name: safeName, key, type: resolvedType });

  await env.GOFILE_KV.put(`d:${folderCode}`, JSON.stringify(meta));

  return new Response(
    JSON.stringify({
      code: folderCode,
      key,
      contentType: resolvedType,
      uploadUrl,
      shareUrl: `${new URL(request.url).origin}/d/${folderCode}`,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}
