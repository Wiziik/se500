const http = require('http');
const net  = require('net');
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');

const HTTP_PORT = 8080;
const WS_PORT   = 8081;
const DIR       = __dirname;
const MIME      = { '.html':'text/html','.css':'text/css','.js':'application/javascript','.json':'application/json' };

/* ── HTTP file server ── */
http.createServer((req, res) => {
  let url = req.url.split('?')[0];
  if (url === '/') url = '/se500-midi-controller.html';
  const fullPath = path.join(DIR, url);
  fs.readFile(fullPath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'text/plain', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(HTTP_PORT, () => console.log('HTTP on ' + HTTP_PORT));

/* ── WebSocket server ── */
const clients  = new Set();
let   lastState = null;

function wsSend(socket, data) {
  const p = Buffer.from(data);
  let h;
  if      (p.length < 126)   { h = Buffer.alloc(2); h[0]=0x81; h[1]=p.length; }
  else if (p.length < 65536) { h = Buffer.alloc(4); h[0]=0x81; h[1]=126; h.writeUInt16BE(p.length,2); }
  else                       { h = Buffer.alloc(10);h[0]=0x81; h[1]=127; h.writeBigUInt64BE(BigInt(p.length),2); }
  try { socket.write(Buffer.concat([h, p])); } catch(e) {}
}

net.createServer(socket => {
  let buf = Buffer.alloc(0);
  let handshakeDone = false;
  const from = socket.remoteAddress;

  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);

    if (!handshakeDone) {
      const str = buf.toString('utf8');
      if (!str.includes('\r\n\r\n')) return;
      const keyMatch = str.match(/Sec-WebSocket-Key:\s*(.+)\r\n/i);
      if (!keyMatch) { socket.destroy(); return; }
      const accept = crypto.createHash('sha1')
        .update(keyMatch[1].trim() + '258EAFA5-E914-47DA-95CA-5AB5DF11AD85')
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
      );
      handshakeDone = true;
      const headerEnd = buf.indexOf('\r\n\r\n') + 4;
      buf = buf.slice(headerEnd);
      clients.add(socket);
      console.log('[WS] Open: ' + from + ' (' + clients.size + ' total)');
    }

    while (buf.length >= 2) {
      const b0 = buf[0], b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = !!(b1 & 0x80);
      let length = b1 & 0x7f, offset = 2;
      if (length === 126) { if (buf.length < 4) return; length = buf.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buf.length < 10) return; length = Number(buf.readBigUInt64BE(2)); offset = 10; }
      const total = offset + (masked ? 4 : 0) + length;
      if (buf.length < total) return;

      let payload = buf.slice(offset + (masked ? 4 : 0), total);
      if (masked) {
        const mask = buf.slice(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      buf = buf.slice(total);

      if (opcode === 0x08) { socket.end(); return; }
      if (opcode === 0x09) { const p=Buffer.alloc(2+payload.length);p[0]=0x8a;p[1]=payload.length;payload.copy(p,2);socket.write(p); continue; }
      if (opcode === 0x01) {
        const text = payload.toString();
        console.log('[WS] Msg from ' + from + ': ' + text.substring(0,60));
        if (text.includes('"type":"state"')) lastState = text;
        if (text.includes('"phone-hello"') || text.includes('"request-state"')) {
          wsSend(socket, lastState || JSON.stringify({type:'state',presets:new Array(8).fill(null),activePreset:-1,seqPlaying:false,transitions:[]}));
        }
        for (const c of clients) { if (c !== socket) wsSend(c, text); }
      }
    }
  });

  socket.on('close', () => { clients.delete(socket); console.log('[WS] Close: ' + from); });
  socket.on('error', e => { console.log('[WS] Err: ' + from + ': ' + e.message); socket.destroy(); });
}).listen(WS_PORT, () => console.log('WS  on ' + WS_PORT));
