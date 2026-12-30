import { useId, useState } from 'react';
import { toast } from 'sonner';
import { sittingSummary, VOID_REASON_MAX, voidReasonProblem, type AttemptSource } from '../domain/attempt-sitting';
import { useAttemptSitting, useVoidAttempt } from '../queries/use-attempt-sitting';

/** Số lần dự thi mô đun của học viên; Giáo vụ, quản trị bỏ lượt hỏng do máy hoặc mạng tại đây. */
export function AttemptSittingPanel({ source, attemptId }: { source: AttemptSource; attemptId: string }) {
  const { data: sitting, error } = useAttemptSitting(source, attemptId);
  const voidAttempt = useVoidAttempt(source, attemptId);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState('');
  const reasonId = useId();

  if (error) {
    return <p role="alert" className="mb-5 text-sm text-red-700 print:hidden">Không tải được số lần dự thi: {error.message}. Tải lại trang để thử lại.</p>;
  }
  if (!sitting) return null;

  const submit = () => {
    const invalid = voidReasonProblem(reason);
    setProblem(invalid ?? '');
    if (invalid) return;
    voidAttempt.mutate(reason.trim(), {
      onSuccess: () => { setOpen(false); setReason(''); toast.success('Đã bỏ lượt thi này. Lượt này không còn tính vào số lần dự thi.'); },
      onError: (reasonError) => setProblem(reasonError.message),
    });
  };

  return (
    <section aria-label="Số lần dự thi" className="mb-5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm print:hidden">
      <p className="text-slate-800">{sittingSummary(sitting)}</p>
      {sitting.voided && (
        <p className="mt-2 text-amber-800">
          <strong>Lượt này đã bỏ</strong>, không tính vào số lần dự thi. Lý do: {sitting.voided.reason}
          {' '}({sitting.voided.byName ?? 'không rõ người bỏ'}, {new Date(sitting.voided.at).toLocaleString('vi-VN')}).
        </p>
      )}
      {sitting.mayVoid && !open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 min-h-11 rounded-lg border border-slate-300 bg-white px-4 font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-700"
        >
          Bỏ lượt thi hỏng
        </button>
      )}
      {sitting.mayVoid && open && (
        <div className="mt-3">
          <label htmlFor={reasonId} className="font-medium text-slate-800">Lý do bỏ lượt</label>
          <p className="mt-1 text-slate-600">
            Chỉ bỏ khi lượt thi hỏng do mất mạng hoặc hỏng máy. Điểm đã vào sổ của lượt này cũng bị hủy. Không khôi phục lại được.
          </p>
          <textarea
            id={reasonId}
            value={reason}
            maxLength={VOID_REASON_MAX}
            rows={2}
            onChange={(event) => setReason(event.target.value)}
            aria-invalid={Boolean(problem)}
            aria-describedby={problem ? `${reasonId}-problem` : undefined}
            className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base"
          />
          {problem && <p id={`${reasonId}-problem`} role="alert" className="mt-1 text-red-700">{problem}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={voidAttempt.isPending}
              className="min-h-11 rounded-lg bg-red-700 px-4 font-medium text-white hover:bg-red-800 disabled:opacity-60"
            >
              {voidAttempt.isPending ? 'Đang bỏ lượt…' : 'Bỏ lượt này'}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); setProblem(''); }}
              disabled={voidAttempt.isPending}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 font-medium text-slate-700 hover:bg-slate-100"
            >
              Không bỏ
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
