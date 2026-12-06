# POPO 气泡音乐

双模式音乐站：

| 模式 | 场景 | 能力 |
|------|------|------|
| **demo（静态）** | GitHub Pages | 自建无版权短曲，可点播 |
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

仓库推送到 GitHub 后：

1. Settings → Pages → Source 选 **GitHub Actions**
2. 推送 `main` 会自动部署 `public/`
3. 地址形如：`https://<你的用户名>.github.io/popo/`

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
