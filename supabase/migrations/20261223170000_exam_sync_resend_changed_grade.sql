-- A grade changed after it was delivered goes to the grade book again.
-- Before: the job stayed 'success', so the grade book kept the old grade and no request could send the new one.
-- Needs 20261223090000_exam_sync_blocked.sql and 20261223140000_exam_sync_problem_list.sql. No code change needed.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Set when the grade changes while a delivery is on its way.
ALTER TABLE public.exam_sync_jobs ADD COLUMN resend boolean NOT NULL DEFAULT false;

CREATE FUNCTION exam_private.clear_grade_sent(p_source text,p_attempt_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_source = 'theory' THEN
    UPDATE public.attempts SET synced_to_ttdt_at = NULL WHERE id = p_attempt_id AND synced_to_ttdt_at IS NOT NULL;
  ELSE
    UPDATE public.practical_attempts SET synced_to_ttdt_at = NULL WHERE id = p_attempt_id AND synced_to_ttdt_at IS NOT NULL;
  END IF;
END;
$$;

-- Left alone: 'pending' reads the grade when it is sent, 'cancelled' was dropped by an admin, and an attempt with a
-- newer delivered one must not overwrite it (completed_at keeps the original order of the attempts).
CREATE FUNCTION exam_private.resend_changed_grade()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE source_name text := CASE TG_TABLE_NAME WHEN 'attempts' THEN 'theory' ELSE 'practical' END; queued boolean;
BEGIN
  UPDATE public.exam_sync_jobs j SET
    resend = (j.status = 'processing'),
    status = CASE j.status WHEN 'processing' THEN 'processing' ELSE 'pending' END,
    attempts = CASE j.status WHEN 'processing' THEN j.attempts ELSE 0 END,
    next_attempt_at = now(),last_error = NULL,error_code = NULL,blocked_at = NULL,updated_at = now()
  WHERE j.source = source_name AND j.attempt_id = NEW.id AND j.status IN ('success','processing','blocked')
    AND NOT EXISTS (SELECT 1 FROM public.exam_sync_jobs newer WHERE newer.target_key = j.target_key
      AND newer.status = 'success' AND newer.completed_at > j.completed_at)
  RETURNING j.status = 'pending' INTO queued;
  IF queued THEN PERFORM exam_private.clear_grade_sent(source_name,NEW.id); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER resend_changed_theory_grade AFTER UPDATE OF status,score,disqualified ON public.attempts
FOR EACH ROW WHEN (NEW.status = 'completed' AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.score IS DISTINCT FROM NEW.score
  OR coalesce(OLD.disqualified,false) <> coalesce(NEW.disqualified,false)))
EXECUTE FUNCTION exam_private.resend_changed_grade();
CREATE TRIGGER resend_changed_practical_grade AFTER UPDATE OF status,total_score,is_disqualified ON public.practical_attempts
FOR EACH ROW WHEN (NEW.status = 'graded' AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.total_score IS DISTINCT FROM NEW.total_score
  OR coalesce(OLD.is_disqualified,false) <> coalesce(NEW.is_disqualified,false)))
EXECUTE FUNCTION exam_private.resend_changed_grade();

