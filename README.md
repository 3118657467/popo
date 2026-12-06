# POPO 气泡音乐

双模式音乐站：

| 模式 | 场景 | 能力 |
|------|------|------|
| **demo（静态）** | GitHub Pages | SoundHelix 免费演示曲（完整器乐 MP3） |
| **online（代理）** | 本地 `npm start` | 网易云搜索 + 直链代理，音频零落盘 |

> GitHub Pages **不能**跑 Node / Edge / Listen1。公开站只部署静态演示。  
> 网易云在线代理请仅在本地或自有服务器使用，不要做成公开盗链站。

## 本地（在线代理）

1. 安装 Edge + [Listen1](https://listen1.github.io/listen1/) 扩展  
2. 复制配置：

```bash
copy config.example.json config.json
# 按本机路径改 extensionPath
```

3. 启动：

```bash
npm install
npm start
```

打开 http://localhost:5190 —— 前端会自动检测到 online 模式。

## GitHub Pages（静态演示）

推送 `main` 后，Actions 会生成演示音频并发布到 **`gh-pages` 分支**。

请在网页上确认一次（只需设置一次）：

1. 打开 https://github.com/3118657467/popo/settings/pages  
2. **Build and deployment → Source** 选 **Deploy from a branch**  
3. **Branch** 选 **`gh-pages`** / **`/` (root)** → Save  
4. 等 1–2 分钟打开：https://3118657467.github.io/popo/

若 Actions 失败，到 https://github.com/3118657467/popo/actions 点最新一次 **Re-run**。

本地预览静态站：

```bash
npm run demo:audio
npx --yes serve public -p 5191
```

## 目录

- `public/` 前端（Pages 发布目录）
- `server/` 在线代理后端
- `lib/` CDP + provider 池
- `scripts/gen-demo-music.cjs` 生成演示短曲
