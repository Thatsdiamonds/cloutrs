// Membuat ikon PNG PWA tanpa dependensi: `node scripts/make-icons.mjs`
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = new Int32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c;
});
const crc = (buf) => {
	let c = -1;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const c = Buffer.alloc(4);
	c.writeUInt32BE(crc(body));
	return Buffer.concat([len, body, c]);
};

function png(size, maskable) {
	const px = Buffer.alloc(size * (size * 4 + 1));
	const bg = [0x23, 0x30, 0x8f];
	const c = size / 2;
	const k = maskable ? 0.72 : 1; // zona aman ikon maskable
	const R = size * 0.266 * k;
	const w = size * 0.047 * k;
	const dot = size * 0.094 * k;
	const corner = maskable ? 0 : size * 0.22;
	const mix = (a, b, t) => Math.round(a + (b - a) * t);
	for (let y = 0; y < size; y++) {
		px[y * (size * 4 + 1)] = 0;
		for (let x = 0; x < size; x++) {
			const i = y * (size * 4 + 1) + 1 + x * 4;
			const dx = x + 0.5 - c;
			const dy = y + 0.5 - c;
			const d = Math.hypot(dx, dy);
			// sudut membulat
			const ex = Math.max(0, Math.abs(dx) - (c - corner));
			const ey = Math.max(0, Math.abs(dy) - (c - corner));
			const alpha = Math.min(1, Math.max(0, corner - Math.hypot(ex, ey) + 0.5));
			let col = bg;
			const ring = Math.min(1, Math.max(0, w - Math.abs(d - R) + 0.5));
			if (ring > 0) {
				// busur 270 derajat penuh, sisanya samar
				const ang = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
				const strong = ang < Math.PI * 1.55 ? 1 : 0.28;
				col = bg.map((v) => mix(v, 255, ring * strong));
			}
			const core = Math.min(1, Math.max(0, dot - d + 0.5));
			if (core > 0) col = [mix(col[0], 0x9d, core), mix(col[1], 0xc8, core), mix(col[2], 0xf7, core)];
			px[i] = col[0];
			px[i + 1] = col[1];
			px[i + 2] = col[2];
			px[i + 3] = Math.round(255 * (maskable ? 1 : alpha));
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(px, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync(new URL('../static/icon-192.png', import.meta.url), png(192, false));
writeFileSync(new URL('../static/icon-512.png', import.meta.url), png(512, false));
writeFileSync(new URL('../static/icon-maskable-512.png', import.meta.url), png(512, true));
console.log('ikon dibuat');
