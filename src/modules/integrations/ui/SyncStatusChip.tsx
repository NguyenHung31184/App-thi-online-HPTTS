import { Link } from 'react-router-dom';
import { queueSummary } from '../domain/sync-problems';
import { useSyncQueueCounts } from '../queries/use-sync-log';

const TONE = {
  blocked: 'border-red-300 bg-red-50 text-red-800',
  waiting: 'border-amber-300 bg-amber-50 text-amber-900',
  clear: 'border-slate-200 bg-white text-slate-700',
};

/** Header chip: grades not yet in TTDT, read from the server queue; opens the sync page. Phones only see it when a person must act. */
export function SyncStatusChip() {
  const queue = useSyncQueueCounts();
  if (queue.isLoading) return null;
  const { tone, text } = queue.data ? queueSummary(queue.data) : { tone: 'waiting' as const, text: 'Điểm: không đọc được hàng đợi' };
  return (
    <Link to="/admin/sync" className={`${tone === 'blocked' ? 'inline-flex' : 'hidden sm:inline-flex'} items-center min-h-9 px-3 rounded-full border text-xs font-semibold ${TONE[tone]} hover:bg-slate-50`}>
      {text}
    </Link>
  );
}
