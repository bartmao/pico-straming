import http from 'node:http';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { H264ToFmp4Muxer } from './h264-fmp4.mjs';
import { PicoAdb, QUALITY_PRESETS } from './pico-adb.mjs';
import { repairFmp4 } from './repair-fmp4.mjs';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = Number(process.env.PORT || 8099);
const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT || 8098);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const pico = new PicoAdb();

let currentQuality = 'smooth';
let currentStatus = {
  online: false,
  serial: pico.activeSerial,
  model: pico.model,
  physicalWidth: 4320,
  physicalHeight: 2160,
  foreground: '',
  awake: false,
};

const clients = new Set();
let recordProc = null;
let stopIdleTimer = null;
let restartTimer = null;
let cachedInit = null;
let cachedCodec = 'avc1.640028';
let cachedGop = []; // fragments starting from latest IDR keyframe
let framesInWindow = 0;
let measuredFps = 0;

const RECORD_DIR = '/tmp/pico-recordings';
fs.mkdirSync(RECORD_DIR, { recursive: true });
let recStream = null;
let recFile = null;
let recStartedAt = 0;
let recWaitingKey = false;

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function wsSendText(socket, obj) {
  if (socket.destroyed) return;
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')));
}

function wsSendBinary(socket, buf, isKeyFrame = false) {
  if (socket.destroyed) return;
  // Never drop mid-GOP P-frames unless severely backed up; if we drop, wait for next IDR
  if (!isKeyFrame && socket.writableLength > 2_000_000) {
    socket._waitingKey = true;
    return;
  }
  socket.write(encodeWsFrame(0x2, buf));
}

const muxer = new H264ToFmp4Muxer({
  width: QUALITY_PRESETS[currentQuality].width,
  height: QUALITY_PRESETS[currentQuality].height,
  onInit(initSeg, codec) {
    cachedInit = initSeg;
    cachedCodec = codec;
    cachedGop = [];
    const preset = QUALITY_PRESETS[currentQuality];
    for (const client of clients) {
      wsSendText(client, {
        type: 'init',
        codec,
        width: preset.width,
        height: preset.height,
        quality: currentQuality,
      });
      wsSendBinary(client, initSeg, true);
      client._sentInit = true;
      client._waitingKey = true;
    }
    if (recStream) {
      recStream.write(initSeg);
      recWaitingKey = true;
    }
  },
  onFragment(frag, isKeyFrame) {
    framesInWindow++;
    if (isKeyFrame) {
      cachedGop = [frag];
    } else if (cachedGop.length < 120) {
      cachedGop.push(frag);
    }

    for (const client of clients) {
      if (!client._sentInit) continue;
      if (client._waitingKey && !isKeyFrame) continue;
      client._waitingKey = false;
      wsSendBinary(client, frag, isKeyFrame);
    }

    if (recStream) {
      if (recWaitingKey) {
        if (isKeyFrame) {
          recWaitingKey = false;
          recStream.write(frag);
        }
      } else {
        recStream.write(frag);
      }
    }
  },
});

async function startCapture() {
  if (recordProc) return;
  const online = await pico.resolveSerial();
  if (!online) {
    scheduleRestart(2000);
    return;
  }

  const preset = QUALITY_PRESETS[currentQuality] || QUALITY_PRESETS.standard;
  muxer.reset(preset.width, preset.height);
  cachedInit = null;
  cachedGop = [];

  const { child } = pico.spawnScreenRecord(currentQuality);
  recordProc = child;
  console.log(`[stream] started screenrecord ${preset.width}x${preset.height} @ ${preset.bitrate}bps on ${pico.activeSerial}`);

  child.stdout.on('data', (chunk) => {
    muxer.push(chunk);
  });

  child.stderr.on('data', (d) => {
    const msg = d.toString().trim();
    if (msg) console.warn('[stream stderr]', msg);
  });

  child.on('exit', (code, signal) => {
    if (recordProc === child) {
      recordProc = null;
    }
    console.log(`[stream] screenrecord exited (code=${code}, signal=${signal})`);
    if (clients.size > 0) {
      scheduleRestart(300);
    }
  });
}

function stopCapture() {
  clearTimeout(restartTimer);
  restartTimer = null;
  if (recordProc) {
    try {
      recordProc.kill('SIGTERM');
    } catch {}
    recordProc = null;
  }
}

function scheduleRestart(delayMs) {
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (clients.size > 0) startCapture();
  }, delayMs);
}

