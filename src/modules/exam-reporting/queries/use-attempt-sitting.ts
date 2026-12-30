import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAttemptSitting, voidExamAttempt } from '../application/attempt-sitting';
import type { AttemptSource } from '../domain/attempt-sitting';

const sittingKey = (source: AttemptSource, attemptId: string) => ['exam-reporting', 'attempt-sitting', source, attemptId] as const;

export function useAttemptSitting(source: AttemptSource, attemptId: string) {
  return useQuery({ queryKey: sittingKey(source, attemptId), queryFn: () => getAttemptSitting(source, attemptId) });
}

export function useVoidAttempt(source: AttemptSource, attemptId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) => voidExamAttempt(source, attemptId, reason),
    // The attempt also loses its "sent to TTDT" mark, so every report view is stale.
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
