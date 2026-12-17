import { jsonError, authorized, validBackupKey, MAX_BACKUP_BYTES, RETENTION_LIMIT, sortedObjects } from "./backup-api.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/backups" && request.method === "GET") {
      if (!await authorized(request, env)) return jsonError("Unauthorized", 401);
      const listed = await env.BACKUPS.list({ prefix: "snapshots/", limit: 1000 });
      const items = sortedObjects(listed.objects).map(o => ({
        key: o.key,
        size: o.size,
        uploaded: o.uploaded?.toISOString?.() || o.uploadedAt || null
      }));
      return Response.json({ snapshots: items });
    }

    if (url.pathname === "/api/backups" && request.method === "POST") {
      if (!await authorized(request, env)) return jsonError("Unauthorized", 401);
      const contentLength = Number(request.headers.get("content-length") || "0");
      if (contentLength && contentLength > MAX_BACKUP_BYTES) return jsonError("Backup is too large", 413);
      let body;
      try { body = await request.arrayBuffer(); } catch { return jsonError("Unreadable backup", 400); }
      if (body.byteLength === 0 || body.byteLength > MAX_BACKUP_BYTES) return jsonError("Backup is empty or too large", 413);
      let envelope;
      try { envelope = JSON.parse(new TextDecoder().decode(body)); } catch { return jsonError("Invalid encrypted envelope", 400); }
      if (envelope.format !== "cashbook-r2-aes-gcm-v1"
        || typeof envelope.salt !== "string" || typeof envelope.iv !== "string"
        || typeof envelope.ciphertext !== "string"
        || !/^[A-Za-z0-9_-]{16,64}$/.test(envelope.salt)
        || !/^[A-Za-z0-9_-]{16,32}$/.test(envelope.iv)) {
        return jsonError("Invalid encrypted envelope", 400);
      }
      if (!/^[A-Za-z0-9_-]+={0,2}$/.test(envelope.ciphertext) || envelope.ciphertext.length > MAX_BACKUP_BYTES) {
        return jsonError("Invalid ciphertext", 400);
      }

      const stamp = new Date().toISOString();
      const key = `snapshots/${stamp}-${crypto.randomUUID()}.enc`;
      await env.BACKUPS.put(key, body, {
        httpMetadata: { contentType: "application/octet-stream", cacheControl: "no-store" },
        customMetadata: { format: "cashbook-r2-aes-gcm-v1", uploadedAt: stamp }
      });

      const listed = await env.BACKUPS.list({ prefix: "snapshots/", limit: 1000 });
      const old = sortedObjects(listed.objects).slice(RETENTION_LIMIT);
      await Promise.all(old.map(o => env.BACKUPS.delete(o.key)));
      return Response.json({ key, uploaded: stamp }, { status: 201 });
    }

    if (url.pathname.startsWith("/api/backups/") && request.method === "GET") {
      if (!await authorized(request, env)) return jsonError("Unauthorized", 401);
      const key = "snapshots/" + decodeURIComponent(url.pathname.slice("/api/backups/".length));
      if (!validBackupKey(key)) return jsonError("Invalid snapshot key", 400);
      const object = await env.BACKUPS.get(key);
      if (!object) return jsonError("Snapshot not found", 404);
      return new Response(object.body, {
        headers: { "content-type": "application/octet-stream", "cache-control": "no-store" }
      });
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return jsonError("Not found", 404);
  }
};
