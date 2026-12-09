// Test helper: reads a zip (a .pptx, or the .xlsx inside one) back into { name: Buffer }, checking each crc.
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { crc32 } from './zip.mjs';

export function unzipSync(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const files = {};
  for (let index = 0; index < count; index += 1) {
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = inflateRawSync(bytes.subarray(start, start + size));
    assert.equal(crc32(data), bytes.readUInt32LE(at + 16), `crc of ${name}`);
    files[name] = data;
    at += 46 + nameLength + extra;
  }
  return files;
}