function restartCapture() {
  stopCapture();
  if (clients.size > 0) {
    startCapture();
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function handleControl(body) {
  const { action } = body || {};
  switch (action) {
    case 'key':
      return pico.sendKey(body.key);
    case 'tap':
      return pico.tap(body.nx, body.ny, body.eyeMode || 'left');
    case 'swipe':
      return pico.swipe(body.nx1, body.ny1, body.nx2, body.ny2, body.durationMs, body.eyeMode || 'left');
    case 'text':
      return pico.inputText(body.text);
    case 'openUrl':
      return pico.openUrl(body.url);
    case 'quality': {
      const q = String(body.quality || 'standard');
      if (!QUALITY_PRESETS[q]) throw new Error(`Invalid quality: ${q}`);
      currentQuality = q;
      restartCapture();
      return { ok: true, quality: currentQuality, preset: QUALITY_PRESETS[q] };
    }
    case 'restart':
      restartCapture();
      return { ok: true };
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ...currentStatus,
        host: getLanIp(),
        httpPort: HTTP_PORT,
        discoveryPort: DISCOVERY_PORT,
        quality: currentQuality,
        qualities: QUALITY_PRESETS,
        viewers: clients.size,
        fps: measuredFps,
        streaming: Boolean(recordProc),
      })
    );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/control') {
    try {
      const body = await readJsonBody(req);
      const result = await handleControl(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/record/start') {
    if (!recStream) {
      const name = `pico-${new Date().toISOString().replace(/[:.]/g, '-')}.mp4`;
      const fullPath = path.join(RECORD_DIR, name);
      recStream = fs.createWriteStream(fullPath);
      recFile = name;
      recStartedAt = Date.now();
      if (cachedInit) {
        recStream.write(cachedInit);
        if (cachedGop.length > 0) {
          for (const f of cachedGop) recStream.write(f);
          recWaitingKey = false;
        } else {
          recWaitingKey = true;
        }
      } else {
        recWaitingKey = true;
      }
      if (!recordProc) startCapture();
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, recording: true, file: recFile, startedAt: recStartedAt }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/record/stop') {
    let file = recFile;
    if (recStream) {
      const s = recStream;
      recStream = null;
      recFile = null;
      recStartedAt = 0;
      await new Promise((resolve) => s.end(resolve));
    }
    if (file) {
      const rawPath = path.join(RECORD_DIR, file);
      const cropBin = path.join(__dirname, 'crop-fpv');
      if (fs.existsSync(rawPath) && fs.statSync(rawPath).size > 0) {
        const repairedPath = path.join(RECORD_DIR, `.repaired-${file}`);
        let cropInput = rawPath;
        try {
          repairFmp4(rawPath, repairedPath);
          if (fs.existsSync(repairedPath) && fs.statSync(repairedPath).size > 0) {
            cropInput = repairedPath;
          }
        } catch (e) {
          console.warn('[record] repairFmp4 failed:', e.message);
        }

        if (fs.existsSync(cropBin)) {
          const fpvName = file.replace(/\.mp4$/i, '-fpv.mp4');
          const fpvPath = path.join(RECORD_DIR, fpvName);
          try {
            await execFileAsync(cropBin, [cropInput, fpvPath], { timeout: 180_000 });
            if (fs.existsSync(fpvPath) && fs.statSync(fpvPath).size > 0) {
              fs.unlinkSync(rawPath);
              file = fpvName;
            }
          } catch (e) {
            console.warn('[record] crop-fpv failed, keeping raw file:', e.message);
          }
        }
        try { if (fs.existsSync(repairedPath)) fs.unlinkSync(repairedPath); } catch {}
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, recording: false, file, downloadUrl: file ? `/api/record/download/${encodeURIComponent(file)}` : null }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/record/list') {
    const files = fs
      .readdirSync(RECORD_DIR)
      .filter((f) => /\.(mp4|webm)$/i.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(RECORD_DIR, f));
        return {
          file: f,
          size: st.size,
          mtime: st.mtimeMs,
          downloadUrl: `/api/record/download/${encodeURIComponent(f)}`,
          playUrl: `/api/record/play/${encodeURIComponent(f)}`,
        };
      })
      .filter((item) => item.size > 0)
      .sort((a, b) => b.mtime - a.mtime);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, recording: Boolean(recStream), activeFile: recFile, files }));
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/record/play/')) {
    const file = path.basename(decodeURIComponent(url.pathname.slice('/api/record/play/'.length)));
    const fullPath = path.join(RECORD_DIR, file);
    if (!fs.existsSync(fullPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Recording not found' }));
      return;
    }
    const stat = fs.statSync(fullPath);
    const contentType = file.endsWith('.webm') ? 'video/webm' : 'video/mp4';
    const range = req.headers.range;
    if (range) {
      const m = range.match(/bytes=(\d+)-(\d*)/);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
      });
      fs.createReadStream(fullPath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Length': stat.size,
      });
      fs.createReadStream(fullPath).pipe(res);
    }
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/record/download/')) {
    const file = path.basename(decodeURIComponent(url.pathname.slice('/api/record/download/'.length)));
    const fullPath = path.join(RECORD_DIR, file);
    if (!fs.existsSync(fullPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Recording not found' }));
      return;
    }
    const stat = fs.statSync(fullPath);
    res.writeHead(200, {
      'Content-Type': file.endsWith('.webm') ? 'video/webm' : 'video/mp4',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="${file}"`,
    });
    fs.createReadStream(fullPath).pipe(res);
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/player')) {
    const htmlPath = path.join(__dirname, 'public', 'player.html');
    fs.readFile(htmlPath, (err, data) => {
      if (err) {
        res.writeHead(500);
        res.end('Missing player.html');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
});

// Minimal RFC 6455 WebSocket upgrade handler for /ws/stream
server.on('upgrade', (req, socket) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws/stream') {
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n')
  );

  socket.setNoDelay(true);
  socket._sentInit = false;
  socket._waitingKey = true;
  clients.add(socket);

  clearTimeout(stopIdleTimer);
  stopIdleTimer = null;

  // Send cached init + latest GOP immediately for fast startup
  if (cachedInit) {
    const preset = QUALITY_PRESETS[currentQuality];
    wsSendText(socket, {
      type: 'init',
      codec: cachedCodec,
      width: preset.width,
      height: preset.height,
      quality: currentQuality,
    });
    wsSendBinary(socket, cachedInit, true);
    socket._sentInit = true;
    if (cachedGop.length > 0) {
      for (let i = 0; i < cachedGop.length; i++) {
        wsSendBinary(socket, cachedGop[i], i === 0);
      }
      socket._waitingKey = false;
    }
  }

  if (!recordProc) {
    startCapture();
  }

  socket.on('data', (buf) => {
    if (buf.length < 2) return;
    const opcode = buf[0] & 0x0f;
    if (opcode === 0x8) {
      socket.end();
    } else if (opcode === 0x9) {
      // Respond to Ping with Pong
      socket.write(encodeWsFrame(0xa, Buffer.alloc(0)));
    }
  });

  const cleanup = () => {
    clients.delete(socket);
    if (clients.size === 0 && !recStream) {
      stopIdleTimer = setTimeout(() => {
        if (clients.size === 0 && !recStream) {
          console.log('[stream] no viewers for 15s, pausing capture');
          stopCapture();
        }
      }, 15_000);
    }
  };

  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

// UDP auto-discovery service so HarmonyOS app connects automatically on same Wi-Fi
function startDiscovery() {
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  const makeBeacon = () =>
    Buffer.from(
      JSON.stringify({
        service: 'pico-stream-bridge',
        version: 1,
        host: getLanIp(),
        httpPort: HTTP_PORT,
        deviceName: currentStatus.model,
        picoSerial: currentStatus.serial,
        online: currentStatus.online,
        resolution: `${currentStatus.physicalWidth}x${currentStatus.physicalHeight}`,
      }),
      'utf8'
    );

  udp.on('error', (err) => {
    console.warn('[discovery] UDP error:', err.message);
  });

  udp.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8').trim();
    if (text === 'PICO_STREAM_DISCOVER') {
      const payload = makeBeacon();
      udp.send(payload, 0, payload.length, rinfo.port, rinfo.address);
    }
  });

  udp.bind(DISCOVERY_PORT, () => {
    udp.setBroadcast(true);
    console.log(`[discovery] UDP listening & broadcasting on port ${DISCOVERY_PORT}`);
    setInterval(() => {
      const payload = makeBeacon();
      udp.send(payload, 0, payload.length, DISCOVERY_PORT, '255.255.255.255', () => {});
    }, 2000);
  });
}

// Periodically refresh Pico status and FPS (avoid heavy dumpsys while streaming)
async function refreshStatus(force = false) {
  if (!force && recordProc) return;
  currentStatus = await pico.getStatus();
}

setInterval(() => {
  measuredFps = framesInWindow;
  framesInWindow = 0;
}, 1000);

setInterval(() => refreshStatus(false), 15000);
setInterval(() => { pico.ensureReverse(18099, HTTP_PORT).catch(() => {}); }, 10000);

server.listen(HTTP_PORT, '0.0.0.0', async () => {
  await refreshStatus(true);
  await pico.ensureReverse(18099, HTTP_PORT);
  startDiscovery();
  const lanIp = getLanIp();
  console.log(`[bridge] HTTP & WS ready at http://${lanIp}:${HTTP_PORT} (Pico online=${currentStatus.online}, serial=${currentStatus.serial})`);
});

process.on('SIGINT', () => {
  stopCapture();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopCapture();
  process.exit(0);
});
