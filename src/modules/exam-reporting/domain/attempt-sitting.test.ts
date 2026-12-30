import { describe, expect, it } from 'vitest';
import { sittingSummary, voidReasonProblem, type AttemptSitting } from './attempt-sitting';

const sitting = (patch: Partial<AttemptSitting>): AttemptSitting => ({ used: 1, limit: 3, passed: false, mayVoid: true, voided: null, ...patch });

describe('sittingSummary', () => {
  it('says how many sittings are used and what follows', () => {
    expect(sittingSummary(sitting({ used: 2 }))).toBe('Học viên đã dự thi 2/3 lần mô đun này.');
    expect(sittingSummary(sitting({ used: 3 }))).toContain('phải học lại mô đun');
    expect(sittingSummary(sitting({ used: 3, passed: true }))).toBe('Học viên đã dự thi 3/3 lần mô đun này, đã đạt mô đun.');
  });
});

describe('voidReasonProblem', () => {
  it('wants a real reason of a storable length', () => {
    expect(voidReasonProblem('   hỏng      ')).toContain('ít nhất 10');
    expect(voidReasonProblem('Mất điện cả phòng thi')).toBeNull();
    expect(voidReasonProblem('a'.repeat(181))).toContain('180');
  });
});
