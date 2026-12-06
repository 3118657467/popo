// POPO：双模式
// - online：本地 Node + Listen1 代理（/api + /stream）
// - demo：GitHub Pages 静态演示（本地 WAV，无版权短曲）
let MODE = "demo"; // demo | online
let songs = [];
let libraryKeys = new Set();
let playlists = [];
let charts = [];

const moods = ["轻快", "安静", "心动", "治愈", "躁动"];
const discoverQueries = ["流行", "夜曲", "治愈", "摇滚", "民谣", "电子"];

const dailyList = document.getElementById("dailyList");
const playlistGrid = document.getElementById("playlistGrid");
const chartsEl = document.getElementById("charts");
const nowTitle = document.getElementById("nowTitle");
const nowArtist = document.getElementById("nowArtist");
const cover = document.getElementById("cover");
const playBtn = document.getElementById("play");
const prevBtn = document.getElementById("prev");
const nextBtn = document.getElementById("next");
const likeBtn = document.getElementById("likeBtn");
const barFill = document.getElementById("barFill");
const t0 = document.getElementById("t0");
const t1 = document.getElementById("t1");
const moodLabel = document.getElementById("moodLabel");
const toast = document.getElementById("toast");
const volume = document.getElementById("volume");
const audio = document.getElementById("audio");
const searchInput = document.getElementById("search");

let order = [];
let current = 0;
let liked = new Set(JSON.parse(localStorage.getItem("popo_liked") || "[]"));
let changingTrack = false;
let playRequestId = 0;
let userPaused = false;
let searchSeq = 0;
let searchAbort = null;
let addInflight = new Map(); // key -> Promise，防并发加库

const SEARCH_DEBOUNCE_MS = 700;
const ACTION_THROTTLE_MS = 1600;

function throttle(fn, wait) {
  let last = 0;
  let timer = null;
  let pendingArgs = null;
  return function throttled(...args) {
    const now = Date.now();
    const remain = wait - (now - last);
    pendingArgs = args;
    if (remain <= 0) {
      last = now;
      pendingArgs = null;
      return fn.apply(this, args);
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        const a = pendingArgs;
        pendingArgs = null;
        if (a) fn.apply(this, a);
      }, remain);
    }
    showToast("操作太快，已节流");
  };
}

function fmt(sec) {
  if (!Number.isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function showToast(text) {
  toast.hidden = false;
  toast.textContent = text;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function persistLiked() {
  localStorage.setItem("popo_liked", JSON.stringify([...liked]));
}

function setModeUi() {
  const cardTitle = document.querySelector(".sidebar-card p");
  const cardSpan = document.querySelector(".sidebar-card span");
  const sub = document.querySelector(".hero .sub");
  if (MODE === "online") {
    if (cardTitle) cardTitle.textContent = "在线代理曲库";
    if (cardSpan) cardSpan.textContent = `网易云直链 · 曲库 ${libraryKeys.size} 首`;
    if (sub) sub.textContent = "搜索网易云、点播即代理转发 —— 不落盘，直链 15 分钟缓存。";
  } else {
    if (cardTitle) cardTitle.textContent = "静态曲库";
    if (cardSpan) cardSpan.textContent = `GitHub Pages · ${(window.POPO_DEMO?.songs || []).length} 首真实音频`;
    if (sub) sub.textContent = "已内置真实曲库（320kbps mp3，可直接播放）。要搜全网请本地 npm start 开代理。";
  }
}

function renderDaily() {
  if (!songs.length) {
    dailyList.innerHTML = `<p style="padding:1rem;color:#8a8f99;margin:0">暂无歌曲。</p>`;
    return;
  }
  dailyList.innerHTML = order
    .map((songIndex, i) => {
      const song = songs[songIndex];
      const dur = song._duration ? fmt(song._duration) : song.playable === false ? "不可播" : "--:--";
      const badge =
        song.playable === false ? " · VIP" : MODE === "online" && libraryKeys.has(song.key) ? " · 已收藏" : "";
      return `
        <button type="button" class="song${songIndex === current ? " is-active" : ""}" data-index="${songIndex}">
          <span class="idx">${String(i + 1).padStart(2, "0")}</span>
          <span class="thumb" style="--a:${song.a};--b:${song.b}"></span>
          <span>
            <div class="name">${song.name || song.title}</div>
            <div class="meta">${song.artist}${badge}</div>
          </span>
          <span class="album">${song.album || ""}</span>
          <span class="meta">${dur}</span>
        </button>
      `;
    })
    .join("");
}

function renderPlaylists() {
  playlistGrid.innerHTML = playlists
    .map(
      (p, i) => `
      <button type="button" class="playlist" data-pl="${i}">
        <div class="art" style="--a:${p.a};--b:${p.b}"></div>
        <strong>${p.title}</strong>
        <span>${p.count}</span>
      </button>
    `,
    )
    .join("");
}

function renderCharts() {
  chartsEl.innerHTML = charts
    .map(
      (c) => `
      <article class="chart">
        <h3>${c.title}</h3>
        <ol>
          ${c.items.map((item, i) => `<li><b>${i + 1}</b><span>${item}</span></li>`).join("")}
        </ol>
      </article>
    `,
    )
    .join("");
}

function syncPlayUi() {
  const isPlaying = !audio.paused && !audio.ended;
  playBtn.textContent = isPlaying ? "❚❚" : "▶";
}

async function ensureInLibrary(song) {
  if (MODE !== "online") return song.key || song.id;
  const key = song.key || `netease:${String(song.id).replace(/^[a-z]+track_/, "")}`;
  if (libraryKeys.has(key)) return key;
  if (addInflight.has(key)) return addInflight.get(key);

  const p = (async () => {
    const r = await fetch("/api/library/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "netease",
        tracks: [
          {
            id: song.id || song.track_id,
            title: song.title || song.name,
            artist: song.artist,
            album: song.album,
            source_url: song.source_url,
            img_url: song.img_url,
          },
        ],
      }),
    }).then((x) => x.json());
    if (!r.ok && !r.items?.length && r.skipped !== 1) throw new Error(r.error || "入库失败");
    libraryKeys.add(key);
    song.key = key;
    song.src = `/stream/${encodeURIComponent(key)}`;
    setModeUi();
    return key;
  })().finally(() => addInflight.delete(key));

  addInflight.set(key, p);
  return p;
}

