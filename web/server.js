/**
 * MyZLM MC 配套网站后端（零依赖，纯 Node.js）
 *
 *  - /api/mc/status  自动探测配置的候选地址，挑出在线线路，返回当前最佳地址 + 全部线路状态
 *  - /api/status     同上（本地前端兼容入口）
 *  - /              仪表盘静态页
 *
 * 地址不再写死：候选地址来自 addresses.json（可选）或环境变量 MC_ADDRESSES，
 * 都没配则用内置默认。后端逐个做 Server List Ping，谁在线就用谁。
 * 家里局域网访客自动拿内网地址，外网访客自动拿公网隧道地址。
 */
'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');

// ---------- 配置 ----------
const CONFIG = {
  webPort: Number(process.env.WEB_PORT || 3000),
  cacheMs: Number(process.env.STATUS_CACHE_MS || 8000),
  probeTimeout: Number(process.env.PROBE_TIMEOUT_MS || 4000),
};

// 内置默认候选（addresses.json / 环境变量 未配置时兜底）
const DEFAULT_CANDIDATES = [
  { label: '局域网', address: '192.168.10.167:25565' },
  { label: 'ChmlFrp（国内）', address: '8.134.162.189:8437' },
  { label: 'playit（备用）', address: 'stamina-stoves.tun.ply.gg:4671' },
];

function parseAddr(str) {
  const s = String(str).trim().replace(/^\w+:\/\//, ''); // 去掉 http:// 之类
  const i = s.lastIndexOf(':');
  if (i <= 0) return { host: s, port: 25565 };
  const port = parseInt(s.slice(i + 1), 10);
  return { host: s.slice(0, i), port: isNaN(port) ? 25565 : port };
}

// 候选地址来源优先级：环境变量 MC_ADDRESSES > addresses.json > 内置默认
//   环境变量格式："标签=host:port,标签2=host:port"  例：局域网=192.168.1.5:25565,ChmlFrp=8.134.162.189:8437
function loadCandidates() {
  if (process.env.MC_ADDRESSES) {
    const list = process.env.MC_ADDRESSES.split(',').map((part) => {
      const eq = part.indexOf('=');
      const label = eq > -1 ? part.slice(0, eq).trim() : '线路';
      const address = (eq > -1 ? part.slice(eq + 1) : part).trim();
      return { label, address, ...parseAddr(address) };
    }).filter((c) => c.host);
    if (list.length) return list;
  }
  const file = path.join(__dirname, 'addresses.json');
  if (fs.existsSync(file)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list = (cfg.candidates || []).map((c) => ({ ...c, ...parseAddr(c.address) }))
        .filter((c) => c.host);
      if (list.length) return list;
    } catch (e) {
      console.warn('[web] addresses.json 解析失败，使用默认候选:', e.message);
    }
  }
  return DEFAULT_CANDIDATES.map((c) => ({ ...c, ...parseAddr(c.address) }));
}

let candidates = loadCandidates();

// ---------- Server List Ping（MC 服务器列表协议）----------
function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function frame(body) {
  return Buffer.concat([writeVarInt(body.length), body]);
}

function flattenMotd(component) {
  if (component == null) return '';
  if (typeof component === 'string') return component;
  let text = component.text || '';
  if (Array.isArray(component.extra)) {
    text += component.extra.map(flattenMotd).join('');
  }
  return text;
}

