// POPO：Listen1 在线代理（零落盘音频）+ 气泡前端
import cors from "cors";
import express from "express";
import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import { pipeline } from "stream/promises";
import { fileURLToPath } from "url";
import { createProviderPool } from "../lib/provider-pool.mjs";
import {
  ensureDir,
  findTrack,
  loadLibrary,
  removeTrack,
  saveLibrary,
  trackKey,
  upsertTrack,
} from "../lib/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const cfg = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
const publicDir = path.join(root, "public");
const LIB_FILE = path.resolve(root, cfg.libraryFile || "data/library.json");
const COVER_DIR = path.join(root, "data", "covers");
const PORT = Number(process.env.PORT || 5190);
const STARTED_AT = Date.now();

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const REFERER = {
  netease: "https://music.163.com/",
  qq: "https://y.qq.com/",
  kuwo: "https://www.kuwo.cn/",
  kugou: "https://www.kugou.com/",
  bilibili: "https://www.bilibili.com/",
  migu: "https://music.migu.cn/",
};

const COLORS = [
  ["#ff7a93", "#ffd0da"],
  ["#6ec8ff", "#d8f0ff"],
  ["#1ec8a5", "#c9f5ea"],
  ["#ffb454", "#ffe2b8"],
  ["#b388ff", "#e8dcff"],
  ["#ff6b6b", "#ffd4d4"],
];

const pool = createProviderPool(cfg);
const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: "2mb" }));
app.use(express.static(publicDir));

// /api/search 全局限流：最短间隔 800ms，防连点打爆 CDP
const SEARCH_MIN_INTERVAL_MS = 800;
let lastSearchAt = 0;
let searchInflight = null;

let libCache = null;
let libMtime = 0;
function getLib() {
  let st;
  try {
    st = fs.statSync(LIB_FILE);
  } catch {
    return { version: 1, tracks: [], sync_log: [] };
  }
  if (!libCache || st.mtimeMs !== libMtime) {
    libCache = loadLibrary(LIB_FILE);
    libMtime = st.mtimeMs;
  }
  return libCache;
}
function touchLib() {
  libCache = null;
}

function colorFor(key) {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
}

function isPlayableNetease(t) {
  if (t.fee === 4 || t.fee === 1) return false;
  if (t.url === "") return false;
  return true;
}

function publicTrack(t) {
  const [a, b] = colorFor(t.key);
  return {
    key: t.key,
    id: t.track_id,
    title: t.title,
    name: t.title,
    artist: t.artist,
    album: t.album || "",
    platform: t.platform,
    bitrate: t.bitrate || null,
    added_at: t.added_at,
    a,
    b,
    img_url: t.cover_remote || null,
    cover: `/cover/${encodeURIComponent(t.key)}`,
    stream: `/stream/${encodeURIComponent(t.key)}`,
    src: `/stream/${encodeURIComponent(t.key)}`,
    source_url: t.source_url || null,
  };
}

function coverFileFor(key) {
  ensureDir(COVER_DIR);
  return path.join(COVER_DIR, `${String(key).replace(/[^a-zA-Z0-9._-]+/g, "_")}.jpg`);
}

function upstreamGet(url, headers, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(url, { headers, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume();
        resolve(upstreamGet(new URL(res.headers.location, url).toString(), headers, redirects + 1));
        return;
      }
      resolve({ statusCode: res.statusCode, headers: res.headers, stream: res });
    });
    req.on("timeout", () => req.destroy(new Error("upstream timeout")));
    req.on("error", reject);
  });
}

function pickProxyHeaders(upHeaders) {
  const out = {
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "content-type": upHeaders["content-type"] || "audio/mpeg",
  };
  if (upHeaders["content-length"]) out["content-length"] = upHeaders["content-length"];
  if (upHeaders["content-range"]) out["content-range"] = upHeaders["content-range"];
  return out;
}

async function pipeWithLocalRange(up, req, res) {
  const total = Number(up.headers["content-length"] || 0);
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? parseInt(m[2], 10) : total ? total - 1 : undefined;
  if (!total || end == null || start >= total) {
    res.writeHead(200, pickProxyHeaders(up.headers));
    await pipeline(up.stream, res);
    return;
  }
  end = Math.min(end, total - 1);
  const len = end - start + 1;
  res.writeHead(206, {
    ...pickProxyHeaders(up.headers),
    "content-length": String(len),
    "content-range": `bytes ${start}-${end}/${total}`,
  });
  let skipped = 0;
  let sent = 0;
  await new Promise((resolve, reject) => {
    up.stream.on("data", (chunk) => {
      if (res.writableEnded) return;
      let buf = chunk;
      if (skipped < start) {
        const need = start - skipped;
        if (buf.length <= need) {
          skipped += buf.length;
          return;
        }
        buf = buf.subarray(need);
        skipped = start;
      }
      const remain = len - sent;
      if (buf.length > remain) buf = buf.subarray(0, remain);
      sent += buf.length;
      const ok = res.write(buf);
      if (sent >= len) {
        up.stream.destroy();
        res.end();
        resolve();
        return;
      }
      if (!ok) up.stream.pause();
    });
    res.on("drain", () => up.stream.resume());
    up.stream.on("end", () => {
      if (!res.writableEnded) res.end();
      resolve();
    });
    up.stream.on("error", reject);
    res.on("close", () => {
      try {
        up.stream.destroy();
      } catch {}
      resolve();
    });
  });
}

