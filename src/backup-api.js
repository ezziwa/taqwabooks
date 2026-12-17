export const MAX_BACKUP_BYTES = 15 * 1024 * 1024;
export const RETENTION_LIMIT = 30;

export function validBackupKey(key) {
  return /^snapshots\/\d{4}-\d{2}-\d{2}T[0-9T:.Z-]+-[a-f0-9-]{36}\.enc$/i.test(key);
}

export function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" }
  });
}

export async function authorized(request, env) {
  if (!env.BACKUP_UPLOAD_SECRET) return false;
  const header = request.headers.get("authorization") || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!supplied || supplied.length > 512) return false;
  const encoder = new TextEncoder();
  const expected = encoder.encode(env.BACKUP_UPLOAD_SECRET);
  const actual = encoder.encode(supplied);
  if (expected.byteLength !== actual.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < expected.byteLength; i++) diff |= expected[i] ^ actual[i];
  return diff === 0;
}

export function sortedObjects(objects) {
  return [...objects].sort((a, b) => {
    const at = a.uploaded || a.uploadedAt || a.key;
    const bt = b.uploaded || b.uploadedAt || b.key;
    return String(bt).localeCompare(String(at));
  });
}
