-- Grade delivery stops when a person has to act ('blocked') and after about three days of temporary errors.
-- Before: every failure went back to 'pending' and was retried hourly without end.
-- Additive: code deployed before this migration keeps calling finish_exam_sync_job(uuid,uuid,boolean,text).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.exam_sync_jobs
  ADD COLUMN error_code text,
  ADD COLUMN blocked_at timestamptz;
ALTER TABLE public.exam_sync_jobs DROP CONSTRAINT exam_sync_jobs_status_check;
ALTER TABLE public.exam_sync_jobs ADD CONSTRAINT exam_sync_jobs_status_check
  CHECK (status IN ('pending','processing','success','superseded','blocked'));

-- Waits double from 1 minute to 1 hour, so 75 attempts take about three days.
CREATE FUNCTION exam_private.exam_sync_max_attempts() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 75 $$;

CREATE FUNCTION exam_private.exam_sync_job_class(p_source text,p_attempt_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE p_source
    WHEN 'theory' THEN (SELECT w.class_id::text FROM public.attempts a JOIN public.exam_windows w ON w.id = a.window_id WHERE a.id = p_attempt_id)
    ELSE (SELECT s.class_id::text FROM public.practical_attempts a JOIN public.practical_exam_sessions s ON s.id = a.session_id WHERE a.id = p_attempt_id)
  END
$$;

CREATE FUNCTION public.finish_exam_sync_job_v2(p_id uuid,p_lease_token uuid,p_outcome text,p_error text DEFAULT NULL,p_error_code text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE job public.exam_sync_jobs; next_status text; code text := p_error_code;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('success','retry','blocked') THEN RAISE EXCEPTION 'invalid_outcome'; END IF;
  -- Same lock as the reopen trigger: a grade book reopened while this delivery was in flight must not leave the job blocked.
  IF p_outcome = 'blocked' AND code = 'GRADES_LOCKED' THEN
    PERFORM pg_advisory_xact_lock(hashtext('exam_sync_jobs_claim'));
  END IF;
  SELECT * INTO job FROM public.exam_sync_jobs WHERE id = p_id AND lease_token = p_lease_token AND status = 'processing' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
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

CREATE OR REPLACE FUNCTION public.finish_exam_sync_job(p_id uuid,p_lease_token uuid,p_success boolean,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.finish_exam_sync_job_v2(p_id,p_lease_token,CASE WHEN p_success THEN 'success' ELSE 'retry' END,p_error,NULL)
$$;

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
  RETURN QUERY UPDATE public.exam_sync_jobs SET status = 'processing',lease_token = gen_random_uuid(),
    lease_until = now() + interval '2 minutes', attempts = attempts + 1,updated_at = now()
    WHERE id = job.id RETURNING *;
END;
$$;

-- Staff asked for another delivery. Delivered, replaced and in-flight jobs are left alone.
CREATE FUNCTION public.requeue_exam_sync_job(p_source text,p_attempt_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.exam_sync_jobs SET status = 'pending',attempts = 0,next_attempt_at = now(),error_code = NULL,blocked_at = NULL,updated_at = now()
    WHERE source = p_source AND attempt_id = p_attempt_id AND status IN ('pending','blocked');
  RETURN FOUND;
END;
$$;

-- Reopening a grade book sends its waiting grades by itself (rule agreed 13/12/2026: reopen, grades arrive, close again).
CREATE FUNCTION exam_private.requeue_after_grades_reopened()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('exam_sync_jobs_claim'));
  UPDATE public.exam_sync_jobs j SET status = 'pending',attempts = 0,next_attempt_at = now(),error_code = NULL,blocked_at = NULL,updated_at = now()
    WHERE (j.status = 'pending' OR (j.status = 'blocked' AND j.error_code IN ('GRADES_LOCKED','RETRY_LIMIT')))
      AND exam_private.exam_sync_job_class(j.source,j.attempt_id) = NEW.class_id::text;
  RETURN NEW;
END;
$$;
CREATE TRIGGER requeue_exam_sync_after_reopen AFTER UPDATE OF unlocked_at ON public.class_grade_locks
FOR EACH ROW WHEN (OLD.unlocked_at IS NULL AND NEW.unlocked_at IS NOT NULL)
EXECUTE FUNCTION exam_private.requeue_after_grades_reopened();

REVOKE ALL ON FUNCTION exam_private.exam_sync_max_attempts(),exam_private.exam_sync_job_class(text,uuid),exam_private.requeue_after_grades_reopened() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.finish_exam_sync_job_v2(uuid,uuid,text,text,text),public.requeue_exam_sync_job(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_exam_sync_job_v2(uuid,uuid,text,text,text),public.requeue_exam_sync_job(text,uuid) TO service_role;
COMMIT;