async function proxyAudio(req, res, track, { retried = false } = {}) {
  const platform = track.platform || "netease";
  const got = await pool.getTrackUrl(platform, track);
  if (!got.ok || !got.url) {
    return res.status(404).json({
      error: "no-url",
      hint: "VIP 或付费曲目，平台不给直链",
      reason: got.reason || "no-url",
    });
  }

  if (got.bitrate && got.bitrate !== track.bitrate) {
    const lib = getLib();
    const t = findTrack(lib, track.key);
    if (t) {
      t.bitrate = got.bitrate;
      saveLibrary(LIB_FILE, lib);
      touchLib();
    }
  }

  const headers = {
    "User-Agent": UA,
    Accept: "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: REFERER[platform] || REFERER.netease,
  };
  if (req.headers.range) headers.Range = req.headers.range;

  let up;
  try {
    up = await upstreamGet(got.url, headers);
  } catch (e) {
    if (!retried) {
      pool.invalidate(track.key);
      return proxyAudio(req, res, track, { retried: true });
    }
    return res.status(502).json({ error: "upstream", message: String(e.message || e) });
  }

  if (up.statusCode === 403 || up.statusCode === 404) {
    up.stream.resume();
    if (!retried) {
      pool.invalidate(track.key);
      return proxyAudio(req, res, track, { retried: true });
    }
    return res.status(up.statusCode).json({ error: "upstream", status: up.statusCode });
  }

  if (up.statusCode !== 200 && up.statusCode !== 206) {
    up.stream.resume();
    return res.status(502).json({ error: "upstream", status: up.statusCode });
  }

  // Express 已可能写过头，直接用原生 writeHead 前先确保干净
  if (req.headers.range && up.statusCode === 200) {
    return pipeWithLocalRange(up, req, res);
  }

  res.writeHead(up.statusCode, pickProxyHeaders(up.headers));
  try {
    await pipeline(up.stream, res);
  } catch {
    if (!res.writableEnded) try { res.end(); } catch {}
  }
}

app.get("/api/health", async (_req, res) => {
  const h = await pool.health();
  res.json({
    ok: true,
    name: "POPO",
    mode: "online-proxy",
    ...h,
    tracks: getLib().tracks.length,
    uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
    port: PORT,
  });
});

app.get("/api/library", (req, res) => {
  const lib = getLib();
  const q = String(req.query.q || "").trim().toLowerCase();
  let tracks = lib.tracks;
  if (q) {
    tracks = tracks.filter((t) =>
      [t.title, t.artist, t.album].filter(Boolean).join(" ").toLowerCase().includes(q),
    );
  }
  const sort = String(req.query.sort || "added_desc");
  const sorted = [...tracks].sort((a, b) => {
    if (sort === "title") return String(a.title).localeCompare(String(b.title), "zh");
    if (sort === "artist") return String(a.artist).localeCompare(String(b.artist), "zh");
    return String(b.added_at || "").localeCompare(String(a.added_at || ""));
  });
  res.json({
    total: sorted.length,
    libTotal: lib.tracks.length,
    updated_at: lib.updated_at,
    tracks: sorted.map(publicTrack),
  });
});

app.get("/api/search", async (req, res) => {
  try {
    const platform = String(req.query.platform || "netease").trim();
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
    if (!q) return res.status(400).json({ error: "q required" });
    if (platform !== "netease") {
      return res.json({ platform, total: 0, tracks: [], hint: "本次仅接通 netease" });
    }

    const now = Date.now();
    const wait = SEARCH_MIN_INTERVAL_MS - (now - lastSearchAt);
    if (wait > 0) {
      res.setHeader("Retry-After", String(Math.ceil(wait / 1000) || 1));
      return res.status(429).json({
        error: "rate-limit",
        hint: "搜索过快，请稍后再试",
        retryAfterMs: wait,
      });
    }
    if (searchInflight) {
      res.setHeader("Retry-After", "1");
      return res.status(429).json({
        error: "busy",
        hint: "已有搜索进行中",
        retryAfterMs: SEARCH_MIN_INTERVAL_MS,
      });
    }

    lastSearchAt = now;
    searchInflight = pool.search(platform, q, page, limit);
    let raw;
    try {
      raw = await searchInflight;
    } finally {
      searchInflight = null;
    }

    res.json({
      platform,
      total: raw.total,
      tracks: raw.tracks.map((t) => {
        const key = trackKey(platform, t.id);
        const [a, b] = colorFor(key);
        return {
          id: t.id,
          key,
          title: t.title || "",
          name: t.title || "",
          artist: t.artist || "",
          album: t.album || "",
          source: t.source || platform,
          source_url: t.source_url || "",
          img_url: t.img_url || "",
          playable: isPlayableNetease(t),
          a,
          b,
        };
      }),
    });
  } catch (e) {
    if (e?.code === "RATE_LIMIT" || String(e.message || "").startsWith("rate-limit:")) {
      const ms = e.retryAfterMs || 3000;
      res.setHeader("Retry-After", String(Math.ceil(ms / 1000) || 1));
      return res.status(429).json({
        error: "rate-limit",
        hint: "provider 窗口限流，请稍后再试",
        retryAfterMs: ms,
      });
    }
    res.status(500).json({ error: String(e.message || e) });
  }
});

