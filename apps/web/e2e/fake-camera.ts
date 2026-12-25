/**
 * A fake camera for Chromium (`--use-file-for-fake-video-capture`): a short Y4M video that
 * shows one QR code, so the portal's real camera path can be tested end to end.
 */
import { writeFileSync } from "node:fs";
import { encode } from "uqr";

const SIZE = 480;

/** Writes a Y4M (4:2:0, full range) video of `text` as a QR code, or a blank one. */
export function writeQrVideo(path: string, text: string | null, frames = 10): void {
  const y = new Uint8Array(SIZE * SIZE).fill(255);
  if (text !== null) {
    const matrix = encode(text).data;
    const modules = matrix.length + 8; // 4-module quiet zone on each side
    const scale = Math.floor(SIZE / modules);
    const offset = Math.floor((SIZE - modules * scale) / 2) + 4 * scale;
    matrix.forEach((row, my) => {
      row.forEach((dark, mx) => {
        if (!dark) return;
        for (let dy = 0; dy < scale; dy++) {
          const start = (offset + my * scale + dy) * SIZE + offset + mx * scale;
          y.fill(0, start, start + scale);
        }
      });
    });
  }
  const chroma = new Uint8Array((SIZE / 2) * (SIZE / 2)).fill(128);
  const header = Buffer.from(
    `YUV4MPEG2 W${String(SIZE)} H${String(SIZE)} F10:1 Ip A1:1 C420jpeg\n`,
  );
  const frame = Buffer.concat([Buffer.from("FRAME\n"), y, chroma, chroma]);
  writeFileSync(path, Buffer.concat([header, ...Array.from({ length: frames }, () => frame)]));
}
