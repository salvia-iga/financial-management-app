/* Vercel Serverless Function — 状態同期用のシンプルなKVストア
   Neon Postgres (DATABASE_URL) にキー/値(JSON文字列)を保存する。
   認証はルートの middleware.js (Basic認証) が /api/* にも適用される。 */

import { neon } from "@neondatabase/serverless";

let sql = null;
let ready = null;

function init() {
  if (!ready) {
    sql = neon(process.env.DATABASE_URL);
    ready = sql`CREATE TABLE IF NOT EXISTS kv_store (
      key text PRIMARY KEY,
      value text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`;
  }
  return ready;
}

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) {
    return res.status(503).json({ error: "DATABASE_URL not configured" });
  }
  try {
    await init();
    const key = req.query.key;

    if (req.method === "GET") {
      if (req.query.list !== undefined) {
        const prefix = req.query.prefix || "";
        const rows = await sql`SELECT key FROM kv_store WHERE key LIKE ${prefix + "%"} ORDER BY key`;
        return res.status(200).json({ keys: rows.map((r) => r.key), prefix });
      }
      if (!key) return res.status(400).json({ error: "key required" });
      const rows = await sql`SELECT value, updated_at FROM kv_store WHERE key = ${key}`;
      if (rows.length === 0) return res.status(404).json({ error: "not found" });
      return res.status(200).json({ key, value: rows[0].value, updated_at: rows[0].updated_at });
    }

    if (req.method === "PUT" || req.method === "POST") {
      if (!key) return res.status(400).json({ error: "key required" });
      let value = req.body && typeof req.body === "object" ? req.body.value : undefined;
      if (value === undefined && typeof req.body === "string") {
        try { value = JSON.parse(req.body).value; } catch { /* fallthrough */ }
      }
      if (typeof value !== "string") return res.status(400).json({ error: "value (string) required" });
      await sql`INSERT INTO kv_store (key, value, updated_at) VALUES (${key}, ${value}, now())
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
      return res.status(200).json({ key, ok: true });
    }

    if (req.method === "DELETE") {
      if (!key) return res.status(400).json({ error: "key required" });
      await sql`DELETE FROM kv_store WHERE key = ${key}`;
      return res.status(200).json({ key, deleted: true });
    }

    res.setHeader("Allow", "GET, PUT, POST, DELETE");
    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "server error" });
  }
}
