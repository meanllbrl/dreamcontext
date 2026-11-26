/**
 * A live-link guest's WebSocket, guest -> backend direction (app-link-salt-okur): an app link is
 * view only, so the guest may receive everything the backend pushes (a live board, Vite's HMR) but
 * sends it nothing that could change something. Only the control frames a connection needs to stay
 * up and close cleanly pass (close 0x8, ping 0x9, pong 0xA); every data frame (text, binary and
 * their continuations) is dropped whole, so the backend never sees part of a message.
 *
 * Bounded: a dropped frame's payload is counted and skipped, never buffered; what is held is at
 * most one header (14 bytes) or one control frame (14 + 125). A malformed control frame (over 125
 * bytes, fragmented, a reserved opcode) or a length past 2^53 errors the stream, and the caller
 * cuts both sockets.
 */
import { Transform } from 'node:stream';

type Header = { control: boolean; headerLen: number; len: number };

function parseHeader(b: Buffer): Header | 'short' | 'bad' {
  if (b.length < 2) return 'short';
  const opcode = b[0] & 0x0f;
  const masked = (b[1] & 0x80) !== 0;
  let len = b[1] & 0x7f;
  let at = 2;
  if (len === 126) {
    if (b.length < 4) return 'short';
    len = b.readUInt16BE(2);
    at = 4;
  } else if (len === 127) {
    if (b.length < 10) return 'short';
    const hi = b.readUInt32BE(2);
    if (hi > 0x1fffff) return 'bad';
    len = hi * 2 ** 32 + b.readUInt32BE(6);
    at = 10;
  }
  const headerLen = at + (masked ? 4 : 0);
  if (b.length < headerLen) return 'short';
  const control = (opcode & 0x08) !== 0;
  if (control && (opcode > 0x0a || len > 125 || (b[0] & 0x80) === 0)) return 'bad';
  return { control, headerLen, len };
}

/** The guest -> backend pipe of a guest WebSocket: control frames pass, data frames are dropped. */
export function guestFrameFilter(): Transform {
  let held: Buffer = Buffer.alloc(0);
  let skip = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      let data = held.length ? Buffer.concat([held, chunk]) : chunk;
      held = Buffer.alloc(0);
      while (data.length) {
        if (skip > 0) {
          const n = Math.min(skip, data.length);
          skip -= n;
          data = data.subarray(n);
          continue;
        }
        const h = parseHeader(data);
        if (h === 'short') { held = Buffer.from(data); break; }
        if (h === 'bad') { done(new Error('guest_ws_protocol')); return; }
        if (h.control) {
          const total = h.headerLen + h.len;
          if (data.length < total) { held = Buffer.from(data); break; }
          this.push(data.subarray(0, total));
          data = data.subarray(total);
          continue;
        }
        data = data.subarray(h.headerLen);
        skip = h.len;
      }
      done();
    },
  });
}
