// 把本地已下载的真歌导入 GitHub Pages 静态目录
// 用法: node scripts/import-local-music.mjs [源library.json路径]
//
// 做三件事:
//   1. 从源曲库挑指定的歌，拷到 public/assets/music/local/ 并重命名为 ASCII 文件名
//      （避免中文/日文文件名在 Pages 上的 URL 编码问题）
//   2. 生成 public/demo-catalog.js，把静态曲库指向这些真 mp3
//   3. 不动 public/assets/music/song-*.mp3（演示曲）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SRC_LIB =
  process.argv[2] ||
  "C:\\Users\\xiaoyangfeng\\Documents\\deepseek-harness\\default-workspace\\music-site\\library.json";
const SRC_MEDIA = path.resolve(path.dirname(SRC_LIB), "media");
const OUT_DIR = path.join(ROOT, "public", "assets", "music", "local");
const CATALOG = path.join(ROOT, "public", "demo-catalog.js");

// 挑这 10 首：命中率高、体积适中、风格分散
const PICK = [
  "netease:5257138",    // 周杰伦 - 屋顶
  "netease:64517",      // 陈奕迅 - 富士山下(Live)
  "netease:110191",     // 刘德华 - 暗里着迷
  "netease:386844",     // 万能青年旅店 - 杀死那个石家庄人
  "netease:31445772",   // 陈鸿宇 - 理想三旬
  "netease:1334295185", // 邵帅 - 写给黄淮
  "netease:478507889",  // dylanf - 卡农（经典钢琴版）
  "netease:34341360",   // Richard Clayderman - 梦中的婚礼
  "netease:524543708",  // 何茂林 - 千与千寻 主题曲
  "netease:1893321422", // 轻音乐馆 - 大鱼 (钢琴)
];

const PALETTE = [
  ["#ff7a93", "#ffd0da"], ["#6ec8ff", "#d8f0ff"], ["#1ec8a5", "#c9f5ea"],
  ["#ffb454", "#ffe2b8"], ["#b388ff", "#e8dcff"], ["#ff6b6b", "#ffd4d4"],
  ["#4aa8ff", "#b9ddff"], ["#ff9f43", "#ffe0b5"], ["#2bd4c4", "#c4f5f0"],
  ["#c17bff", "#ecd9ff"],
];

const lib = JSON.parse(fs.readFileSync(SRC_LIB, "utf8"));
const byKey = new Map(lib.tracks.map((t) => [t.key, t]));

fs.mkdirSync(OUT_DIR, { recursive: true });

const songs = [];
const playlists = {};
let idx = 0;
let totalBytes = 0;

for (const key of PICK) {
  const t = byKey.get(key);
  if (!t) { console.warn(`[skip] 库里没有 ${key}`); continue; }
  if (!t.file) { console.warn(`[skip] ${key} 没有 file 字段`); continue; }
  const src = path.join(SRC_MEDIA, t.file);
  if (!fs.existsSync(src)) { console.warn(`[skip] 文件不存在 ${src}`); continue; }

  idx += 1;
  const n = String(idx).padStart(2, "0");
  const fileName = `track-${n}.mp3`;
  const dest = path.join(OUT_DIR, fileName);
  fs.copyFileSync(src, dest);

  const size = fs.statSync(dest).size;
  totalBytes += size;
  // 320kbps CBR 估算时长（够展示用，真时长由浏览器 loadedmetadata 覆盖）
  const duration = Math.round((size * 8) / 320000);

  const [a, b] = PALETTE[(idx - 1) % PALETTE.length];
  songs.push({
    id: `local${idx}`,
    key: `local:${idx}`,
    name: t.title,
    title: t.title,
    artist: t.artist,
    album: t.album || "",
    src: `./assets/music/local/${fileName}`,
    playable: true,
    a,
    b,
    _duration: duration,
    _bytes: size,
    _source: t.source_url || "",
  });

  const pl = t.playlist || "其他";
  (playlists[pl] = playlists[pl] || []).push(t.title);
  console.log(`✓ ${fileName}  ${t.artist} - ${t.title}  ${(size / 1048576).toFixed(2)}MB`);
}

// 静态曲库：真歌 + 原有演示曲说明
const catalog = {
  songs,
  playlists: [
    { id: "pl1", title: "民谣与独立", count: `${(playlists["民谣"] || []).length} 首`, a: "#ff5d7a", b: "#ffb4c4" },
    { id: "pl2", title: "钢琴与纯音乐", count: `${(playlists["钢琴"] || []).length + (playlists["轻音乐"] || []).length} 首`, a: "#4aa8ff", b: "#b9ddff" },
    { id: "pl3", title: "华语经典", count: `${(playlists["粤语经典"] || []).length + (playlists["陈奕迅"] || []).length} 首`, a: "#1ec8a5", b: "#a8f0de" },
    { id: "pl4", title: "全部", count: `${songs.length} 首`, a: "#ff9f43", b: "#ffe0b5" },
  ],
  charts: [
    { id: "c1", title: "气泡热歌榜", items: songs.slice(0, 3).map((s) => s.title) },
    { id: "c2", title: "钢琴精选", items: songs.filter((s) => /钢琴|卡农|梦中的婚礼|千与千寻/.test(s.title)).slice(0, 3).map((s) => s.title) },
    { id: "c3", title: "民谣夜听", items: songs.filter((s) => /民谣/.test(s._source) || /理想三旬|写给黄淮|石家庄/.test(s.title)).slice(0, 3).map((s) => s.title) },
  ],
};

const js = `// GitHub Pages 静态曲库 —— 由 scripts/import-local-music.mjs 生成，勿手改
// 数据来源: 本地 Listen1 provider 取直链后下载的真实音频（320kbps mp3）
// 生成时间: ${new Date().toISOString()}
// 共 ${songs.length} 首 / ${(totalBytes / 1048576).toFixed(1)} MB
window.POPO_DEMO = ${JSON.stringify(catalog, null, 2)};
`;
fs.writeFileSync(CATALOG, js, "utf8");

// 清理：上一轮生成但这次没选中的 track-NN.mp3
const keep = new Set(songs.map((s) => path.basename(s.src)));
for (const f of fs.readdirSync(OUT_DIR)) {
  if (/^track-\d+\.mp3$/.test(f) && !keep.has(f)) {
    fs.unlinkSync(path.join(OUT_DIR, f));
    console.log(`- 清掉多余文件 ${f}`);
  }
}

console.log(`\n完成: ${songs.length} 首, 共 ${(totalBytes / 1048576).toFixed(1)} MB -> ${OUT_DIR}`);
console.log(`曲库清单 -> ${CATALOG}`);