function resolveSrc(song) {
  if (MODE === "demo") return song.src;
  return `/stream/${encodeURIComponent(song.key)}`;
}

async function setSong(index, autoplay = true) {
  if (!songs.length) return;
  const requestId = ++playRequestId;
  current = ((index % songs.length) + songs.length) % songs.length;
  const song = songs[current];

  nowTitle.textContent = song.name || song.title;
  nowArtist.textContent = song.artist;
  if (song.img_url) {
    cover.style.backgroundImage = `url("${song.img_url}")`;
    cover.style.backgroundSize = "cover";
  } else {
    cover.style.backgroundImage = "";
    cover.style.background = `linear-gradient(135deg, ${song.a}, ${song.b})`;
  }
  const likeId = song.key || song.id;
  likeBtn.classList.toggle("is-on", liked.has(likeId));
  likeBtn.textContent = liked.has(likeId) ? "♥" : "♡";
  barFill.style.width = "0%";
  t0.textContent = "0:00";
  t1.textContent = song._duration ? fmt(song._duration) : "--:--";
  renderDaily();

  if (song.playable === false) {
    showToast("VIP/付费曲目，平台不给直链");
    syncPlayUi();
    return;
  }

  changingTrack = true;
  audio.pause();
  try {
    if (MODE === "online") await ensureInLibrary(song);
    if (requestId !== playRequestId) return;
    audio.src = resolveSrc(song);
    audio.load();
  } catch (err) {
    changingTrack = false;
    showToast(err.message || "准备播放失败");
    syncPlayUi();
    return;
  }

  if (!autoplay) {
    changingTrack = false;
    syncPlayUi();
    return;
  }

  userPaused = false;
  try {
    await audio.play();
    if (requestId !== playRequestId || userPaused) {
      audio.pause();
      return;
    }
    showToast(`正在播放：${song.name || song.title}`);
  } catch (err) {
    if (requestId === playRequestId) showToast("播放被拦截，请再点一次 ▶");
  } finally {
    if (requestId === playRequestId) {
      changingTrack = false;
      syncPlayUi();
    }
  }
}

