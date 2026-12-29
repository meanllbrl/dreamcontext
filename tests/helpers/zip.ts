/** A real, stored (uncompressed) zip of the named files, each holding `x`. */
import { crc32 } from 'node:zlib';

export function zipOf(names: readonly string[], before: Buffer = Buffer.alloc(0)): Buffer {
  const body = Buffer.from('x');
  const crc = crc32(body);
  const locals: Buffer[] = [before];
  const dir: Buffer[] = [];
  let at = before.length;
  for (const name of names) {
    const n = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(body.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    locals.push(local, n, body);
    dir.push(entry, n);
    at += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}
