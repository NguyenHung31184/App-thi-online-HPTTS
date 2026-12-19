import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Bảng của app quản lý mà App thi chỉ được đọc qua src/platform/ttdt/directory.ts (hợp đồng dữ liệu hai app, N1, N2).
const TTDT_TABLES = ['students', 'classes', 'enrollments', 'courses', 'modules', 'course_modules', 'profiles'];
// identity-access giữ phần đăng nhập và liên kết học viên với `profiles` cho tới bước tự chủ đăng nhập (L14).
const ALLOWED = new Set(['platform/ttdt/directory.ts', 'modules/identity-access/data/profile-repository.ts']);

const srcRoot = join(process.cwd(), 'src');
const sourceFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return sourceFiles(path);
  return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
});

describe('TTDT directory gateway', () => {
  it('reads app-management tables only through platform/ttdt/directory.ts', () => {
    const direct = new RegExp(`\\.from\\(\\s*['"](${TTDT_TABLES.join('|')})['"]\\s*\\)`);
    const offenders = sourceFiles(srcRoot)
      .map((file) => relative(srcRoot, file).split(sep).join('/'))
      .filter((file) => !ALLOWED.has(file) && direct.test(readFileSync(join(srcRoot, file), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
