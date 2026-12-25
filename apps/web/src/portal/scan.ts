/**
 * Reading the member card's QR code from the camera, entirely in the browser. Uses the
 * built-in BarcodeDetector where the browser has one (Android, macOS, ChromeOS), and jsQR
 * (pure JavaScript, Apache-2.0) everywhere else. Nothing is uploaded.
 */
import jsQR from "jsqr";

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** The text of the first QR code in an RGBA image, or null. */
export function decodeQr(p: Pixels): string | null {
  return jsQR(p.data, p.width, p.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
}

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type DetectorClass = new (opts: { formats: string[] }) => Detector;

function nativeDetector(): Detector | null {
  const Ctor = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (Ctor === undefined) return null;
  try {
    return new Ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

/**
 * Streams the camera into `video` and calls `onText` once with the first QR code seen.
 * Returns a function that stops the camera. Rejects if there is no camera or permission.
 */
export async function scanWithCamera(
  video: HTMLVideoElement,
  onText: (text: string) => void,
): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "environment" },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  const detector = nativeDetector();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  };

  const tick = async () => {
    if (stopped) return;
    let text: string | null = null;
    try {
      if (detector !== null) {
        text = (await detector.detect(video))[0]?.rawValue ?? null;
      } else if (ctx !== null && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        text = decodeQr(ctx.getImageData(0, 0, canvas.width, canvas.height));
      }
    } catch {
      text = null; // a frame that could not be read; try the next one
    }
    if (text !== null) {
      stop();
      onText(text);
      return;
    }
    timer = setTimeout(() => void tick(), 200);
  };
  void tick();
  return stop;
}
