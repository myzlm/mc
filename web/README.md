# MyZLM MC 配套网站

纯 Node.js（零依赖）实现，与 MC 服务器实时联动：

- **服务器地址自动获取**：后端按 `addresses.json` 里的候选线路逐个探测（Server List Ping），谁在线就把谁作为当前地址展示给访客——不用再手动改地址
- 家里局域网访客自动拿到内网地址（最快），外网访客自动拿到公网隧道地址
- 仪表盘显示所有候选线路的实时状态，点击任意在线线路即可复制其地址
- 在线状态、版本、MOTD、延迟、在线玩家，15 秒自动刷新

## 启动

双击 `启动网站.bat`，浏览器打开 http://localhost:3000

## 地址配置（关键：只改一处）

编辑 `addresses.json`：

```json
{
  "candidates": [
    { "label": "局域网", "address": "192.168.10.167:25565" },
    { "label": "ChmlFrp（国内）", "address": "8.134.162.189:8437" },
    { "label": "playit（备用）", "address": "stamina-stoves.tun.ply.gg:4671" }
  ]
}
```

- 后端**按此顺序**取第一条在线线路作为展示地址，把最快的放前面
- 换隧道 / 换 IP：只改这个文件的 `address`，无需改 HTML 或 bat
- 局域网 IP 会随网络变化，可用 `局域网速联.bat` 查当前真实 IP 后更新这里

## 环境变量（可选覆盖）

| 变量 | 说明 | 默认 |
|---|---|---|
| `WEB_PORT` | 网站端口 | 3000 |
| `MC_ADDRESSES` | 临时覆盖候选线路，格式 `标签=地址,标签=地址` | 读 addresses.json |
| `STATUS_CACHE_MS` | 状态缓存毫秒数 | 8000 |
| `PROBE_TIMEOUT_MS` | 单条线路探测超时毫秒 | 4000 |

> `MC_HOST`/`MC_PORT`/`PUBLIC_IP` 旧变量已废弃（地址改为自动探测），设置了会被忽略。

## API

- `GET /api/mc/status`（或 `/api/status`）：返回当前在线地址、候选线路状态、版本、玩家等，供本地页和 GitHub Pages 页使用，已开启跨域。

局域网好友访问：`http://你的内网IP:3000`（首次启动 Windows 防火墙需放行 node/3000 端口）。
