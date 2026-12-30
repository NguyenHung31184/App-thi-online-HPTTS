import { describe, expect, it } from 'vitest';
import { problemHelp, queueSummary } from './sync-problems';

describe('grades that need a person', () => {
  it('puts them before grades that are only waiting', () => {
    expect(queueSummary({ waiting: 3, blocked: 1 })).toEqual({ tone: 'blocked', text: 'Điểm: 1 bài cần xử lý' });
    expect(queueSummary({ waiting: 3, blocked: 0 })).toEqual({ tone: 'waiting', text: 'Điểm: 3 bài chờ gửi' });
    expect(queueSummary({ waiting: 0, blocked: 0 }).tone).toBe('clear');
  });
  it('says what to do, also for a code it does not know', () => {
    expect(problemHelp('GRADES_LOCKED').fix).toContain('mở lại sổ điểm');
    for (const code of ['FINAL_LIMIT', 'FINAL_EXISTS', 'APPEAL_GRADE', 'MODULE_RETAKEN']) expect(problemHelp(code).fix).toContain('Bỏ, không gửi');
    expect(problemHelp('SCORE_INVALID')).toEqual(problemHelp('EXAM_RESULT_INVALID'));
    for (const code of [null, 'REFUSED', 'constructor']) expect(problemHelp(code).fix).toContain('Gửi lại');
  });
});
