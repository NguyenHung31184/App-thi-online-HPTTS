-- Giới hạn dự thi – Lát 2: chặn ngay lúc vào thi (chủ dự án chốt 27–28/12/2026).
-- Tối đa 3 lần dự thi kết thúc một mô đun trong một lớp, tính cả lần đầu, đếm chung mọi kỳ thi không phải thi thử;
-- bỏ dở cũng tính. Đã đạt mô đun thì không vào thi nữa. Giáo vụ, quản trị bỏ được lượt lý thuyết hỏng (mất mạng, hỏng máy), ghi lý do.
-- Không áp ngược: mọi lượt trước lúc áp file này gộp lại tính một lần, như Lát 1 tính điểm cũ ở grade_details.
-- Số lần tối đa và số lần ở sổ điểm lấy từ app quản lý: final_exam_limit(), final_exam_count() (202612281900_final_exam_limit.sql).
-- Có quyết định học lại mô đun (module_retakes, 202612302350_module_retakes.sql) thì đếm lại từ 0 kể từ lúc ghi quyết định.
-- ÁP SAU hai migration đó và 20261223190000, TRƯỚC khi đặt QUANLY_API_URL (điểm lượt cũ gửi qua API sẽ bị đếm từng lần). Đổi grade_entries (bảng của app quản lý) đúng một chỗ: hủy điểm App thi đã gửi của lượt bị bỏ.
-- Hoàn tác: docs/ROLLBACK.md, mục 2026-12-30.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$ BEGIN
  IF to_regprocedure('public.final_exam_count(text,text)') IS NULL OR to_regprocedure('public.final_exam_limit()') IS NULL
    OR to_regclass('public.complaint_appeals') IS NULL OR to_regclass('public.module_retakes') IS NULL THEN
    RAISE EXCEPTION 'module_exam_limit: áp 202612281900_final_exam_limit.sql và 202612302350_module_retakes.sql của app quản lý trước';
  END IF;
END $$;

CREATE TABLE exam_private.module_exam_limit_start (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  starts_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE exam_private.module_exam_limit_start IS 'Lúc bắt đầu đếm từng lượt thi. Lượt trước đó gộp lại tính một lần.';
INSERT INTO exam_private.module_exam_limit_start DEFAULT VALUES;
REVOKE ALL ON exam_private.module_exam_limit_start FROM PUBLIC, anon, authenticated;

-- Finals already in the old grade book. A snapshot, not a live read: the old delivery path keeps writing new sittings there,
-- and those are already counted as attempts.
CREATE TABLE exam_private.module_finals_before_limit AS
  SELECT DISTINCT d.enrollment_id::text AS enrollment_id,d.module_id::text AS module_id FROM public.grade_details d
  WHERE NOT coalesce(d.is_deleted,false) AND coalesce(d.practical_exam_score,d.final_exam_score) IS NOT NULL
    AND d.enrollment_id IS NOT NULL AND d.module_id IS NOT NULL;
ALTER TABLE exam_private.module_finals_before_limit ADD PRIMARY KEY (enrollment_id,module_id);
REVOKE ALL ON exam_private.module_finals_before_limit FROM PUBLIC, anon, authenticated;

CREATE TABLE public.exam_attempt_voids (
  source text NOT NULL CHECK (source IN ('theory','practical')),
  attempt_id uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 180),
  voided_by uuid NOT NULL,
  voided_by_name text,
  voided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source,attempt_id)
);
COMMENT ON TABLE public.exam_attempt_voids IS 'Lượt thi hỏng Giáo vụ đã bỏ, không tính vào số lần dự thi. Chỉ thêm qua void_exam_attempt.';
ALTER TABLE public.exam_attempt_voids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.exam_attempt_voids FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.exam_attempt_voids TO authenticated;
CREATE POLICY exam_attempt_voids_staff ON public.exam_attempt_voids FOR SELECT TO authenticated
  USING ((SELECT coalesce(public.get_my_exam_role(),'')) IN ('admin','teacher','proctor'));

