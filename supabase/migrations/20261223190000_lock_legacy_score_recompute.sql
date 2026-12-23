-- recompute_attempt_score (006) adds up auto_earned and the legacy questions table. Papers from the question bank
-- keep neither, so a call can overwrite a correct grade, and since 20261223170000 the new grade also reaches the
-- grade book. No screen, database function or other app calls it. Kept for service_role only.
-- Undo: GRANT EXECUTE ON FUNCTION public.recompute_attempt_score(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.recompute_attempt_score(uuid) FROM PUBLIC, anon, authenticated;
