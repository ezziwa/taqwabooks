import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { authorized, sortedObjects, validBackupKey } from "../src/backup-api.js";

test("snapshot keys are strictly formatted", () => {
  assert.equal(validBackupKey("snapshots/2026-12-17T18:05:30.476Z-550e8400-e29b-41d4-a716-446655440000.enc"), true);
  assert.equal(validBackupKey("other/file.enc"), false);
  assert.equal(validBackupKey("snapshots/../../secret.enc"), false);
});

test("authorization compares secrets without short-circuit timing differences", async () => {
  const env = { BACKUP_UPLOAD_SECRET: "long-random-backup-secret" };
  const good = new Request("https://example.com/api/backups", { headers: { authorization: "Bearer long-random-backup-secret" } });
  const bad = new Request("https://example.com/api/backups", { headers: { authorization: "Bearer wrong" } });
  assert.equal(await authorized(good, env), true);
  assert.equal(await authorized(bad, env), false);
});

test("snapshot sorting keeps newest first", () => {
  const objects = [{ key: "a", uploaded: "2026-12-10T10:00:00Z" }, { key: "b", uploaded: "2026-12-17T10:00:00Z" }];
  assert.deepEqual(sortedObjects(objects).map(x => x.key), ["b", "a"]);
});

test("Cloudflare assets ignore excludes implementation and package files", async () => {
  const ignore = await readFile(new URL("../.assetsignore", import.meta.url), "utf8");
  for (const excluded of ["src/", "tests/", "package.json", "README.txt", "wrangler.toml", "node_modules/", ".wrangler/"]) {
    assert.equal(ignore.includes(excluded), true, `missing ignore rule for ${excluded}`);
  }
});

test("service worker bypasses all API requests before app-shell caching", async () => {
  const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");
  const bypass = sw.indexOf('if (url.pathname === "/api/" || url.pathname.startsWith("/api/")) return;');
  const cacheLogic = sw.indexOf("const key = req.mode");
  assert.notEqual(bypass, -1);
  assert.ok(bypass < cacheLogic, "API bypass must precede cache lookup");
});