-- Every attempt that is a sitting of a module's final exam: not a trial, not refused before the practical exam began, not voided.
CREATE VIEW exam_private.module_sittings AS
  SELECT 'theory'::text AS source,a.id,p.student_id::text AS student_id,w.class_id::text AS class_id,e.module_id::text AS module_id,
    to_timestamp(a.started_at / 1000.0) AS started_at
  FROM public.attempts a JOIN public.exam_windows w ON w.id = a.window_id JOIN public.exams e ON e.id = a.exam_id
  JOIN public.profiles p ON p.id = a.user_id
  WHERE NOT coalesce(w.is_trial,false)
    AND NOT EXISTS (SELECT 1 FROM public.exam_attempt_voids v WHERE v.source = 'theory' AND v.attempt_id = a.id)
  UNION ALL
  SELECT 'practical',a.id,coalesce(a.student_id::text,p.student_id::text,a.user_id::text),s.class_id::text,t.module_id::text,a.created_at
  FROM public.practical_attempts a JOIN public.practical_exam_sessions s ON s.id = a.session_id
  JOIN public.practical_exam_templates t ON t.id = s.template_id LEFT JOIN public.profiles p ON p.id = a.user_id
  WHERE a.status <> 'not_eligible'
    AND NOT EXISTS (SELECT 1 FROM public.exam_attempt_voids v WHERE v.source = 'practical' AND v.attempt_id = a.id);
REVOKE ALL ON exam_private.module_sittings FROM PUBLIC, anon, authenticated;