function mcPing(host, port, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const started = Date.now();
    let buf = Buffer.alloc(0);
    let packetLength = -1;
    let latency = 0;
    let done = false;

    const fail = (err) => {
      if (done) return; done = true;
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(timeout);
    socket.on('timeout', () => fail(new Error('连接超时')));
    socket.on('error', fail);

    const addrBuf = Buffer.from(host, 'utf8');
    const handshake = Buffer.concat([
      writeVarInt(0x00),                       // Packet ID: Handshake
      writeVarInt(0x2EE),                      // Protocol version（探测用，现代版本即可）
      writeVarInt(addrBuf.length), addrBuf,    // server address
      (() => { const p = Buffer.alloc(2); p.writeUInt16BE(port); return p; })(),
      writeVarInt(0x01),                       // Next state: Status
    ]);
    socket.write(frame(handshake));
    socket.write(frame(writeVarInt(0x00)));    // Status Request

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (latency === 0) latency = Date.now() - started;

      if (packetLength === -1) {
        let numRead = 0, result = 0, read;
        do {
          if (numRead >= buf.length) return;
          read = buf[numRead++];
          result |= (read & 0x7f) << (7 * (numRead - 1));
        } while (read & 0x80);
        packetLength = result;
        buf = buf.subarray(numRead);
      }
      if (buf.length < packetLength) return;

      let body = buf.subarray(0, packetLength);
      if (done) return; done = true;
      socket.destroy();

      let numRead = 0, read;
      do { read = body[numRead++]; } while (read & 0x80);
      body = body.subarray(numRead);

      let strLen = 0; numRead = 0;
      do { read = body[numRead++]; strLen |= (read & 0x7f) << (7 * (numRead - 1)); } while (read & 0x80);
      body = body.subarray(numRead);

      try {
        const json = JSON.parse(body.subarray(0, strLen).toString('utf8'));
        resolve({
          online: true,
          latency,
          version: (json.version && json.version.name) || '未知',
          protocol: (json.version && json.version.protocol) || 0,
          motd: flattenMotd(json.description),
          players: {
            online: (json.players && json.players.online) || 0,
            max: (json.players && json.players.max) || 0,
            sample: (json.players && json.players.sample
              ? json.players.sample.map((p) => ({ name: p.name, uuid: p.id || p.uuid }))
              : []),
          },
          favicon: json.favicon || null,
          queriedAt: new Date().toISOString(),
        });
      } catch (e) {
        fail(new Error('状态数据解析失败'));
      }
    });
  });
}

// 探测单条候选线路
async function probeCandidate(c) {
  try {
    const status = await mcPing(c.host, c.port, CONFIG.probeTimeout);
    return {
      address: c.address, label: c.label, online: true,
      latency: status.latency, version: status.version, status,
    };
  } catch (e) {
    return { address: c.address, label: c.label, online: false, error: e.message };
  }
}

// 并发探测全部候选；按配置顺序选第一条在线线路为“当前地址”
async function probeAll() {
  const results = await Promise.all(candidates.map(probeCandidate));
  const best = results.find((r) => r.online) || null;
  return { results, best };
}

// ---------- HTTP ----------
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

let statusCache = { data: null, at: 0 };

function send(res, code, body, type) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*', // 便于 GitHub Pages 跨域调用
  });
  res.end(body);
}

async function buildStatus() {
  const { results, best } = await probeAll();
  const lines = results.map((r) => ({
    address: r.address,
    label: r.label,
    online: r.online,
    latency: r.online ? r.latency : null,
  }));

  if (best) {
    return {
      online: true,
      address: best.address,                 // 前端自动显示这个，不再写死
      addressLabel: best.label,
      candidates: lines,
      latency: best.latency,
      version: best.status.version,
      protocol: best.status.protocol,
      motd: best.status.motd,
      players: best.status.players,
      favicon: best.status.favicon,
      queriedAt: new Date().toISOString(),
    };
  }
  return {
    online: false,
    address: candidates[0] ? candidates[0].address : '',
    candidates: lines,
    error: '所有线路均不在线',
    queriedAt: new Date().toISOString(),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/mc/status' || url.pathname === '/api/status') {
    if (statusCache.data && Date.now() - statusCache.at < CONFIG.cacheMs) {
      return send(res, 200, JSON.stringify(statusCache.data));
    }
    try {
      const data = await buildStatus();
      statusCache = { data, at: Date.now() };
      return send(res, 200, JSON.stringify(data));
    } catch (e) {
      return send(res, 200, JSON.stringify({
        online: false, address: '', candidates: [], error: e.message,
        queriedAt: new Date().toISOString(),
      }));
    }
  }

  // 静态文件
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(file).replace(/^([.][.][\\/])+/, '');
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(full, (err, data) => {
    if (err) return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
    send(res, 200, data, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
  });
});

server.listen(CONFIG.webPort, () => {
  console.log(`[web] 网站已启动: http://localhost:${CONFIG.webPort}`);
  console.log(`[web] 候选线路(${candidates.length}):`);
  candidates.forEach((c, i) => console.log(`  ${i + 1}. ${c.label}  ${c.address}`));
  console.log('[web] 启动时探测一次，结果缓存 ' + CONFIG.cacheMs + 'ms');
  buildStatus().then((d) => {
    console.log(`[web] 当前在线线路: ${d.online ? d.address + ' (' + d.addressLabel + ')' : '无'}`);
  });
});
