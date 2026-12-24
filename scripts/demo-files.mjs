// Draws the two attachments of the trial mailbox: a small picture and a one page PDF. No dates, no chance, so builds repeat.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (x) => Math.max(0, Math.min(1, x));

export function picture(w = 640, h = 340) {
  const horizon = h * 0.56;
  const sun = [w * 0.71, horizon - 34, 25];
  // Triangles as [colour, three corners]: sails first, hulls as two triangles each.
  const boats = [
    [[250, 249, 243], 196, 78, 196, 218, 116, 218],
    [[232, 118, 58], 204, 104, 204, 218, 256, 218],
    [[18, 66, 78], 98, 228, 276, 228, 252, 250],
    [[18, 66, 78], 98, 228, 252, 250, 128, 250],
    [[214, 226, 226], 402, 150, 402, 204, 370, 204],
    [[40, 92, 104], 364, 208, 424, 208, 414, 217],
    [[40, 92, 104], 364, 208, 414, 217, 374, 217],
  ];
  const inside = (x, y, [, ax, ay, bx, by, cx, cy]) => {
    const s = (px, py, qx, qy) => (x - qx) * (py - qy) - (px - qx) * (y - qy);
    const [d, e, f] = [s(ax, ay, bx, by), s(bx, by, cx, cy), s(cx, cy, ax, ay)];
    return !((d < 0 || e < 0 || f < 0) && (d > 0 || e > 0 || f > 0));
  };
  const colour = (x, y) => {
    const boat = boats.find((b) => inside(x, y, b));
    if (boat) return boat[0];
    if (y < horizon) {
      const hill = horizon - 12 - 9 * Math.sin(x / 71) - 6 * Math.sin(x / 23 + 1);
      if (y > hill) return [120, 158, 166];
      const d = Math.hypot(x - sun[0], y - sun[1]);
      if (d < sun[2]) return [255, 236, 190];
      return mix(mix([158, 201, 214], [250, 222, 190], clamp(y / horizon)), [255, 226, 176], 0.55 * clamp(1 - d / 150));
    }
    const depth = (y - horizon) / (h - horizon);
    const glitter = Math.abs(x - sun[0]) < 14 + depth * 62 && Math.sin((y - horizon) * 0.78) > 0.3 - depth * 0.5;
    return glitter ? [250, 220, 178] : mix([134, 178, 186], [22, 84, 98], Math.sqrt(depth));
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0, at = 0; y < h; y++) {
    at++;
    for (let x = 0; x < w; x++) {
      const four = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([a, b]) => colour(x + a, y + b));
      for (let i = 0; i < 3; i++) raw[at++] = Math.round(four.reduce((n, c) => n + c[i], 0) / 4);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export function paper() {
  const text = (x, y, size, s, bold) => `BT /${bold ? 'B' : 'R'} ${size} Tf ${x} ${y} Td (${s.replace(/[()\\]/g, '\\$&')}) Tj ET`;
  const rows = [
    ['Rumpf schleifen und grundieren', '14 Std.', '868,00'],
    ['Zwei Anstriche, Farbe gestellt', '9 Std.', '558,00'],
    ['Ruderlager tauschen, mit Material', 'pauschal', '214,50'],
  ];
  const draw = [
    '0.05 0.36 0.42 rg 0 800 595 42 re f 1 1 1 rg',
    text(56, 815, 14, 'Werkstatt am Pier', true),
    '0.07 0.16 0.19 rg',
    text(56, 740, 20, 'Angebot 118', true),
    text(56, 716, 11, 'Überholung der Jolle „Seeschwalbe“. Alle Angaben sind frei erfunden.'),
    ...rows.flatMap(([a, b, c], i) => [text(56, 660 - i * 26, 11, a), text(330, 660 - i * 26, 11, b), text(470, 660 - i * 26, 11, c), `0.8 0.86 0.88 RG 56 ${651 - i * 26} m 540 ${651 - i * 26} l S`]),
    text(330, 566, 12, 'Summe in Euro', true),
    text(470, 566, 12, '1.640,50', true),
    text(56, 510, 11, 'Beginn in der zweiten Januarwoche, Dauer etwa acht Arbeitstage.'),
  ].join('\n');
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /R 5 0 R /B 6 0 R >> >> >>',
    `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
    ...['Helvetica', 'Helvetica-Bold'].map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`),
  ];
  let out = '%PDF-1.4\n';
  const at = parts.map((p, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${p}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Quotation marks sit elsewhere in the encoding of the PDF than in Unicode.
  return Buffer.from(out.replace(/„/g, '\x84').replace(/“/g, '\x93'), 'latin1');
}
