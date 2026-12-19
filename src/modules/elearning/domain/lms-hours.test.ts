import { describe, expect, it } from 'vitest';
import { formatRecognizedHours, parseRecognizedHours } from './lms-hours';

describe('parseRecognizedHours', () => {
  it('reads empty as not set and accepts a comma or a dot', () => {
    expect(parseRecognizedHours('  ')).toEqual({ ok: true, hours: null });
    expect(parseRecognizedHours('1,5')).toEqual({ ok: true, hours: 1.5 });
    expect(parseRecognizedHours('2.25')).toEqual({ ok: true, hours: 2.25 });
    expect(parseRecognizedHours('8')).toEqual({ ok: true, hours: 8 });
  });
  it('rejects what the management API would reject', () => {
    for (const bad of ['0', '8,01', '9', '-1', '1,234', 'abc', '1,5 giờ']) expect(parseRecognizedHours(bad).ok, bad).toBe(false);
  });
  it('formats stored hours back for the input', () => {
    expect(formatRecognizedHours(1.5)).toBe('1,5');
    expect(formatRecognizedHours(null)).toBe('');
  });
});