-- When the student's current round of this module began: the latest decision to retake it. Null on the first round.
CREATE FUNCTION exam_private.module_round_start(p_student text,p_class text,p_module text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT max(r.created_at) FROM public.module_retakes r JOIN public.enrollments e ON e.id::text = r.enrollment_id::text
  WHERE e.student_id::text = p_student AND e.class_id::text = p_class AND NOT coalesce(e.is_deleted,false)
    AND r.module_id::text = p_module AND r.cancelled_at IS NULL
$$;

-- Sittings of the current round whose grade is not in the grade book yet: still open, waiting to be marked, or waiting to be sent.
-- The management app does not call the attempts used up while one of them could still pass (202612302350).
CREATE FUNCTION exam_private.module_sittings_pending(p_student text,p_class text,p_module text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::integer FROM exam_private.module_sittings m
  CROSS JOIN (SELECT exam_private.module_round_start(p_student,p_class,p_module) AS retaken_at) r
  WHERE m.student_id = p_student AND m.class_id = p_class AND m.module_id = p_module AND (r.retaken_at IS NULL OR m.started_at >= r.retaken_at)
    AND ((m.source = 'theory' AND EXISTS (SELECT 1 FROM public.attempts a WHERE a.id = m.id AND a.status = 'in_progress'))
      OR (m.source = 'practical' AND EXISTS (SELECT 1 FROM public.practical_attempts a WHERE a.id = m.id AND a.status <> 'graded'))
      OR EXISTS (SELECT 1 FROM public.exam_sync_jobs j WHERE j.source = m.source AND j.attempt_id = m.id AND j.status IN ('pending','processing','blocked')))
$$;

CREATE FUNCTION exam_private.module_sitting_count(p_student text,p_class text,p_module text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH en AS (
    SELECT e.id::text AS id FROM public.enrollments e
    WHERE e.student_id::text = p_student AND e.class_id::text = p_class AND NOT coalesce(e.is_deleted,false) ORDER BY e.id LIMIT 1
  ), round AS (
    SELECT r.starts_at,exam_private.module_round_start(p_student,p_class,p_module) AS retaken_at FROM exam_private.module_exam_limit_start r
  ), app AS (
    SELECT count(*) FILTER (WHERE m.started_at >= r.starts_at) AS counted,count(*) FILTER (WHERE m.started_at < r.starts_at) AS earlier
    FROM exam_private.module_sittings m CROSS JOIN round r
    WHERE (r.retaken_at IS NULL OR m.started_at >= r.retaken_at) AND m.student_id = p_student AND m.class_id = p_class AND m.module_id = p_module
  ), book AS (
    -- Sittings the exam app does not hold: finals typed in from paper, and the appeal grade that replaced one.
    SELECT count(*) AS typed FROM public.grade_entries g JOIN en ON en.id = g.enrollment_id::text
    WHERE g.module_id::text = p_module AND g.kind = 'final' AND g.voided_at IS NULL
      AND (g.source = 'manual' OR (g.source = 'phuc_khao' AND NOT g.supersedes_legacy AND EXISTS (
        SELECT 1 FROM public.complaint_appeals c JOIN public.grade_entries o ON o.id = c.old_entry_id
        WHERE c.new_entry_id = g.id AND o.source <> 'exam_app')))
  ), old_book AS (
    SELECT EXISTS (SELECT 1 FROM exam_private.module_finals_before_limit d JOIN en ON en.id = d.enrollment_id WHERE d.module_id = p_module)
      AND (SELECT r.retaken_at FROM round r) IS NULL AS found
  )
  -- The grade book's own count wins when it is higher (an attempt purged from the exam app still has its grade).
  SELECT greatest(
    app.counted + book.typed + CASE WHEN app.earlier > 0 OR old_book.found THEN 1 ELSE 0 END,
    coalesce((SELECT public.final_exam_count(en.id,p_module) FROM en),0))::integer
  FROM app,book,old_book
$$;

-- Same arithmetic as moduleOutcome() in the management app (grading/domain/grade-book.ts), in whole tenths, half rounds up.
CREATE FUNCTION exam_private.module_passed(p_student text,p_class text,p_module text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH en AS (
    SELECT e.id::text AS id FROM public.enrollments e
    WHERE e.student_id::text = p_student AND e.class_id::text = p_class AND NOT coalesce(e.is_deleted,false) ORDER BY e.id LIMIT 1
  ), live AS (
    SELECT g.* FROM public.grade_entries g JOIN en ON en.id = g.enrollment_id::text
    WHERE g.module_id::text = p_module AND g.voided_at IS NULL
  ), old AS (
    SELECT d.* FROM public.grade_details d JOIN en ON en.id = d.enrollment_id::text
    WHERE d.module_id::text = p_module AND NOT coalesce(d.is_deleted,false)
  ), scores AS (
    SELECT l.kind,round(l.score * 10)::integer AS tenths,public.grade_entry_attempt_at(l.id) AS at,l.recorded_at,l.id::text AS id FROM live l
    UNION ALL SELECT 'regular',round(o.regular_score * 10)::integer,'-infinity','-infinity','' FROM old o WHERE o.regular_score IS NOT NULL
    UNION ALL SELECT 'periodic',round(o.midterm_score * 10)::integer,'-infinity','-infinity','' FROM old o WHERE o.midterm_score IS NOT NULL
    UNION ALL SELECT 'final',round(coalesce(o.practical_exam_score,o.final_exam_score) * 10)::integer,'-infinity','-infinity','' FROM old o
      WHERE coalesce(o.practical_exam_score,o.final_exam_score) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM live l WHERE l.supersedes_legacy)
  ), parts AS (
    SELECT sum(tenths) FILTER (WHERE kind = 'regular') AS rs,count(*) FILTER (WHERE kind = 'regular') AS rn,
      sum(tenths) FILTER (WHERE kind = 'periodic') AS ps,count(*) FILTER (WHERE kind = 'periodic') AS pn,
      (SELECT s.tenths FROM scores s WHERE s.kind = 'final' ORDER BY s.at DESC,s.recorded_at DESC,s.id DESC LIMIT 1) AS final
    FROM scores
  ), test AS (
    SELECT final,CASE WHEN rn > 0 AND pn > 0 THEN (2 * (rs + 2 * ps) + rn + 2 * pn) / (2 * (rn + 2 * pn)) END AS score FROM parts
  )
  SELECT coalesce(final >= 10 AND (2 * (score * 4 + final * 6) + 10) / 20 >= 50,false) FROM test
$$;

-- Raises when the student may not sit this module again. Holds a lock so two windows of one module cannot both let the last sitting in.
CREATE FUNCTION exam_private.assert_module_sitting_allowed(p_student text,p_class text,p_module text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_student IS NULL OR p_class IS NULL OR p_module IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('module_sitting:' || p_student || ':' || p_class),hashtext(p_module));
  IF exam_private.module_passed(p_student,p_class,p_module) THEN RAISE EXCEPTION 'module_already_passed'; END IF;
  IF exam_private.module_sitting_count(p_student,p_class,p_module) >= public.final_exam_limit() THEN
    RAISE EXCEPTION 'module_exam_limit_reached';
  END IF;
END $$;

-- start_exam_attempt: two checked replacements, so the rest of the deployed body stays as it is.
DO $$
DECLARE
  body text := pg_get_functiondef('public.start_exam_attempt(uuid,text)'::regprocedure);
  patch record;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('(SELECT COUNT(*) FROM attempts WHERE user_id = v_user_id AND window_id = p_window_id)',
     '(SELECT COUNT(*) FROM attempts a WHERE a.user_id = v_user_id AND a.window_id = p_window_id AND NOT EXISTS (SELECT 1 FROM exam_attempt_voids v WHERE v.source = ''theory'' AND v.attempt_id = a.id))'),
    ('RAISE EXCEPTION ''exam_no_blueprint''; END IF;',
     'RAISE EXCEPTION ''exam_no_blueprint''; END IF;
 IF NOT COALESCE(v_window.is_trial, false) THEN PERFORM exam_private.assert_module_sitting_allowed((SELECT p.student_id::text FROM profiles p WHERE p.id = v_user_id), v_window.class_id::text, v_exam.module_id::text); END IF;')
  ) AS p(needle,replacement) LOOP
    IF length(body) - length(replace(body,patch.needle,'')) <> length(patch.needle) THEN
      RAISE EXCEPTION 'module_exam_limit: start_exam_attempt no longer contains the expected text once: %',patch.needle;
    END IF;
    body := replace(body,patch.needle,patch.replacement);
  END LOOP;
  EXECUTE body;
END $$;

-- Practical sittings are created by the teacher's grading screen (Sổ chuyên cần), which shows this text as is.
CREATE FUNCTION exam_private.guard_practical_sitting()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_class text; v_module text;
BEGIN
  IF NEW.status = 'not_eligible' OR (TG_OP = 'UPDATE' AND OLD.status <> 'not_eligible') THEN RETURN NEW; END IF;
  SELECT s.class_id::text,t.module_id::text INTO v_class,v_module
    FROM public.practical_exam_sessions s JOIN public.practical_exam_templates t ON t.id = s.template_id WHERE s.id = NEW.session_id;
  BEGIN
    PERFORM exam_private.assert_module_sitting_allowed(
      coalesce(NEW.student_id::text,(SELECT p.student_id::text FROM public.profiles p WHERE p.id = NEW.user_id),NEW.user_id::text),v_class,v_module);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'module_already_passed' THEN
      RAISE EXCEPTION 'Học viên đã đạt mô đun này nên không thi lại.' USING ERRCODE = 'P0001';
    ELSIF SQLERRM = 'module_exam_limit_reached' THEN
      RAISE EXCEPTION 'Học viên đã dự thi đủ % lần mô đun này. Lượt nào hỏng do máy hoặc mạng thì báo Giáo vụ bỏ lượt đó; còn lại phải học lại mô đun.',
        public.final_exam_limit() USING ERRCODE = 'P0001';
    END IF;
    RAISE;
  END;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_practical_sitting BEFORE INSERT OR UPDATE OF status ON public.practical_attempts
  FOR EACH ROW EXECUTE FUNCTION exam_private.guard_practical_sitting();

-- A voided attempt keeps its answers and score for the record: nobody regrades it, nothing sends it again.
CREATE FUNCTION exam_private.keep_voided_attempt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.exam_attempt_voids v WHERE v.attempt_id = NEW.id
      AND v.source = CASE TG_TABLE_NAME WHEN 'attempts' THEN 'theory' ELSE 'practical' END) THEN
    RAISE EXCEPTION 'Lượt thi này đã bỏ nên không chấm lại được.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_voided_theory BEFORE UPDATE OF status,score,disqualified ON public.attempts
  FOR EACH ROW EXECUTE FUNCTION exam_private.keep_voided_attempt();
CREATE TRIGGER keep_voided_practical BEFORE UPDATE OF status,total_score,is_disqualified ON public.practical_attempts
  FOR EACH ROW EXECUTE FUNCTION exam_private.keep_voided_attempt();

CREATE FUNCTION exam_private.keep_voided_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.exam_attempt_voids v WHERE v.source = NEW.source AND v.attempt_id = NEW.attempt_id) THEN
    RAISE EXCEPTION 'Lượt thi này đã bỏ nên không gửi điểm.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_voided_job BEFORE UPDATE OF status ON public.exam_sync_jobs
  FOR EACH ROW WHEN (NEW.status IN ('pending','processing')) EXECUTE FUNCTION exam_private.keep_voided_job();

CREATE FUNCTION exam_private.may_void_attempt()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- Not teachers: a teacher could otherwise clear the failed sittings of their own class.
  SELECT coalesce(public.get_my_exam_role(),'') = 'admin'
    OR (coalesce(public.get_my_exam_role(),'') IN ('teacher','proctor') AND coalesce(public.get_my_role()::text,'') = 'academic_affairs')
$$;

CREATE FUNCTION public.get_attempt_sitting(p_source text,p_attempt_id uuid)
RETURNS TABLE(used integer,max_sittings integer,passed boolean,may_void boolean,void_reason text,voided_by_name text,voided_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF coalesce(public.get_my_exam_role(),'') NOT IN ('admin','teacher','proctor') THEN
    RAISE EXCEPTION 'Chỉ nhân viên và giáo viên xem được.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH who AS (
    SELECT p.student_id::text AS st,w.class_id::text AS cl,e.module_id::text AS mo,coalesce(w.is_trial,false) AS trial
      FROM public.attempts a JOIN public.exam_windows w ON w.id = a.window_id JOIN public.exams e ON e.id = a.exam_id
      LEFT JOIN public.profiles p ON p.id = a.user_id WHERE p_source = 'theory' AND a.id = p_attempt_id
    UNION ALL
    SELECT coalesce(a.student_id::text,p.student_id::text,a.user_id::text),s.class_id::text,t.module_id::text,false
      FROM public.practical_attempts a JOIN public.practical_exam_sessions s ON s.id = a.session_id
      JOIN public.practical_exam_templates t ON t.id = s.template_id LEFT JOIN public.profiles p ON p.id = a.user_id
      WHERE p_source = 'practical' AND a.id = p_attempt_id
  )
  SELECT exam_private.module_sitting_count(who.st,who.cl,who.mo),public.final_exam_limit(),exam_private.module_passed(who.st,who.cl,who.mo),
    p_source = 'theory' AND exam_private.may_void_attempt() AND v.attempt_id IS NULL,v.reason,v.voided_by_name,v.voided_at
  FROM who LEFT JOIN public.exam_attempt_voids v ON v.source = p_source AND v.attempt_id = p_attempt_id
  WHERE NOT who.trial AND who.st IS NOT NULL AND who.cl IS NOT NULL AND who.mo IS NOT NULL;
END $$;

-- What the student sees before starting: which sitting of the module this would be.
CREATE FUNCTION public.get_my_module_sitting(p_window_id uuid)
RETURNS TABLE(used integer,max_sittings integer,passed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT exam_private.module_sitting_count(p.student_id::text,w.class_id::text,e.module_id::text),public.final_exam_limit(),
    exam_private.module_passed(p.student_id::text,w.class_id::text,e.module_id::text)
  FROM public.exam_windows w JOIN public.exams e ON e.id = coalesce(w.exam_ids[1],w.exam_id) JOIN public.profiles p ON p.id = auth.uid()
  WHERE w.id = p_window_id AND NOT w.is_deleted AND NOT coalesce(w.is_trial,false) AND p.student_id IS NOT NULL
    AND w.class_id IS NOT NULL AND e.module_id IS NOT NULL
$$;

CREATE FUNCTION public.void_exam_attempt(p_source text,p_attempt_id uuid,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_reason text := btrim(coalesce(p_reason,''));
  v_name text := (SELECT p.name FROM public.profiles p WHERE p.id = auth.uid());
  v_sitting record; v_status text; v_sent timestamptz; v_job public.exam_sync_jobs; v_entry public.grade_entries;
BEGIN
  IF NOT exam_private.may_void_attempt() THEN
    RAISE EXCEPTION 'Chỉ Giáo vụ và quản trị được bỏ lượt thi.' USING ERRCODE = '42501';
  END IF;
  -- An interrupted practical exam is reopened by the teacher in Sổ chuyên cần as the same attempt, so no sitting is lost.
  -- That app does not know voids: it would keep opening the voided row.
  IF p_source IS DISTINCT FROM 'theory' THEN
    RAISE EXCEPTION 'Chỉ bỏ được lượt thi lý thuyết. Bài thực hành chấm dở thì giáo viên mở lại ở Sổ chuyên cần để chấm tiếp.' USING ERRCODE = 'P0001';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 10 AND 180 THEN
    RAISE EXCEPTION 'Ghi lý do bỏ lượt, từ 10 đến 180 ký tự.' USING ERRCODE = 'P0001';
  END IF;
  -- Attempt first, then its job: the same lock order as a grade edit (resend_changed_grade).
  SELECT a.status,a.synced_to_ttdt_at INTO v_status,v_sent FROM public.attempts a WHERE a.id = p_attempt_id FOR UPDATE;
  IF v_status IS NULL THEN RAISE EXCEPTION 'Không tìm thấy lượt thi.' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_sitting FROM exam_private.module_sittings m WHERE m.source = p_source AND m.id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lượt này không tính vào số lần dự thi (thi thử hoặc đã bỏ trước đó).' USING ERRCODE = 'P0001';
  END IF;
  IF v_sitting.started_at < (SELECT starts_at FROM exam_private.module_exam_limit_start) THEN
    RAISE EXCEPTION 'Các lượt thi trước ngày áp dụng giới hạn chỉ tính chung một lần nên không cần bỏ.' USING ERRCODE = 'P0001';
  END IF;
  IF v_sitting.started_at < exam_private.module_round_start(v_sitting.student_id,v_sitting.class_id,v_sitting.module_id) THEN
    RAISE EXCEPTION 'Lượt này thuộc lần học trước, học viên đã học lại mô đun nên không cần bỏ.' USING ERRCODE = 'P0001';
  END IF;
  IF v_status = 'in_progress' THEN
    RAISE EXCEPTION 'Bài đang làm. Học viên vào lại bằng mã cũ để làm tiếp, hoặc chờ hết giờ hệ thống tự nộp rồi bỏ lượt.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_job FROM public.exam_sync_jobs j WHERE j.source = p_source AND j.attempt_id = p_attempt_id FOR UPDATE;
  IF v_job.status = 'processing' AND v_job.lease_until >= now() THEN
    RAISE EXCEPTION 'Điểm của lượt này đang được gửi. Chờ khoảng hai phút rồi bấm lại.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.grade_entries g JOIN public.complaint_appeals c ON c.old_entry_id = g.id
      WHERE g.source = 'exam_app' AND g.source_ref = p_attempt_id::text) THEN
    RAISE EXCEPTION 'Bài này đang phúc khảo hoặc đã phúc khảo xong nên không bỏ được.' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_entry FROM public.grade_entries g WHERE g.source = 'exam_app' AND g.source_ref = p_attempt_id::text AND g.voided_at IS NULL FOR UPDATE;
  IF FOUND THEN
    IF public.is_class_grades_locked(v_sitting.class_id) THEN
      RAISE EXCEPTION 'Sổ điểm của lớp đã chốt. Quản trị mở lại sổ điểm (ghi lý do) rồi mới bỏ được lượt này.' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.grade_entries SET voided_at = now(),voided_by = auth.uid(),voided_by_name = v_name,void_reason = 'Bỏ lượt thi: ' || v_reason
      WHERE id = v_entry.id;
  ELSIF v_sent IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.grade_entries g WHERE g.source = 'exam_app' AND g.source_ref = p_attempt_id::text) THEN
    RAISE EXCEPTION 'Điểm của lượt này đã gửi về sổ điểm cũ hoặc mô đun được miễn, App thi không tự hủy được. Báo quản trị.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.exam_sync_jobs SET status = 'cancelled',resend = false,dismissed_at = now(),dismissed_by = auth.uid(),
    dismiss_reason = 'Bỏ lượt thi: ' || v_reason,lease_until = NULL,lease_token = NULL,blocked_at = NULL,last_error = NULL,error_code = NULL,updated_at = now()
    WHERE id = v_job.id;
  -- An earlier sitting skipped because this one was delivered first is the student's latest again.
  UPDATE public.exam_sync_jobs j SET status = 'pending',attempts = 0,next_attempt_at = now(),updated_at = now()
    WHERE v_job.status = 'success' AND j.target_key = v_job.target_key AND j.status = 'superseded' AND j.completed_at < v_job.completed_at
      AND NOT EXISTS (SELECT 1 FROM public.exam_attempt_voids v WHERE v.source = j.source AND v.attempt_id = j.attempt_id)
      AND NOT EXISTS (SELECT 1 FROM public.exam_sync_jobs n WHERE n.target_key = j.target_key AND n.status = 'success' AND n.completed_at > j.completed_at);
  UPDATE public.attempts SET synced_to_ttdt_at = NULL WHERE id = p_attempt_id AND synced_to_ttdt_at IS NOT NULL;
  INSERT INTO public.exam_attempt_voids(source,attempt_id,reason,voided_by,voided_by_name) VALUES (p_source,p_attempt_id,v_reason,auth.uid(),v_name);
END $$;

REVOKE ALL ON FUNCTION exam_private.module_round_start(text,text,text),exam_private.module_sittings_pending(text,text,text),exam_private.module_sitting_count(text,text,text),exam_private.module_passed(text,text,text),
  exam_private.assert_module_sitting_allowed(text,text,text),exam_private.may_void_attempt(),exam_private.guard_practical_sitting(),
  exam_private.keep_voided_attempt(),exam_private.keep_voided_job() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_attempt_sitting(text,uuid),public.get_my_module_sitting(uuid),public.void_exam_attempt(text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_attempt_sitting(text,uuid),public.get_my_module_sitting(uuid),public.void_exam_attempt(text,uuid,text) TO authenticated;
COMMIT;
