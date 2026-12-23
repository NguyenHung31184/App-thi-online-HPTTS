import { useState } from 'react';
import { problemHelp, type SyncProblem } from '../../domain/sync-problems';
import { useDismissSyncProblem, useResendSyncProblem, useSyncProblems } from '../../queries/use-sync-log';
import { DismissDialog } from './DismissDialog';

const button = 'min-h-11 sm:min-h-9 px-3 text-sm font-medium rounded-lg border disabled:opacity-50';
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const errorText = (error: unknown) => (error instanceof Error ? error.message : (error as { message?: string } | null)?.message ?? 'Lỗi không rõ.');

function ProblemCard({ problem, busy, onRetry, onDismiss }: { problem: SyncProblem; busy: boolean; onRetry?: () => void; onDismiss?: () => void }) {
  const dropped = problem.status === 'cancelled';
  const help = problemHelp(problem.error_code);
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <p className="font-semibold text-slate-900">
            {problem.student_name ?? 'Chưa rõ học viên'}
            {problem.student_code && <span className="ml-2 font-normal text-slate-600">{problem.student_code}</span>}
          </p>
          <p className="text-sm text-slate-700">
            {[problem.class_name ?? 'Chưa rõ lớp', problem.module_name ?? problem.exam_title, problem.source === 'theory' ? 'Lý thuyết' : 'Thực hành'].filter(Boolean).join(' · ')}
          </p>
          <p className="text-sm text-slate-600">Thi xong: {when(problem.completed_at)}</p>
          {dropped ? (
            <p className="mt-2 text-sm text-slate-700">Lỗi lúc đó: {help.reason} {problem.dismissed_by_name ?? 'Quản trị'} đã bỏ lúc {when(problem.dismissed_at)}. Lý do: {problem.dismiss_reason}</p>
          ) : (
            <>
              <p className="mt-2 text-sm font-medium text-red-800">{help.reason}</p>
              <p className="text-sm text-slate-700">{help.fix}</p>
            </>
          )}
          {problem.last_error && (
            <details className="mt-1 text-sm text-slate-600">
              <summary className="cursor-pointer py-1">Chi tiết lỗi</summary>
              <p className="break-words text-xs">{problem.last_error}</p>
            </details>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {onRetry && <button type="button" onClick={onRetry} disabled={busy} className={`${button} border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700`}>{busy ? 'Đang gửi…' : 'Gửi lại'}</button>}
          {onDismiss && <button type="button" onClick={onDismiss} disabled={busy} className={`${button} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Bỏ, không gửi</button>}
        </div>
      </div>
    </li>
  );
}

/** Grades that will not reach TTDT until a person acts. Teachers send again; only admins drop a grade or bring it back. */
export function SyncProblemList({ isAdmin }: { isAdmin: boolean }) {
  const problems = useSyncProblems(true);
  const retry = useResendSyncProblem();
  const dismiss = useDismissSyncProblem();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dropping, setDropping] = useState<SyncProblem | null>(null);

  const send = (p: SyncProblem) => {
    setMessage(null);
    retry.mutate(p, {
      onSuccess: (r) => setMessage({ ok: r.success, text: r.success ? `Xong: điểm của ${p.student_name ?? 'học viên'} đã vào sổ, hoặc đã có kết quả mới hơn.` : r.message }),
      onError: (e) => setMessage({ ok: false, text: errorText(e) }),
    });
  };
  const busy = (p: SyncProblem) => retry.isPending && retry.variables?.attempt_id === p.attempt_id;
  const blocked = (problems.data ?? []).filter((p) => p.status === 'blocked');
  const dropped = (problems.data ?? []).filter((p) => p.status === 'cancelled');

  return (
    <section aria-labelledby="problems-title" className="mb-6">
      <h2 id="problems-title" className="text-lg font-semibold text-slate-800">Cần xử lý{problems.data ? ` (${blocked.length})` : ''}</h2>
      <p className="mb-3 text-sm text-slate-600">Điểm đã dừng gửi vì hệ thống nhận điểm từ chối. Điểm lỗi do mạng thì tự gửi lại, không hiện ở đây.</p>
      <div aria-live="polite">{message && <p className={`mb-2 text-sm font-medium ${message.ok ? 'text-green-700' : 'text-red-700'}`}>{message.text}</p>}</div>
      {problems.isLoading && <p className="text-sm text-slate-600">Đang tải…</p>}
      {problems.isError && (
        <p role="alert" className="text-sm text-red-700">
          Không đọc được danh sách: {errorText(problems.error)}{' '}
          <button type="button" onClick={() => void problems.refetch()} className="min-h-11 sm:min-h-9 px-2 font-medium underline">Tải lại</button>
        </p>
      )}
      {problems.data && blocked.length === 0 && <p className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">Không có điểm nào cần xử lý.</p>}
      {blocked.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-lg border border-red-200 bg-white">
          {blocked.map((p) => (
            <ProblemCard key={p.id} problem={p} busy={busy(p)} onRetry={() => send(p)} onDismiss={isAdmin ? () => { dismiss.reset(); setDropping(p); } : undefined} />
          ))}
        </ul>
      )}
      {dropped.length > 0 && (
        <details className="mt-3 rounded-lg border border-slate-200 bg-white">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-slate-700">Đã bỏ trong 90 ngày qua ({dropped.length})</summary>
          <ul className="divide-y divide-slate-200 border-t border-slate-200">
            {dropped.map((p) => <ProblemCard key={p.id} problem={p} busy={busy(p)} onRetry={isAdmin ? () => send(p) : undefined} />)}
          </ul>
        </details>
      )}
      {dropping && (
        <DismissDialog
          problem={dropping}
          saving={dismiss.isPending}
          error={dismiss.isError ? errorText(dismiss.error) : null}
          onClose={() => setDropping(null)}
          onSubmit={(reason) => dismiss.mutate({ id: dropping.id, reason }, {
            onSuccess: () => { setDropping(null); setMessage({ ok: true, text: 'Đã bỏ, điểm này không gửi nữa.' }); },
          })}
        />
      )}
    </section>
  );
}
