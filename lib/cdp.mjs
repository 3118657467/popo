// 极简 CDP 客户端：启动/接管 Edge，开标签页，在 Listen1 页面上下文里跑 JS
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function connectBrowser(opts) {
  const {
    edgePath, extensionPath, extensionId, profileDir,
    debugPort = 9350, attachPort = null, headless = true,
  } = opts;

  let wsUrl = null;

  // 1) 接管模式：已有带 --remote-debugging-port 的浏览器
  if (attachPort) {
    wsUrl = await waitVersion(attachPort);
    if (!wsUrl) throw new Error(`接管失败：127.0.0.1:${attachPort} 没有 CDP（浏览器用 --remote-debugging-port 启动过吗）`);
    console.log(`[cdp] 接管已运行浏览器 :${attachPort}`);
  }

  let child = null;
  if (!wsUrl) {
    const port = debugPort;
    // 关键：--load-extension 在同一 profile 上第二次启动会失效（Edge 会跳过已注册扩展），
    // 所以没指定 profileDir 时每次都用全新目录。
    const profile = profileDir || path.join(os.tmpdir(), `l1sync-profile-${port}-${Date.now()}`);
    fs.mkdirSync(profile, { recursive: true });

    if (!fs.existsSync(edgePath)) throw new Error(`找不到浏览器: ${edgePath}`);
    if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
      throw new Error(`扩展目录不对（缺 manifest.json）: ${extensionPath}`);
    }

    // 参数保持最小集：多带参数会让 Edge 拒绝 --load-extension（实测）
    const args = [];
    if (headless) args.push('--headless=new', '--disable-gpu');
    args.push(
      '--no-first-run', '--no-default-browser-check',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--load-extension=${extensionPath}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      'about:blank',
    );

    child = spawn(edgePath, args, { stdio: 'ignore', windowsHide: true });
    wsUrl = await waitVersion(port);
    if (!wsUrl) throw new Error(`浏览器 CDP 未起来（端口 ${port}）`);
    console.log(`[cdp] 启动浏览器 :${port}  headless=${headless}  profile=${profile}`);
  }

  const c = new Cdp(wsUrl);
  await c.open();

  // 等扩展真正注册进浏览器（扩展没加载完就开扩展页 -> chrome-error://chromewebdata）
  const extReady = await waitExtension(c, extensionId);
  if (!extReady) throw new Error(`扩展 ${extensionId} 没有加载（检查 extensionPath 与 --load-extension 是否生效）`);

  // 打开 Listen1 页面 —— 它是 provider 代码的唯一运行环境
  const pageUrl = `chrome-extension://${extensionId}/listen1.html`;
  let targetId = null;
  let sessionId = null;
  let lastErr = '';
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const created = await c.send('Target.createTarget', { url: pageUrl });
      targetId = created.targetId;
      const attached = await c.send('Target.attachToTarget', { targetId, flatten: true });
      sessionId = attached.sessionId;
      c.sessionId = sessionId;
      await c.send('Runtime.enable', {}, sessionId);
      await sleep(3500);  // 等 Angular 起来、provider 脚本注入完成

      const href = await c.eval(`String(location.href)`);
      if (typeof href === 'string' && href.startsWith('chrome-extension://')) break;
      lastErr = String(href);
      try { await c.send('Target.closeTarget', { targetId }); } catch {}
      targetId = null;
    } catch (e) {
      lastErr = e.message;
    }
    console.log(`[cdp] 打开扩展页第 ${attempt} 次失败(${lastErr})，重试…`);
    await sleep(1200);
  }
  if (!targetId) throw new Error(`Listen1 页面没打开成功：${lastErr}`);
  console.log(`[cdp] Listen1 页面已就绪 ${pageUrl}`);
  const hasProvider = await c.eval(`(() => { try { return typeof netease; } catch(e) { return String(e); } })()`);
  if (hasProvider !== 'function') throw new Error(`provider 不可用：${hasProvider}`);

  return { cdp: c, child, pageUrl, close: async () => {
    try { await c.send('Target.closeTarget', { targetId }); } catch {}
    try { child && child.kill(); } catch {}
  } };
}

/** 轮询直到浏览器里出现该扩展的 target（background/页面），说明扩展已注册 */
async function waitExtension(c, extensionId, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const { targetInfos } = await c.send('Target.getTargets');
      if (targetInfos.some((t) => String(t.url || '').includes(extensionId))) return true;
    } catch {}
    await sleep(400);
  }
  return false;
}

async function waitVersion(port, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) {
        const j = await r.json();
        return j.webSocketDebuggerUrl;
      }
    } catch {}
    await sleep(300);
  }
  return null;
}

class Cdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.sessionId = null; }
  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve(this);
      ws.onerror = () => reject(new Error('CDP websocket 错误'));
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
        }
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  /** 在页面里求值（支持 await 异步表达式），返回 JS 值 */
  async eval(expression, timeoutMs = 60000) {
    const p = this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    }, this.sessionId);
    const r = await Promise.race([p, sleep(timeoutMs).then(() => ({ __timeout: true }))]);
    if (r && r.__timeout) return { __err: `evaluate timeout ${timeoutMs}ms` };
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
      return { __err: String(d).slice(0, 500) };
    }
    return r.result?.value;
  }
  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' }, this.sessionId);
    if (r?.data) fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
}
