import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberReturnPath, takeReturnPath } from './return-path';

describe('page to return to after signing in', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  });
  it('gives the page back once, for a few minutes, and only for known pages', () => {
    rememberReturnPath('/student/attendance', 1000);
    expect(takeReturnPath(2000)).toBe('/student/attendance');
    expect(takeReturnPath(2000)).toBeNull();
    rememberReturnPath('/student/attendance', 1000);
    expect(takeReturnPath(1000 + 6 * 60_000)).toBeNull();
    rememberReturnPath('/admin/dashboard', 1000);
    expect(takeReturnPath(2000)).toBeNull();
  });
});
