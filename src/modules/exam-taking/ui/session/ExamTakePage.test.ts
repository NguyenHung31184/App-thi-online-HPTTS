import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../queries/use-exam-session', () => ({ useExamSession: () => session.current }));
vi.mock('../proctoring/AiObjectProctorBurst', () => ({ AiObjectProctorBurst: () => null }));
vi.mock('../proctoring/ProctoringEvidenceCapture', () => ({ ProctoringEvidenceCapture: () => null }));
vi.mock('./TheoryQuestionList', () => ({
  TheoryQuestionList: ({ questions }: { questions: { stem: string }[] }) => questions.map((q) => q.stem).join(' '),
}));

import ExamTakePage from './ExamTakePage';

const STEM = 'Tải trọng nâng lớn nhất là bao nhiêu?';
const render = () => renderToStaticMarkup(createElement(ExamTakePage));

describe('ExamTakePage', () => {
  beforeEach(() => {
    const questions = [{ id: 'q1', question_type: 'single_choice', stem: STEM }];
    session.current = {
      error: '', attempt: { exam_id: 'e1', user_id: 'u1' }, exam: { title: 'Đề thử' }, questions, shuffledQuestions: questions,
      answers: {}, attemptId: 'a1', user: null, studentSession: null, evidenceRef: { current: null }, videoRef: { current: null },
      aiProctoringState: { mode: 'standard', risk_score: 0, risk_threshold: 10 }, MAX_VIOLATIONS: 3, violationCount: 0, violationAlert: null,
      remainingMs: 60_000, photoVerified: false, showWorkspaceStep: false, showCameraStep: false, fullscreenSupported: true, isFullscreen: true,
    };
  });

  it('keeps the questions out of the page while the desk photo is pending', () => {
    Object.assign(session.current, { showWorkspaceStep: true });
    const html = render();
    expect(html).toContain('Chụp ảnh bàn làm việc');
    expect(html).not.toContain(STEM);
    expect(html).not.toContain('Nộp bài');
  });

  it('keeps the questions out of the page while the face photo is pending', () => {
    Object.assign(session.current, { showCameraStep: true });
    const html = render();
    expect(html).toContain('Chụp ảnh khuôn mặt');
    expect(html).not.toContain(STEM);
  });

  it('shows the questions once the photos are taken', () => {
    Object.assign(session.current, { photoVerified: true });
    expect(render()).toContain(STEM);
  });
});
