import { supabase } from '../../../platform/supabase/client';
import type { AttemptSitting, AttemptSource } from '../domain/attempt-sitting';

/** Null for a trial, or an attempt without class, module or student: those never count. */
export async function fetchAttemptSitting(source: AttemptSource, attemptId: string): Promise<AttemptSitting | null> {
  const { data, error } = await supabase.rpc('get_attempt_sitting', { p_source: source, p_attempt_id: attemptId });
  if (error) throw new Error(error.message);
  const row = (data as Record<string, unknown>[] | null)?.[0];
  if (!row) return null;
  return {
    used: Number(row.used),
    limit: Number(row.max_sittings),
    passed: row.passed === true,
    mayVoid: row.may_void === true,
    voided: row.voided_at
      ? { reason: String(row.void_reason ?? ''), byName: (row.voided_by_name as string | null) ?? null, at: String(row.voided_at) }
      : null,
  };
}

export async function voidAttempt(source: AttemptSource, attemptId: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('void_exam_attempt', { p_source: source, p_attempt_id: attemptId, p_reason: reason });
  if (error) throw new Error(error.message);
}