async function togglePlay() {
  if (!audio.paused) {
    userPaused = true;
    playRequestId += 1;
    changingTrack = false;
    audio.pause();
    syncPlayUi();
    showToast("已暂停");
    return;
  }
  if (!audio.src) {
    await setSong(current, true);
    return;
  }
  userPaused = false;
  const requestId = ++playRequestId;
  try {
    await audio.play();
    if (requestId !== playRequestId || userPaused) audio.pause();
  } catch {
    if (requestId === playRequestId) showToast("播放失败");
  } finally {
    if (requestId === playRequestId) syncPlayUi();
  }
}

function nextSong() {
  if (!order.length) return;
  const pos = order.indexOf(current);
  setSong(order[(pos + 1) % order.length], true);
}

function prevSong() {
  if (!order.length) return;
  const pos = order.indexOf(current);
  if (audio.currentTime > 2) {
    audio.currentTime = 0;
    return;
  }
  setSong(order[(pos - 1 + order.length) % order.length], true);
}

audio.addEventListener("loadedmetadata", () => {
  if (!Number.isFinite(audio.duration)) return;
  songs[current]._duration = audio.duration;
  t1.textContent = fmt(audio.duration);
  renderDaily();
});
audio.addEventListener("timeupdate", () => {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  barFill.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
  t0.textContent = fmt(audio.currentTime);
});
audio.addEventListener("play", () => {
  if (!changingTrack) syncPlayUi();
});
audio.addEventListener("pause", () => {
  if (!changingTrack) syncPlayUi();
});
audio.addEventListener("ended", () => {
  syncPlayUi();
  if (!userPaused) nextSong();
});
audio.addEventListener("error", () => {
  showToast(MODE === "online" ? "加载失败（VIP/无直链或直链过期）" : "音频加载失败");
});

dailyList.addEventListener("click", (e) => {
  const btn = e.target.closest(".song");
  if (!btn) return;
  setSong(Number(btn.dataset.index), true);
});

playlistGrid.addEventListener("click", (e) => {
  const btn = e.target.closest(".playlist");
  if (!btn) return;
  showToast(`已开始：${playlists[Number(btn.dataset.pl)].title}`);
  if (order.length) setSong(order[Number(btn.dataset.pl) % order.length], true);
});

const playFirst = throttle(() => {
  if (order.length) setSong(order[0], true);
}, ACTION_THROTTLE_MS);
document.getElementById("playDaily").addEventListener("click", playFirst);
document.getElementById("playDailySide")?.addEventListener("click", playFirst);

document.getElementById("refreshDaily").addEventListener(
  "click",
  throttle(async () => {
    if (MODE === "online") {
      const q = discoverQueries[Math.floor(Math.random() * discoverQueries.length)];
      await loadSearch(q);
      showToast(`推荐：${q}`);
    } else {
      order = shuffle(order);
      renderDaily();
      showToast("已换一批演示曲");
    }
  }, ACTION_THROTTLE_MS),
);

document.getElementById("shuffleMood").addEventListener(
  "click",
  throttle(async () => {
    moodLabel.textContent = moods[Math.floor(Math.random() * moods.length)];
    if (MODE === "online") {
      const q = discoverQueries[Math.floor(Math.random() * discoverQueries.length)];
      await loadSearch(q);
    } else {
      order = shuffle(order);
      renderDaily();
    }
    showToast(`气泡雷达：${moodLabel.textContent}`);
  }, ACTION_THROTTLE_MS),
);

document.getElementById("vipBtn").addEventListener("click", () => {
  showToast(MODE === "online" ? "在线代理：可播曲无需 VIP" : "静态演示不需要 VIP");
});

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", async () => {
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const panel = btn.dataset.panel;
    if (panel === "mine") {
      if (MODE === "online") await loadLibraryList();
      else {
        songs = [...(window.POPO_DEMO?.songs || [])];
        order = songs.map((_, i) => i);
        renderDaily();
      }
      showToast("我的");
    } else if (panel === "home") {
      if (MODE === "online") await loadSearch(discoverQueries[0]);
      else bootDemoList();
      showToast("发现");
    } else showToast("播客占位");
  });
});

playBtn.addEventListener("click", (e) => {
  e.preventDefault();
  togglePlay();
});
prevBtn.addEventListener("click", throttle(prevSong, 400));
nextBtn.addEventListener("click", throttle(nextSong, 400));

