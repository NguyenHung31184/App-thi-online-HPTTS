import { describe, expect, it } from 'vitest';
import { checkInMessage, readSessionCode } from './check-in';

const id = '0100149c-ae7b-4f23-8a73-0cd859e2edc6';

describe('class session QR', () => {
  it('reads the link shown by the teacher and its query string', () => {
    const code = { sessionId: id, code: '12ab34cd56ef' };
    expect(readSessionCode(`https://app.example.test/student/attendance?b=${id}&m=12ab34cd56ef`)).toEqual(code);
    expect(readSessionCode(`?b=${id}&m=12ab34cd56ef#x`)).toEqual(code);
  });
  it('ignores any other QR', () => {
    for (const text of ['', id, 'https://zalo.me/123', `https://x.test/?b=${id}`, `https://x.test/?b=1&m=12ab34cd56ef`, `https://x.test/?b=${id}&m=<script>`]) {
      expect(readSessionCode(text)).toBeNull();
    }
  });
  it('tells the student what happened and what to do, in Vietnam time', () => {
    const ok = checkInMessage({ status: 'ok', className: 'QC - K46', checkedAt: '2027-01-01T01:05:00Z' });
    expect(ok.done).toBe(true);
    expect(ok.detail).toContain('Lớp QC - K46, lúc 08:05');
    expect(checkInMessage({ status: 'already' }).done).toBe(true);
    for (const status of ['expired', 'closed', 'not_in_class', 'unknown', 'signed_out'] as const) expect(checkInMessage({ status }).done).toBe(false);
  });
});