-- As in 20261223090000, plus the 'resend' branch and the lock order.
CREATE OR REPLACE FUNCTION public.finish_exam_sync_job_v2(p_id uuid,p_lease_token uuid,p_outcome text,p_error text DEFAULT NULL,p_error_code text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE job public.exam_sync_jobs; next_status text; code text := p_error_code;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('success','retry','blocked') THEN RAISE EXCEPTION 'invalid_outcome'; END IF;
  -- Same lock as the reopen trigger: a grade book reopened while this delivery was in flight must not leave the job blocked.
  IF p_outcome = 'blocked' AND code = 'GRADES_LOCKED' THEN
    PERFORM pg_advisory_xact_lock(hashtext('exam_sync_jobs_claim'));
  END IF;
  -- The attempt is locked before its job, the same order as a grade edit (resend_changed_grade).
  SELECT * INTO job FROM public.exam_sync_jobs WHERE id = p_id;
  IF job.source = 'theory' THEN PERFORM 1 FROM public.attempts WHERE id = job.attempt_id FOR UPDATE;
  ELSE PERFORM 1 FROM public.practical_attempts WHERE id = job.attempt_id FOR UPDATE;
  END IF;
  SELECT * INTO job FROM public.exam_sync_jobs WHERE id = p_id AND lease_token = p_lease_token AND status = 'processing' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- The grade changed after this delivery started, so its outcome is about the old grade.
  IF job.resend THEN
    UPDATE public.exam_sync_jobs SET status = 'pending',resend = false,attempts = 0,next_attempt_at = now(),
      lease_until = NULL,lease_token = NULL,last_error = NULL,error_code = NULL,blocked_at = NULL,updated_at = now()
      WHERE id = job.id;
    PERFORM exam_private.clear_grade_sent(job.source,job.attempt_id);
    RETURN true;
  END IF;
  next_status := CASE p_outcome WHEN 'success' THEN 'success' WHEN 'blocked' THEN 'blocked' ELSE 'pending' END;
  IF next_status = 'blocked' AND code = 'GRADES_LOCKED'
    AND NOT public.is_class_grades_locked(exam_private.exam_sync_job_class(job.source,job.attempt_id)) THEN
    next_status := 'pending';
  END IF;
  IF next_status = 'pending' AND job.attempts >= exam_private.exam_sync_max_attempts() THEN
    next_status := 'blocked'; code := 'RETRY_LIMIT';
  END IF;
  UPDATE public.exam_sync_jobs SET status = next_status,
    next_attempt_at = now() + LEAST(3600, 30 * power(2, LEAST(job.attempts,7))) * interval '1 second',
    lease_until = NULL,lease_token = NULL,
    last_error = CASE WHEN next_status = 'success' THEN NULL ELSE left(p_error,2000) END,
    error_code = CASE WHEN next_status = 'success' THEN NULL ELSE left(code,100) END,
    blocked_at = CASE WHEN next_status = 'blocked' THEN now() END,
    updated_at = now()
    WHERE id = job.id;
  RETURN true;
END;
$$;

-- As in 20261223090000, plus clearing 'resend': this delivery reads the grade after it is claimed.
CREATE OR REPLACE FUNCTION public.claim_exam_sync_job(p_source text DEFAULT NULL,p_attempt_id uuid DEFAULT NULL)
RETURNS SETOF public.exam_sync_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE job public.exam_sync_jobs;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('exam_sync_jobs_claim'));
  UPDATE public.exam_sync_jobs j SET status = 'superseded',blocked_at = NULL,updated_at = now()
  WHERE j.status IN ('pending','processing','blocked') AND (j.lease_until IS NULL OR j.lease_until < now())
    AND EXISTS (SELECT 1 FROM public.exam_sync_jobs newer WHERE newer.target_key = j.target_key
      AND newer.status = 'success' AND newer.completed_at > j.completed_at);
  -- A worker that dies every time never reports back, so the limit is applied here too.
  UPDATE public.exam_sync_jobs j SET status = 'blocked',error_code = 'RETRY_LIMIT',blocked_at = now(),
    lease_until = NULL,lease_token = NULL,updated_at = now()
  WHERE j.status = 'processing' AND j.lease_until < now() AND j.attempts >= exam_private.exam_sync_max_attempts();
  SELECT * INTO job FROM public.exam_sync_jobs j
  WHERE j.status IN ('pending','processing') AND j.next_attempt_at <= now()
    AND (j.lease_until IS NULL OR j.lease_until < now())
    AND (p_source IS NULL OR j.source = p_source) AND (p_attempt_id IS NULL OR j.attempt_id = p_attempt_id)
    AND NOT EXISTS (SELECT 1 FROM public.exam_sync_jobs busy WHERE busy.target_key = j.target_key
      AND busy.status = 'processing' AND busy.lease_until >= now())
  ORDER BY j.completed_at,j.id LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE public.exam_sync_jobs SET status = 'processing',resend = false,lease_token = gen_random_uuid(),
    lease_until = now() + interval '2 minutes', attempts = attempts + 1,updated_at = now()
    WHERE id = job.id RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION exam_private.clear_grade_sent(text,uuid),exam_private.resend_changed_grade() FROM PUBLIC,anon,authenticated;
COMMIT;
