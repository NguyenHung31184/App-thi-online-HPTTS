-- Staff can see why a grade was not delivered, send it again, or (admin) drop it with a reason.
-- Needs 20261223090000_exam_sync_blocked.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.exam_sync_jobs
  ADD COLUMN dismissed_at timestamptz,
  ADD COLUMN dismissed_by uuid,
  ADD COLUMN dismiss_reason text;
ALTER TABLE public.exam_sync_jobs DROP CONSTRAINT exam_sync_jobs_status_check;
ALTER TABLE public.exam_sync_jobs ADD CONSTRAINT exam_sync_jobs_status_check
  CHECK (status IN ('pending','processing','success','superseded','blocked','cancelled'));

-- Blocked grades, and the ones dropped in the last 90 days so a mistake can be undone.
CREATE FUNCTION public.list_exam_sync_problems()
RETURNS TABLE(id uuid,source text,attempt_id uuid,status text,error_code text,last_error text,attempts integer,
  completed_at timestamptz,blocked_at timestamptz,dismissed_at timestamptz,dismissed_by_name text,dismiss_reason text,
  class_id text,class_code text,class_name text,student_code text,student_name text,module_name text,exam_title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF coalesce(public.get_my_exam_role(),'') NOT IN ('admin','teacher') THEN
    RAISE EXCEPTION 'Chỉ quản trị và giáo viên xem được danh sách này.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT j.id,j.source,j.attempt_id,j.status,j.error_code,j.last_error,j.attempts,j.completed_at,j.blocked_at,
    j.dismissed_at,d.name::text,j.dismiss_reason,x.class_id,c.code::text,c.name::text,s.student_code::text,s.name::text,m.name::text,x.title
  FROM public.exam_sync_jobs j
  LEFT JOIN LATERAL (
    SELECT w.class_id::text AS class_id,e.module_id::text AS module_id,e.title::text AS title,p.student_id::text AS student_id
      FROM public.attempts a JOIN public.exam_windows w ON w.id = a.window_id JOIN public.exams e ON e.id = a.exam_id
      LEFT JOIN public.profiles p ON p.id = a.user_id WHERE j.source = 'theory' AND a.id = j.attempt_id
    UNION ALL
    SELECT ps.class_id::text,t.module_id::text,t.title::text,coalesce(a.student_id::text,p.student_id::text)
      FROM public.practical_attempts a JOIN public.practical_exam_sessions ps ON ps.id = a.session_id
      JOIN public.practical_exam_templates t ON t.id = ps.template_id
      LEFT JOIN public.profiles p ON p.id = a.user_id WHERE j.source = 'practical' AND a.id = j.attempt_id
  ) x ON true
  LEFT JOIN public.classes c ON c.id::text = x.class_id
  LEFT JOIN public.students s ON s.id::text = x.student_id
  LEFT JOIN public.modules m ON m.id::text = x.module_id
  LEFT JOIN public.profiles d ON d.id = j.dismissed_by
  WHERE j.status = 'blocked' OR (j.status = 'cancelled' AND j.dismissed_at > now() - interval '90 days')
  ORDER BY j.status = 'cancelled',coalesce(j.blocked_at,j.dismissed_at) DESC,j.id
  LIMIT 300;
END;
$$;

CREATE FUNCTION public.dismiss_exam_sync_job(p_id uuid,p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE reason text := btrim(coalesce(p_reason,''));
BEGIN
  IF coalesce(public.get_my_exam_role(),'') <> 'admin' THEN
    RAISE EXCEPTION 'Chỉ quản trị được bỏ việc gửi điểm.' USING ERRCODE = '42501';
  END IF;
  IF char_length(reason) < 10 THEN
    RAISE EXCEPTION 'Phải ghi lý do bỏ, ít nhất 10 ký tự.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.exam_sync_jobs SET status = 'cancelled',dismissed_at = now(),dismissed_by = auth.uid(),
    dismiss_reason = left(reason,500),blocked_at = NULL,last_error = NULL,updated_at = now()
    WHERE id = p_id AND status = 'blocked';
  RETURN FOUND;
END;
$$;

-- A dropped grade comes back only when an admin asks for it.
DROP FUNCTION public.requeue_exam_sync_job(text,uuid);
CREATE FUNCTION public.requeue_exam_sync_job(p_source text,p_attempt_id uuid,p_include_cancelled boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.exam_sync_jobs SET status = 'pending',attempts = 0,next_attempt_at = now(),error_code = NULL,blocked_at = NULL,updated_at = now()
    WHERE source = p_source AND attempt_id = p_attempt_id
      AND (status IN ('pending','blocked') OR (p_include_cancelled AND status = 'cancelled'));
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.list_exam_sync_problems(),public.dismiss_exam_sync_job(uuid,text),public.requeue_exam_sync_job(text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_exam_sync_problems(),public.dismiss_exam_sync_job(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.requeue_exam_sync_job(text,uuid,boolean) TO service_role;
COMMIT;
