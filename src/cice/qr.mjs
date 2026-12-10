// QR codes for survey links, drawn as SVG on the device. The link never leaves the browser to be drawn.
// Encoding is qrcode-generator (MIT); error correction M, so a poster with a small mark or crease still scans.
import qrcode from 'qrcode-generator';

const QUIET = 4; // modules of white border, as the QR standard asks

// The modules of the smallest QR code that holds `text`, as rows of true (dark) and false.
export function qrMatrix(text) {
  const code = qrcode(0, 'M');
  code.addData(String(text), 'Byte');
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (__, col) => code.isDark(row, col)));
}

// One SVG path for every dark module, in module units, offset by the quiet zone.
export function qrPath(matrix) {
  let path = '';
  matrix.forEach((cells, row) => cells.forEach((dark, col) => {
    if (dark) path += `M${col + QUIET} ${row + QUIET}h1v1h-1z`;
  }));
  return path;
}

export const qrViewBox = matrix => `0 0 ${matrix.length + QUIET * 2} ${matrix.length + QUIET * 2}`;

// A stand-alone SVG file for printing: black on white, `size` pixels wide, sharp at any print size.
export function qrSvg(text, size = 600) {
  const matrix = qrMatrix(text);
  const box = matrix.length + QUIET * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" shape-rendering="crispEdges">`
    + `<rect width="${box}" height="${box}" fill="#fff"/><path fill="#000" d="${qrPath(matrix)}"/></svg>`;
}
