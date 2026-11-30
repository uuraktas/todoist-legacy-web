// Generates the PNG app icons in public/ with no dependencies (zlib + hand-written PNG encoder).
// A red rounded square with a white check mark. Run: npm run icons
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function icon(size, { rounded }) {
  const S = 4; // supersampling
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const r = rounded ? size * 0.22 : 0;
  const stroke = size * 0.075;
  const p1 = [0.28, 0.53], p2 = [0.44, 0.68], p3 = [0.74, 0.35];
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let bgCov = 0, fgCov = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const px = x + (sx + 0.5) / S, py = y + (sy + 0.5) / S;
        // rounded rect coverage
        const cx = Math.min(Math.max(px, r), size - r), cy = Math.min(Math.max(py, r), size - r);
        const inBg = r === 0 || Math.hypot(px - cx, py - cy) <= r;
        if (!inBg) continue;
        bgCov++;
        const u = px / size, v = py / size;
        const d = Math.min(
          distToSegment(u, v, p1[0], p1[1], p2[0], p2[1]),
          distToSegment(u, v, p2[0], p2[1], p3[0], p3[1]),
        ) * size;
        if (d <= stroke / 2) fgCov++;
      }
      const n = S * S, a = bgCov / n, f = bgCov ? fgCov / bgCov : 0;
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = Math.round(0xdb + (0xff - 0xdb) * f);
      raw[i + 1] = Math.round(0x4c + (0xff - 0x4c) * f);
      raw[i + 2] = Math.round(0x3f + (0xff - 0x3f) * f);
      raw[i + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// iOS applies its own mask to apple-touch-icons, so those are full-bleed squares.
writeFileSync('public/apple-touch-icon.png', icon(180, { rounded: false }));
writeFileSync('public/icon-152.png', icon(152, { rounded: false }));
writeFileSync('public/icon-167.png', icon(167, { rounded: false }));
writeFileSync('public/icon-192.png', icon(192, { rounded: true }));
writeFileSync('public/icon-512.png', icon(512, { rounded: true }));
console.log('icons written to public/');
