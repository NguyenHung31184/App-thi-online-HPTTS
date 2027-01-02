/** Luma below this is black to the eye; a dim room seen by a phone camera stays well above it. */
const DARK_LUMA = 16;
/** A "phone locked" or "camera paused" placeholder is black with a small white icon, so not every pixel is dark. */
const DARK_SHARE = 0.95;
/** A real picture always varies; a dead camera feed is one flat colour (often green or grey). */
const FLAT_DEVIATION = 2;
const SAMPLE_WIDTH = 160;

/** True when the pixels (RGBA) show no real scene: black, a placeholder on black, or one flat colour. */
export function isBlankPicture(rgba: ArrayLike<number>): boolean {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels === 0) return true;
  let dark = 0;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < pixels * 4; i += 4) {
    const luma = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    if (luma < DARK_LUMA) dark += 1;
    sum += luma;
    squares += luma * luma;
  }
  const mean = sum / pixels;
  const deviation = Math.sqrt(Math.max(0, squares / pixels - mean * mean));
  return dark / pixels >= DARK_SHARE || deviation < FLAT_DEVIATION;
}

/** Checks the frame already drawn on a canvas, on a small copy so old phones do not stall. */
export function isBlankFrame(frame: HTMLCanvasElement): boolean {
  const sample = document.createElement('canvas');
  sample.width = Math.min(SAMPLE_WIDTH, frame.width);
  sample.height = Math.max(1, Math.round((frame.height * sample.width) / frame.width));
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Không tạo được canvas.');
  context.drawImage(frame, 0, 0, sample.width, sample.height);
  return isBlankPicture(context.getImageData(0, 0, sample.width, sample.height).data);
}