app.post("/api/library/add", (req, res) => {
  const platform = req.body?.platform || "netease";
  const items = Array.isArray(req.body?.tracks) ? req.body.tracks : [];
  if (!items.length) return res.status(400).json({ error: "tracks required" });

  const lib = getLib();
  const added = [];
  let skipped = 0;
  for (const t of items) {
    const id = t.id || t.track_id;
    if (!id) {
      skipped += 1;
      continue;
    }
    const key = trackKey(platform, id);
    if (findTrack(lib, key)) {
      skipped += 1;
      continue;
    }
    upsertTrack(lib, {
      key,
      platform,
      track_id: id,
      title: t.title || t.name || "未知",
      artist: t.artist || "未知",
      album: t.album || "",
      source_url: t.source_url || null,
      cover_remote: t.img_url || t.cover_remote || null,
      bitrate: null,
      added_at: new Date().toISOString(),
    });
    added.push(key);
  }
  saveLibrary(LIB_FILE, lib);
  touchLib();
  res.json({ ok: true, added: added.length, skipped, items: added });
});

app.delete("/api/library/:key", (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const lib = getLib();
  const t = removeTrack(lib, key);
  if (!t) return res.status(404).json({ error: "not found" });
  saveLibrary(LIB_FILE, lib);
  touchLib();
  pool.invalidate(key);
  res.json({ ok: true, removed: key });
});

app.get("/api/playlists", (_req, res) => {
  res.json({
    items: [
      { id: "pl1", title: "通勤续命歌单", count: "在线可听", a: "#ff5d7a", b: "#ffb4c4" },
      { id: "pl2", title: "夜晚不需要宏大", count: "在线可听", a: "#4aa8ff", b: "#b9ddff" },
      { id: "pl3", title: "轻快但很高级", count: "在线可听", a: "#1ec8a5", b: "#a8f0de" },
      { id: "pl4", title: "失恋自愈雷达", count: "在线可听", a: "#ff9f43", b: "#ffe0b5" },
    ],
  });
});

app.get("/api/charts", (_req, res) => {
  const top = getLib().tracks.slice(0, 3).map((t) => t.title);
  const fallback = ["搜索后点播", "自动代理直链", "零落盘播放"];
  res.json({
    items: [
      { id: "c1", title: "气泡热歌榜", items: top.length ? top : fallback },
      { id: "c2", title: "原创上升榜", items: fallback },
      { id: "c3", title: "一起听实时榜", items: fallback },
    ],
  });
});

app.get("/stream/:key", async (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const t = getLib().tracks.find((x) => x.key === key);
  if (!t) return res.status(404).json({ error: "not found" });
  return proxyAudio(req, res, t);
});

app.get("/cover/:key", async (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const t = getLib().tracks.find((x) => x.key === key);
  if (!t) return res.status(404).send("no cover");

  const file = coverFileFor(key);
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < 30 * 24 * 3600 * 1000) {
      res.setHeader("cache-control", "public, max-age=2592000");
      return res.sendFile(file);
    }
  } catch {}

  const remote = t.cover_remote;
  if (!remote) return res.status(404).send("no cover");

  try {
    const up = await upstreamGet(remote, {
      "User-Agent": UA,
      Referer: REFERER[t.platform] || REFERER.netease,
      Accept: "image/*,*/*",
    });
    if (up.statusCode !== 200) {
      up.stream.resume();
      return res.redirect(remote);
    }
    const chunks = [];
    for await (const c of up.stream) chunks.push(c);
    const buf = Buffer.concat(chunks);
    ensureDir(COVER_DIR);
    fs.writeFileSync(file, buf);
    res.setHeader("content-type", up.headers["content-type"] || "image/jpeg");
    res.setHeader("cache-control", "public, max-age=2592000");
    return res.end(buf);
  } catch {
    return res.redirect(remote);
  }
});

async function shutdown(signal) {
  console.log(`[popo] ${signal}, closing browser…`);
  try {
    await pool.stop();
  } catch {}
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const server = app.listen(PORT, async () => {
  console.log(`[popo] http://localhost:${PORT}`);
  console.log(`[popo] mode: online-proxy (zero audio on disk)`);
  try {
    await pool.start();
    const h = await pool.health();
    console.log(`[popo] browser=${h.browser} library=${getLib().tracks.length}`);
  } catch (e) {
    console.error("[popo] browser start failed:", e.message);
  }
});

server.on("close", () => pool.stop().catch(() => {}));
