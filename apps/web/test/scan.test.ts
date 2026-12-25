/** The QR decoder used when the browser has no BarcodeDetector: reads a real member-card QR. */
import { describe, expect, it } from "vitest";
import { encode } from "uqr";
import { cardCodes } from "@saakshi/shared";
import { decodeQr, type Pixels } from "../src/portal/scan.ts";

/** Draws a QR matrix as RGBA pixels: `scale` px per module, 4-module white border. */
function draw(matrix: boolean[][], scale = 6): Pixels {
  const n = matrix.length + 8;
  const width = n * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  matrix.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = (((y + 4) * scale + dy) * width + (x + 4) * scale + dx) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    });
  });
  return { data, width, height: width };
}

describe("card QR decoding (step 6.4)", () => {
  it("reads the payload printed on a member card", () => {
    const secret = Uint8Array.from({ length: 16 }, (_, i) => i * 13);
    const { qrPayload } = cardCodes(secret);
    expect(decodeQr(draw(encode(qrPayload).data))).toBe(qrPayload);
  });

  it("returns null for an image without a QR code", () => {
    const blank = { data: new Uint8ClampedArray(64 * 64 * 4).fill(255), width: 64, height: 64 };
    expect(decodeQr(blank)).toBeNull();
  });
});
