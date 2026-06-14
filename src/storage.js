/* window.storage アダプタ v2 — リモート同期版
   - 書き込み: localStorage に即時保存(体感速度) + 1.2秒デバウンスで /api/state へ送信
   - 読み込み: リモート優先。リモートに無くローカルにあれば自動アップロード(初回移行)
   - /api が使えない環境(ローカル開発・オフライン)では自動的にlocalStorageのみで動作
   - タブを閉じる際は keepalive fetch で未送信分をフラッシュ */

const API = "/api/state";
const LS = (k) => "kv:" + k;
const DEBOUNCE_MS = 1200;
const RETRY_BLOCK_MS = 60_000;

let remoteBlockedUntil = 0;
const timers = {};   // key -> timeout id
const pending = {};  // key -> 最新の未送信値

const remoteAvailable = () => Date.now() >= remoteBlockedUntil;
const blockRemote = () => { remoteBlockedUntil = Date.now() + RETRY_BLOCK_MS; };

async function remotePut(key, value, keepalive = false) {
  const r = await fetch(`${API}?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
    keepalive,
  });
  if (!r.ok) throw new Error("remote put failed: " + r.status);
}

function scheduleRemotePut(key, value) {
  pending[key] = value;
  clearTimeout(timers[key]);
  timers[key] = setTimeout(async () => {
    const v = pending[key];
    delete pending[key];
    delete timers[key];
    if (!remoteAvailable()) return;
    try { await remotePut(key, v); } catch { blockRemote(); }
  }, DEBOUNCE_MS);
}

function flushPending() {
  for (const key of Object.keys(pending)) {
    clearTimeout(timers[key]);
    const v = pending[key];
    delete pending[key];
    delete timers[key];
    try { remotePut(key, v, true); } catch { /* best effort */ }
  }
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPending);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPending();
  });
}

window.storage = {
  async get(key) {
    if (remoteAvailable()) {
      try {
        const r = await fetch(`${API}?key=${encodeURIComponent(key)}`);
        if (r.ok) {
          const data = await r.json();
          localStorage.setItem(LS(key), data.value); // ローカルキャッシュ更新
          return { key, value: data.value, shared: false };
        }
        if (r.status === 404) {
          const local = localStorage.getItem(LS(key));
          if (local !== null) {
            // 初回移行: ローカルの既存データをリモートへ自動アップロード
            try { await remotePut(key, local); } catch { blockRemote(); }
            return { key, value: local, shared: false };
          }
          throw new Error("Key not found: " + key);
        }
        if (r.status === 503) blockRemote(); // DATABASE_URL未設定 → ローカルのみで動作
      } catch (e) {
        if (String(e).includes("Key not found")) throw e;
        blockRemote(); // ネットワーク/サーバ障害 → ローカルへフォールバック
      }
    }
    const v = localStorage.getItem(LS(key));
    if (v === null) throw new Error("Key not found: " + key);
    return { key, value: v, shared: false };
  },

  async set(key, value) {
    localStorage.setItem(LS(key), value);
    if (remoteAvailable()) scheduleRemotePut(key, value);
    return { key, value, shared: false };
  },

  async delete(key) {
    localStorage.removeItem(LS(key));
    clearTimeout(timers[key]);
    delete pending[key];
    if (remoteAvailable()) {
      try {
        await fetch(`${API}?key=${encodeURIComponent(key)}`, { method: "DELETE" });
      } catch { blockRemote(); }
    }
    return { key, deleted: true, shared: false };
  },

  async list(prefix = "") {
    if (remoteAvailable()) {
      try {
        const r = await fetch(`${API}?list=1&prefix=${encodeURIComponent(prefix)}`);
        if (r.ok) {
          const data = await r.json();
          return { keys: data.keys, prefix, shared: false };
        }
      } catch { blockRemote(); }
    }
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith("kv:" + prefix)) keys.push(k.slice(3));
    }
    return { keys, prefix, shared: false };
  },
};
