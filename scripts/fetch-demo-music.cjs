// 下载可公开试听的免费演示曲（SoundHelix），用于 GitHub Pages 静态站
// 不是网易云曲库；比程序生成的纯正弦波更接近「真歌」听感
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");

const dir = path.join(__dirname, "..", "public", "assets", "music");
fs.mkdirSync(dir, { recursive: true });

const tracks = [
  { file: "song-1.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3" },
  { file: "song-2.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3" },
  { file: "song-3.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3" },
  { file: "song-4.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-4.mp3" },
  { file: "song-5.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-5.mp3" },
  { file: "song-6.mp3", url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-6.mp3" },
];

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(url, { headers: { "User-Agent": "popo-demo-fetcher" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location, dest).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} ${url}`));
      }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve(fs.statSync(dest).size)));
      out.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(120000, () => req.destroy(new Error("timeout")));
  });
}

(async () => {
  // 只清演示曲（song-N.mp3 与 *.wav），**不要动 local/ 子目录里的真歌**
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    if (!fs.statSync(full).isFile()) continue;
    if (/^song-\d+\.mp3$/i.test(f) || /\.wav$/i.test(f)) fs.unlinkSync(full);
  }
  for (const t of tracks) {
    const dest = path.join(dir, t.file);
    process.stdout.write(`fetch ${t.file} ... `);
    const size = await download(t.url, dest);
    console.log(`${(size / 1048576).toFixed(2)} MB`);
  }
  console.log("done ->", dir);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
