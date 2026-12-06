// 生成 GitHub Pages 可用的无版权短曲（本地演示，非商业曲源）
const fs = require("fs");
const path = require("path");

const dir = path.join(__dirname, "..", "public", "assets", "music");
fs.mkdirSync(dir, { recursive: true });

function noteFreq(n) {
  return 261.6256 * Math.pow(2, n / 12);
}

function writeWav(file, { duration, pattern, bpm }) {
  const sampleRate = 22050;
  const samples = Math.floor(sampleRate * duration);
  const data = Buffer.alloc(samples * 2);
  const beatSec = 60 / bpm;

  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const beat = Math.floor(t / beatSec);
    const step = pattern[beat % pattern.length];
    const f = noteFreq(step.n);
    const local = (t % beatSec) / beatSec;
    const env = Math.min(1, local * 8) * Math.max(0, 1 - local * 0.85) * (step.v || 0.9);
    const fade = Math.min(1, t * 3) * Math.min(1, (duration - t) * 2);
    let v =
      Math.sin(2 * Math.PI * f * t) +
      Math.sin(2 * Math.PI * f * 2 * t) * 0.22 +
      Math.sin(2 * Math.PI * (f / 2) * t) * 0.15;
    if (beat % 4 === 0 && local < 0.12) {
      const kf = 90 * (1 - local * 6);
      v += Math.sin(2 * Math.PI * kf * t) * (0.3 * (1 - local * 8));
    }
    const s = Math.max(-1, Math.min(1, v * env * fade * 0.28));
    data.writeInt16LE((s * 32767) | 0, i * 2);
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

const C = 0,
  D = 2,
  E = 4,
  F = 5,
  G = 7,
  A = 9,
  B = 11;

const tracks = [
  { file: "01-evening-market.wav", bpm: 96, duration: 16, pattern: [{ n: C }, { n: E }, { n: G }, { n: E }, { n: A }, { n: G }, { n: E }, { n: C }] },
  { file: "02-subway-bubbles.wav", bpm: 110, duration: 15, pattern: [{ n: E }, { n: G }, { n: B }, { n: G }, { n: A }, { n: E }, { n: D }, { n: E }] },
  { file: "03-weekend-lazy.wav", bpm: 84, duration: 17, pattern: [{ n: C }, { n: D }, { n: E }, { n: G }, { n: E }, { n: D }, { n: C }, { n: G - 12 }] },
  { file: "04-flight-mode.wav", bpm: 100, duration: 14, pattern: [{ n: F }, { n: A }, { n: C + 12 }, { n: A }, { n: G }, { n: F }, { n: D }, { n: F }] },
  { file: "05-soft-like.wav", bpm: 88, duration: 18, pattern: [{ n: A }, { n: C + 12 }, { n: E + 12 }, { n: C + 12 }, { n: B }, { n: A }, { n: E }, { n: A }] },
  { file: "06-after-rain.wav", bpm: 92, duration: 16, pattern: [{ n: D }, { n: F }, { n: A }, { n: F }, { n: G }, { n: A }, { n: D + 12 }, { n: A }] },
];

for (const t of tracks) {
  const out = path.join(dir, t.file);
  writeWav(out, t);
  console.log("wrote", t.file, fs.statSync(out).size);
}
console.log("done ->", dir);
