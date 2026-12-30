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

async function signS3Url(env, method, objectKey, expires = 3600) {
  const endpoint = new URL(env.S3_ENDPOINT);
  const host = endpoint.host;
  const bucket = env.S3_BUCKET;
  const region = env.S3_REGION || 'id-jkt-1';
  const service = 's3';

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${env.S3_ACCESS_KEY}/${credentialScope}`;

  const canonicalUri = `/${bucket}/${objectKey}`;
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

  return `${endpoint.origin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json();

    if (!env.ADMIN_PASSWORD || body.password !== env.ADMIN_PASSWORD) {
      return Response.json({ error: 'Password Admin salah!' }, { status: 401 });
    }

    // 1. Buat Presigned URL untuk Upload ke S3
    if (body.action === 'sign') {
      const { code, fileName } = body;
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const objectKey = `${code}/${Date.now()}_${safeName}`;
      const uploadUrl = await signS3Url(env, 'PUT', objectKey, 3600);
      const publicUrl = `${env.S3_PUBLIC_URL.replace(/\/$/, '')}/${objectKey}`;
      return Response.json({ uploadUrl, publicUrl, objectKey });
    }

    // 2. Simpan Folder ke Cloudflare KV
    if (body.action === 'save') {
      const { code, title, files } = body;
      const folderData = {
        code,
        title: title || 'root Gofile',
        created_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
        files
      };
      await env.GOFILE_KV.put(`folder:${code}`, JSON.stringify(folderData));
      return Response.json({ ok: true, code });
    }

    // 3. Ambil Semua Daftar Folder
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

    // 4. Ubah Judul Folder
    if (body.action === 'rename') {
      const raw = await env.GOFILE_KV.get(`folder:${body.code}`);
      if (!raw) return Response.json({ error: 'Folder tidak ditemukan' }, { status: 404 });
      const data = JSON.parse(raw);
      data.title = body.title;
      await env.GOFILE_KV.put(`folder:${body.code}`, JSON.stringify(data));
      return Response.json({ ok: true });
    }

    // 5. Hapus Folder dari KV + Hapus File dari S3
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
