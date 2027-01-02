import { describe, expect, it } from 'vitest';
import { isBlankPicture } from './frame-check';

const WIDTH = 160;
const HEIGHT = 120;

function picture(colour: (x: number, y: number) => [number, number, number]): number[] {
  const data: number[] = [];
  for (let y = 0; y < HEIGHT; y += 1) for (let x = 0; x < WIDTH; x += 1) data.push(...colour(x, y), 255);
  return data;
}

describe('isBlankPicture', () => {
  it('rejects a black frame', () => {
    expect(isBlankPicture(picture(() => [0, 0, 0]))).toBe(true);
  });

  it('rejects the phone-locked placeholder: a small white icon on black', () => {
    expect(isBlankPicture(picture((x, y) => (x >= 70 && x < 90 && y >= 50 && y < 70 ? [255, 255, 255] : [0, 0, 0])))).toBe(true);
  });

  it('rejects one flat colour from a dead camera', () => {
    expect(isBlankPicture(picture(() => [0, 135, 0]))).toBe(true);
  });

  it('rejects a frame without pixels', () => {
    expect(isBlankPicture([])).toBe(true);
  });

  it('accepts a dim desk', () => {
    expect(isBlankPicture(picture((x, y) => { const v = 22 + ((x * 7 + y * 13) % 30); return [v, v, v]; }))).toBe(false);
  });

  it('accepts a phone held upright, with black bars on both sides of the picture', () => {
    expect(isBlankPicture(picture((x, y) => (x < 40 || x >= 120 ? [0, 0, 0] : [90 + (y % 60), 80, 70])))).toBe(false);
  });
});
