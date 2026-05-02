// SE-500 WebSocket Relay Server
// Usage: node server.js [port]
// Serves static files from current directory + relays messages between controller & phone

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.argv[2]) || 8080;

const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

// --- WebSocket clients ---
const clients = new Set();
let lastState = null; // cached state so phones connecting after controller still get it

function broadcast(sender, data) {
  for (const c of clients) {
    if (c !== sender && c.ws.readyState === 1) {
      c.ws.send(data);
    }
  }
}

// --- HTTP server ---
const server = http.createServer((req, res) => {
  if (req.headers.upgrade) { console.log(`[http] WARNING: request handler got upgrade req ${req.headers.upgrade}`); }
  let filePath = req.url === '/' ? '/se500-midi-controller.html' : req.url.split('?')[0];
  const fullPath = path.join(__dirname, filePath);

  if (!fullPath.startsWith(__dirname)) { res.writeHead(403); res.end(); return; }

  fs.readFile(fullPath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// --- WebSocket upgrade (no dependency, raw RFC 6455) ---
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }

  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-5AB5DF11AD85')
    .digest('base64');

  const response = 'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n';
  socket.write(response, (err) => {
    if (err) console.log(`[ws] 101 write error: ${err.message}`);
    else console.log(`[ws] 101 flushed, accept=${accept} writable=${socket.writable} writableEnded=${socket.writableEnded} destroyed=${socket.destroyed}`);
  });

  console.log(`[ws] headers: ${JSON.stringify(req.headers)}`);
  const connectedAt = Date.now();
  let closeReason = 'unknown';

  // client declared before createWsHandle so the closure inside can reference it
  const client = { ws: null, role: null };
  client.ws = createWsHandle(socket, client);
  clients.add(client);

  const from = req.socket.remoteAddress;
  console.log(`[ws][${new Date().toISOString()}] connected from ${from} (${clients.size} total)`);

  socket.on('close', (hadError) => {
    clients.delete(client);
    const dur = Date.now() - connectedAt;
    console.log(`[ws][${new Date().toISOString()}] disconnected from ${from} after ${dur}ms reason=${closeReason} hadError=${hadError} bytesRx=${socket.bytesRead} (${clients.size} total)`);
  });

  // Use setImmediate to avoid catching the spurious 'end' that fires right after HTTP upgrade
  setImmediate(() => {
    socket.on('end', () => { closeReason = 'tcp-fin'; socket.destroy(); });
    socket.on('error', (err) => { closeReason = 'err:' + (err.code || err.message); clients.delete(client); socket.destroy(); });
  });
});

// Minimal WebSocket frame parser/writer
function createWsHandle(socket, client) {
  const ws = { readyState: 1, send, socket };

  let buf = Buffer.alloc(0);
  let bytesReceived = 0;
  socket.on('data', chunk => {
    bytesReceived += chunk.length;
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const byte0 = buf[0], byte1 = buf[1];
      const opcode = byte0 & 0x0f;
      const masked = !!(byte1 & 0x80);
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        payloadLen = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskSize = masked ? 4 : 0;
      const totalLen = offset + maskSize + payloadLen;
      if (buf.length < totalLen) return;

      const maskKey = masked ? buf.slice(offset, offset + maskSize) : null;
      const payload = buf.slice(offset + maskSize, totalLen);
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];

      buf = buf.slice(totalLen);

      if (opcode === 0x08) { // close frame
        ws.readyState = 3;
        socket.destroy();
        return;
      }
      if (opcode === 0x09) { // ping → pong
        sendFrame(socket, 0x0a, payload);
        continue;
      }
      if (opcode === 0x01) { // text
        const text = payload.toString('utf8');
        try {
          const msg = JSON.parse(text);
          if (msg.type === 'state') lastState = text;
          // Immediately reply to phone with state (real or empty fallback)
          if (msg.type === 'phone-hello' || msg.type === 'request-state') {
            const reply = lastState || JSON.stringify({
              type: 'state',
              presets: new Array(8).fill(null),
              activePreset: -1,
              seqPlaying: false,
              transitions: [],
            });
            if (ws.readyState === 1) ws.send(reply);
          }
        } catch (_) {}
        broadcast(client, text);
      }
    }
  });

  function send(data) {
    if (ws.readyState !== 1) return;
    const payload = Buffer.from(data, 'utf8');
    sendFrame(socket, 0x01, payload);
  }

  return ws;
}

function sendFrame(socket, opcode, payload) {
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  try { socket.write(Buffer.concat([header, payload])); } catch (_) {}
}

// --- Start ---
server.listen(PORT, '0.0.0.0', () => {
  const nets = require('os').networkInterfaces();
  let localIP = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) { localIP = net.address; break; }
    }
  }
  console.log(`\n  SE-500 Server running on port ${PORT}`);
  console.log(`  ─────────────────────────────────────`);
  console.log(`  Controller: http://${localIP}:${PORT}/`);
  console.log(`  Phone:      http://${localIP}:${PORT}/se500-phone-remote.html`);
  console.log(`  ─────────────────────────────────────\n`);
});