likeBtn.addEventListener("click", () => {
  const song = songs[current];
  if (!song) return;
  const id = song.key || song.id;
  if (liked.has(id)) liked.delete(id);
  else liked.add(id);
  persistLiked();
  likeBtn.classList.toggle("is-on", liked.has(id));
  likeBtn.textContent = liked.has(id) ? "♥" : "♡";
  showToast(liked.has(id) ? "已加到我喜欢" : "已取消喜欢");
});

document.getElementById("lyricBtn").addEventListener("click", () => {
  showToast("暂无歌词");
});

volume.addEventListener("input", () => {
  audio.volume = Number(volume.value) / 100;
});
audio.volume = Number(volume.value) / 100;

document.getElementById("bar")?.addEventListener("click", (e) => {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const rect = e.currentTarget.getBoundingClientRect();
  audio.currentTime = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * audio.duration;
});

let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = searchInput.value.trim();
    if (!q) return;
    if (MODE === "online") loadSearch(q);
    else {
      const bag = (window.POPO_DEMO?.songs || []).filter((s) =>
        `${s.name} ${s.artist} ${s.album}`.toLowerCase().includes(q.toLowerCase()),
      );
      songs = bag.length ? bag : [...(window.POPO_DEMO?.songs || [])];
      order = songs.map((_, i) => i);
      renderDaily();
      showToast(bag.length ? `找到 ${bag.length} 首` : "演示库无匹配，已恢复全部");
    }
  }, SEARCH_DEBOUNCE_MS);
});

function bootDemoList() {
  const demo = window.POPO_DEMO || { songs: [], playlists: [], charts: [] };
  songs = [...demo.songs];
  playlists = demo.playlists;
  charts = demo.charts;
  order = songs.map((_, i) => i);
  renderPlaylists();
  renderCharts();
  renderDaily();
  if (songs.length) setSong(0, false);
}

async function loadLibraryList() {
  const lib = await fetch("/api/library").then((r) => r.json());
  libraryKeys = new Set((lib.tracks || []).map((t) => t.key));
  songs = (lib.tracks || []).map((t) => ({ ...t, playable: true }));
  order = songs.map((_, i) => i);
  setModeUi();
  renderDaily();
  if (songs.length) setSong(0, false);
}

async function loadSearch(q) {
  const seq = ++searchSeq;
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  showToast(`搜索：${q}`);
  try {
    const res = await fetch(`/api/search?platform=netease&q=${encodeURIComponent(q)}&limit=20`, {
      signal: searchAbort.signal,
    });
    const data = await res.json();
    if (seq !== searchSeq) return; // 过期响应丢弃
    if (res.status === 429) {
      showToast(data.hint || "搜索过快，已限流");
      return;
    }
    if (!res.ok) {
      showToast(data.error || "搜索失败");
      return;
    }
    songs = data.tracks || [];
    order = songs.map((_, i) => i);
    renderDaily();
    const lib = await fetch("/api/library").then((r) => r.json());
    if (seq !== searchSeq) return;
    libraryKeys = new Set((lib.tracks || []).map((t) => t.key));
    setModeUi();
    if (songs.length) setSong(order.find((i) => songs[i].playable !== false) ?? 0, false);
  } catch (e) {
    if (e?.name === "AbortError") return;
    if (seq === searchSeq) showToast("搜索失败");
  }
}

async function detectMode() {
  try {
    const h = await fetch("/api/health", { cache: "no-store" }).then((r) => r.json());
    if (h && h.ok && h.mode === "online-proxy") return "online";
  } catch {}
  return "demo";
}

async function boot() {
  MODE = await detectMode();
  setModeUi();
  if (MODE === "online") {
    try {
      const [pl, ch] = await Promise.all([
        fetch("/api/playlists").then((r) => r.json()),
        fetch("/api/charts").then((r) => r.json()),
      ]);
      playlists = pl.items || [];
      charts = ch.items || [];
      renderPlaylists();
      renderCharts();
      const lib = await fetch("/api/library").then((r) => r.json());
      libraryKeys = new Set((lib.tracks || []).map((t) => t.key));
      setModeUi();
      await loadSearch("流行");
      showToast("在线代理模式已连接");
    } catch (e) {
      console.error(e);
      MODE = "demo";
      setModeUi();
      bootDemoList();
      showToast("后端不可用，已切到静态演示");
    }
  } else {
    bootDemoList();
    showToast("静态演示：免费器乐曲，点 ▶ 即可");
  }
}

boot();
