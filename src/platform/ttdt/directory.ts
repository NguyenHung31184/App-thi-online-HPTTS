import { supabase } from '../supabase/client';

/**
 * Cổng đọc danh mục của app quản lý (TTDT): học viên, lớp, ghi danh, nghề (courses), mô đun, mô đun của nghề, tài khoản.
 *
 * Theo hợp đồng dữ liệu hai app (chỗ nối N1, N2), các bảng này thuộc app quản lý; App thi chỉ đọc. Mọi lời đọc từ App thi
 * đi qua file này, để khi App thi chuyển sang đọc qua API của app quản lý (Đợt 4) chỉ phải sửa một chỗ.
 * Mỗi hàm trả nguyên kết quả `{ data, error }` của truy vấn như trước, nên nơi gọi vẫn tự xử lý lỗi theo cách của mình.
 * Ngoại lệ có chủ đích: module identity-access đọc và ghi `profiles` của người đang đăng nhập (đăng nhập, liên kết học viên)
 * vẫn ở chỗ cũ, vì phần đăng nhập đổi riêng ở bước tự chủ đăng nhập (L14).
 * Thêm lời đọc bảng mới của app quản lý: thêm hàm ở đây, không gọi `supabase.from(...)` thẳng ở module.
 */

// ── Nghề (courses) và mô đun ──────────────────────────────────────────────────────────────

export const listCourses = () => supabase.from('courses').select('id, name, code').order('name');

export const listModules = () => supabase.from('modules').select('id, name, code').order('name');

export const selectModulesByIds = (moduleIds: string[]) => supabase.from('modules').select('id, name, code').in('id', moduleIds);

/** `course_modules` của mọi nghề, kèm tên nghề và mô đun. */
export const listCourseModulesWithCourse = () =>
  supabase.from('course_modules').select('course_id, courses:course_id (name), modules(id, name, code, is_deleted)');

/** `course_modules` của một nghề, kèm mô đun. */
export const selectCourseModulesOfCourse = (courseId: string) =>
  supabase.from('course_modules').select('modules(id, name, code, is_deleted)').eq('course_id', courseId);

export const selectModuleIdsOfCourses = (courseIds: string[]) =>
  supabase.from('course_modules').select('module_id').in('course_id', courseIds);

export const selectCourseIdsOfModule = (moduleId: string) =>
  supabase.from('course_modules').select('course_id').eq('module_id', moduleId).eq('is_deleted', false);

// ── Lớp ───────────────────────────────────────────────────────────────────────────────────

export const listClasses = () => supabase.from('classes').select('id, name, code').order('name');

export const selectClassNames = (classIds: string[]) => supabase.from('classes').select('id, name').in('id', classIds);

export const selectClassName = (classId: string) => supabase.from('classes').select('name').eq('id', classId).single();

export const selectCourseIdsOfClasses = (classIds: string[]) => supabase.from('classes').select('course_id').in('id', classIds);

export const selectActiveClassesOfCourses = (courseIds: string[]) =>
  supabase.from('classes').select('id, name, code').in('course_id', courseIds).eq('is_deleted', false).order('name');

// ── Ghi danh ──────────────────────────────────────────────────────────────────────────────

export const selectEnrollmentClassIdsOfStudent = (studentId: string) =>
  supabase.from('enrollments').select('class_id').eq('student_id', studentId);

/** Ghi danh còn hiệu lực của một học viên, kèm tên lớp; đọc từng trang theo `from`..`to`. */
export const selectActiveEnrollmentsOfStudent = (studentId: string, from: number, to: number) =>
  supabase.from('enrollments').select('id, class_id, classes(name)')
    .eq('student_id', studentId).eq('is_deleted', false).order('id').range(from, to);

export const selectActiveEnrollmentClassIds = (classIds: string[]) =>
  supabase.from('enrollments').select('class_id').in('class_id', classIds).eq('is_deleted', false);

export const selectActiveEnrollmentsWithStudents = (classId: string) =>
  supabase.from('enrollments').select('student_id, students(id, name, dob)').eq('class_id', classId).eq('is_deleted', false);

// ── Học viên ──────────────────────────────────────────────────────────────────────────────

export const selectStudentNameDob = (studentId: string) => supabase.from('students').select('name, dob').eq('id', studentId).maybeSingle();

/** Cả dòng học viên: cột ngày sinh và CCCD khác nhau giữa các đợt nhập. */
export const selectStudentRowById = (studentId: string) => supabase.from('students').select('*').eq('id', studentId).maybeSingle();

export const selectStudentRowByExamEmail = (email: string) =>
  supabase.from('students').select('*').eq('exam_account_email', email).maybeSingle();

export const selectStudentNamesByIds = (studentIds: string[]) =>
  supabase.from('students').select('id, name, student_code').in('id', studentIds);

export const selectStudentNamesByExamEmails = (emails: string[]) =>
  supabase.from('students').select('exam_account_email, name, student_code').in('exam_account_email', emails);

// ── Tài khoản (profiles), chỉ phần hiển thị tên ───────────────────────────────────────────

export const selectProfileStudentId = (userId: string) => supabase.from('profiles').select('student_id').eq('id', userId).single();

export const selectProfileNameEmailStudent = (userId: string) =>
  supabase.from('profiles').select('name, email, student_id').eq('id', userId).single();

export const selectProfileNameEmail = (userId: string) => supabase.from('profiles').select('name, email').eq('id', userId).maybeSingle();

export const selectProfilesNameEmailStudent = (userIds: string[]) =>
  supabase.from('profiles').select('id, name, email, student_id').in('id', userIds);
