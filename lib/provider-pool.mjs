// Listen1 provider 池：单例 headless Edge + 串行队列 + 直链缓存 + single-flight
import { connectBrowser } from './cdp.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CACHE_TTL_MS = 15 * 60 * 1000;
const CALL_GAP_MS = 700; // CDP 调用间隔，防风控
const BOOTSTRAP_TIMEOUT_MS = 25000;
const HEAL_INTERVAL_MS = 30_000;
const HEAL_BACKOFF = [2000, 5000, 10000];
const WINDOW_MS = 60_000;
const MAX_SEARCH_PER_WINDOW = 20;
const MAX_BOOTSTRAP_PER_WINDOW = 30;

export function createProviderPool(cfg) {
  const cache = new Map();      // key -> { url, bitrate, exp }
  const inflight = new Map();   // key -> Promise
  const searchHits = [];        // timestamps
  const bootstrapHits = [];
  let queue = Promise.resolve();
  let queueDepth = 0;
  let browser = null;           // { cdp, child, close }
  let started = false;
  let healTimer = null;
  let healFails = 0;
  let starting = null;

  function pruneWindow(arr) {
    const cut = Date.now() - WINDOW_MS;
    while (arr.length && arr[0] < cut) arr.shift();
  }

  function assertWindow(arr, max, kind) {
    pruneWindow(arr);
    if (arr.length >= max) {
      const err = new Error(`rate-limit:${kind}`);
      err.code = 'RATE_LIMIT';
      err.retryAfterMs = Math.max(200, WINDOW_MS - (Date.now() - arr[0]));
      throw err;
    }
    arr.push(Date.now());
  }

  function enqueue(fn) {
    queueDepth += 1;
    const run = queue.then(async () => {
      try {
        return await fn();
      } finally {
        await sleep(CALL_GAP_MS);
        queueDepth = Math.max(0, queueDepth - 1);
      }
    });
    // 不让单个失败打断队列
    queue = run.catch(() => {});
    return run;
  }

  async function ensureBrowser() {
    if (browser?.cdp) return browser;
    if (starting) return starting;
    starting = (async () => {
      browser = await connectBrowser({
        edgePath: cfg.edgePath,
        extensionPath: cfg.extensionPath,
        extensionId: cfg.extensionId,
        profileDir: cfg.profileDir || null,
        debugPort: cfg.debugPort || 9350,
        attachPort: cfg.attachPort || null,
        headless: cfg.headless !== false,
      });
      healFails = 0;
      return browser;
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  async function probeBrowser(timeoutMs = 1000) {
    if (!browser?.cdp) return false;
    try {
      const p = browser.cdp.send('Browser.getVersion');
      const r = await Promise.race([
        p,
        sleep(timeoutMs).then(() => ({ __timeout: true })),
      ]);
      return !r?.__timeout && !!r?.product;
    } catch {
      return false;
    }
  }

  async function restartBrowser(reason = '') {
    console.log(`[provider] 重启浏览器${reason ? `: ${reason}` : ''}`);
    cache.clear();
    inflight.clear();
    try { await browser?.close?.(); } catch {}
    browser = null;
    const delay = HEAL_BACKOFF[Math.min(healFails, HEAL_BACKOFF.length - 1)];
    healFails += 1;
    if (healFails > 3) {
      console.error('[provider] 连续重启超过 3 次，暂停自愈，等待下次请求再试');
      return;
    }
    await sleep(delay);
    try {
      await ensureBrowser();
      console.log('[provider] 浏览器已恢复');
    } catch (e) {
      console.error('[provider] 重启失败:', e.message);
    }
  }

  function startHealLoop() {
    if (healTimer) return;
    healTimer = setInterval(async () => {
      if (!started) return;
      const ok = await probeBrowser(1000);
      if (!ok) await restartBrowser('探活失败');
      else healFails = 0;
    }, HEAL_INTERVAL_MS);
    // 不阻止进程退出
    if (typeof healTimer.unref === 'function') healTimer.unref();
  }

  async function start() {
    if (started) return;
    started = true;
    await ensureBrowser();
    startHealLoop();
  }

  async function stop() {
    started = false;
    if (healTimer) { clearInterval(healTimer); healTimer = null; }
    try { await browser?.close?.(); } catch {}
    browser = null;
    cache.clear();
    inflight.clear();
  }

  async function evalInPage(expression, timeoutMs = 60000) {
    const b = await ensureBrowser();
    const r = await enqueue(() => b.cdp.eval(expression, timeoutMs));
    if (r && r.__err) throw new Error(r.__err);
    return r;
  }

  function toProviderTrack(track) {
    // bootstrap_track 需要 Listen1 形态的曲目对象
    return {
      id: track.track_id || track.id,
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      source: track.platform || track.source || 'netease',
      source_url: track.source_url || '',
      img_url: track.cover_remote || track.img_url || '',
    };
  }

  async function doFetchUrl(platform, track) {
    try {
      assertWindow(bootstrapHits, MAX_BOOTSTRAP_PER_WINDOW, 'bootstrap');
    } catch (e) {
      return { ok: false, reason: e.message || 'rate-limit:bootstrap', retryAfterMs: e.retryAfterMs };
    }
    const t = toProviderTrack(track);
    const expr = `(async () => {
  const P = ${platform};
  return await new Promise((res) => {
    let done = false; const fin = v => { if(!done){done=true;res(v);} };
    try {
      P.bootstrap_track(${JSON.stringify(t)},
        s => fin({ ok: !!s?.url, url: s?.url, bitrate: s?.bitrate }),
        () => fin({ ok: false, reason: 'no-url' }));
    } catch(e) { fin({ ok:false, reason:String(e) }); }
    setTimeout(() => fin({ ok:false, reason:'timeout' }), ${BOOTSTRAP_TIMEOUT_MS});
  });
})()`;
    try {
      const r = await evalInPage(expr, BOOTSTRAP_TIMEOUT_MS + 5000);
      if (!r || !r.ok || !r.url) {
        return { ok: false, reason: r?.reason || 'no-url' };
      }
      return { ok: true, url: r.url, bitrate: r.bitrate || null };
    } catch (e) {
      // 页面挂了就触发自愈，让下次重试有机会
      if (/timeout|WebSocket|Target closed|CDP/i.test(String(e.message))) {
        restartBrowser(e.message).catch(() => {});
      }
      return { ok: false, reason: String(e.message || e) };
    }
  }

  function getTrackUrl(platform, track) {
    const key = track.key || `${platform}:${String(track.track_id || track.id || '').replace(/^[a-z]+track_/, '')}`;
    const hit = cache.get(key);
    if (hit && hit.exp > Date.now() && hit.url) {
      return Promise.resolve({ ok: true, url: hit.url, bitrate: hit.bitrate, cached: true });
    }
    if (inflight.has(key)) return inflight.get(key);

    const p = doFetchUrl(platform, track)
      .then((r) => {
        if (r.ok && r.url) {
          cache.set(key, { url: r.url, bitrate: r.bitrate, exp: Date.now() + CACHE_TTL_MS });
        }
        return { ...r, cached: false };
      })
      .finally(() => inflight.delete(key));

    inflight.set(key, p);
    return p;
  }

  function invalidate(key) {
    cache.delete(key);
    inflight.delete(key);
  }

  async function search(platform, keyword, page = 1, limit = 20) {
    assertWindow(searchHits, MAX_SEARCH_PER_WINDOW, 'search');
    const type = '0';
    const expr = `(async () => {
  const P = ${platform};
  const url = 'http://localhost/song?keywords=' + encodeURIComponent(${JSON.stringify(keyword)})
            + '&curpage=' + ${JSON.stringify(String(page))} + '&type=' + ${JSON.stringify(type)};
  return await new Promise((res) => {
    try { P.search(url).success(r => res(r)); } catch (e) { res({ __err: String(e) }); }
    setTimeout(() => res({ __err: 'timeout' }), 25000);
  });
})()`;
    const r = await evalInPage(expr, 30000);
    if (!r || r.__err) throw new Error(r?.__err || 'search failed');
    const result = Array.isArray(r.result) ? r.result : [];
    const sliced = result.slice(0, limit);
    return {
      platform,
      total: Number(r.total) || sliced.length,
      tracks: sliced,
      rawType: r.type,
    };
  }

  async function health() {
    const up = await probeBrowser(1000);
    pruneWindow(searchHits);
    pruneWindow(bootstrapHits);
    return {
      browser: up ? 'up' : 'down',
      queue: queueDepth,
      cacheSize: cache.size,
      limits: {
        callGapMs: CALL_GAP_MS,
        searchPerMin: `${searchHits.length}/${MAX_SEARCH_PER_WINDOW}`,
        bootstrapPerMin: `${bootstrapHits.length}/${MAX_BOOTSTRAP_PER_WINDOW}`,
      },
    };
  }

  return {
    start,
    stop,
    getTrackUrl,
    search,
    invalidate,
    health,
    get queueDepth() { return queueDepth; },
    get cacheSize() { return cache.size; },
  };
}
