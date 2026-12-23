import { useState } from 'react';
import { MIN_DISMISS_REASON, type SyncProblem } from '../../domain/sync-problems';

interface Props {
  problem: SyncProblem;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}

export function DismissDialog({ problem, saving, error, onClose, onSubmit }: Props) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const short = reason.trim().length < MIN_DISMISS_REASON;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/50" onKeyDown={(e) => { if (e.key === 'Escape' && !saving) onClose(); }}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="dismiss-title"
        className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl"
        onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!short) onSubmit(reason.trim()); }}
      >
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 id="dismiss-title" className="font-semibold text-slate-800">Bỏ, không gửi điểm này?</h2>
          <p className="mt-1 text-sm text-slate-600">{[problem.student_name, problem.class_name, problem.module_name].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="px-5 py-4 space-y-3">
          <p className="text-sm text-slate-700">Điểm sẽ không vào sổ của lớp. Bài thi vẫn được giữ, và quản trị gửi lại được trong 90 ngày.</p>
          <label className="block text-sm font-medium text-slate-700" htmlFor="dismiss-reason">Lý do bỏ</label>
          <textarea
            id="dismiss-reason"
            rows={3}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={touched && short}
            aria-describedby="dismiss-help"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <p id="dismiss-help" className={`text-sm ${touched && short ? 'text-red-700' : 'text-slate-600'}`}>Ví dụ: bài chấm thử, không phải điểm thật. Ít nhất {MIN_DISMISS_REASON} ký tự.</p>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-4 bg-slate-50 rounded-b-xl">
          <button type="button" onClick={onClose} disabled={saving} className="min-h-11 sm:min-h-9 px-4 text-sm rounded-lg border border-slate-300 bg-white hover:bg-slate-50">Quay lại</button>
          <button type="submit" disabled={saving} className="min-h-11 sm:min-h-9 px-4 text-sm font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">{saving ? 'Đang lưu…' : 'Bỏ, không gửi'}</button>
        </div>
      </form>
    </div>
  );
}
