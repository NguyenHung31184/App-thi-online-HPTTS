/** A grade TTDT refused: sending stopped until a person acts, or an admin dropped it. */
export interface SyncProblem {
  id: string;
  source: 'theory' | 'practical';
  attempt_id: string;
  status: 'blocked' | 'cancelled';
  error_code: string | null;
  last_error: string | null;
  attempts: number;
  completed_at: string;
  blocked_at: string | null;
  dismissed_at: string | null;
  dismissed_by_name: string | null;
  dismiss_reason: string | null;
  class_id: string | null;
  class_code: string | null;
  class_name: string | null;
  student_code: string | null;
  student_name: string | null;
  module_name: string | null;
  exam_title: string | null;
}

export interface ProblemHelp { reason: string; fix: string }

const HELP: Record<string, ProblemHelp> = {
  GRADES_LOCKED: {
    reason: 'Sổ điểm của lớp đã chốt.',
    fix: 'Nhờ quản trị hoặc giám đốc mở lại sổ điểm ở app quản lý (ghi lý do). Mở xong điểm tự gửi trong vài phút, sau đó chốt lại. Bài chấm thử thì bấm "Bỏ, không gửi".',
  },
  CLASS_ARCHIVED: { reason: 'Lớp đã kết thúc và được lưu trữ, không ghi thêm điểm được.', fix: 'Báo quản trị kiểm tra bài này có phải điểm thật không.' },
  EXAM_STUDENT_NOT_IN_CLASS: { reason: 'Học viên không có trong lớp của kỳ thi, hoặc đã rút khỏi lớp.', fix: 'Giáo vụ kiểm tra danh sách lớp ở app quản lý. Thêm học viên vào đúng lớp rồi bấm "Gửi lại".' },
  MODULE_NOT_IN_PROGRAM: { reason: 'Mô-đun của đề thi không thuộc chương trình của lớp.', fix: 'Kiểm tra mô-đun của đề thi hoặc chương trình của lớp, sửa cho khớp rồi bấm "Gửi lại".' },
  FINAL_LIMIT: { reason: 'Học viên đã dự thi đủ 3 lần mô-đun này.', fix: 'Bài này không vào sổ điểm: bấm "Bỏ, không gửi" và ghi lý do. Nếu một lần thi trước bị ghi nhầm, nhờ giáo vụ hủy điểm nhập tay đó ở sổ điểm rồi bấm "Gửi lại".' },
  APPEAL_GRADE: { reason: 'Bài này đã phúc khảo, điểm hội đồng duyệt được giữ.', fix: 'Bấm "Bỏ, không gửi" và ghi lý do. Điểm phúc khảo sai thì mở lại đơn ở màn Khiếu nại, phúc khảo của app quản lý.' },
  MODULE_RETAKEN: { reason: 'Bài này thuộc lần học trước, học viên đã có quyết định học lại mô-đun.', fix: 'Bài không vào sổ điểm của lần học mới: bấm "Bỏ, không gửi" và ghi lý do. Quyết định ghi nhầm thì nhờ giáo vụ hủy ở sổ điểm rồi bấm "Gửi lại".' },
  FINAL_EXISTS: { reason: 'Học viên đã đạt mô-đun này nên không nhận thêm bài thi.', fix: 'Giữ điểm đang có thì bấm "Bỏ, không gửi" và ghi lý do. Muốn cho luyện tập thì tạo kỳ thi thử.' },
  MAPPING_MISSING: { reason: 'Thiếu mô-đun, lớp hoặc học viên.', fix: 'Đề thi phải có mô-đun, kỳ thi phải có lớp, tài khoản thi phải đã xác thực CCCD. Bổ sung phần thiếu rồi bấm "Gửi lại".' },
  RETRY_LIMIT: { reason: 'Đã thử nhiều lần trong khoảng 3 ngày mà hệ thống nhận điểm vẫn lỗi.', fix: 'Báo quản trị kiểm tra kết nối. Khi hệ thống chạy lại, bấm "Gửi lại".' },
};
const INVALID: ProblemHelp = { reason: 'Điểm hoặc thông tin bài thi không hợp lệ.', fix: 'Mở chi tiết lỗi, sửa bài thi hoặc điểm rồi bấm "Gửi lại".' };
const OTHER: ProblemHelp = { reason: 'Hệ thống nhận điểm từ chối.', fix: 'Mở chi tiết lỗi để xem lý do. Sửa xong thì bấm "Gửi lại".' };
const INVALID_CODES = new Set(['EXAM_RESULT_INVALID', 'VALIDATION_FAILED', 'SCORE_INVALID', 'ATTEMPT_NOT_FOUND']);

export function problemHelp(code: string | null | undefined): ProblemHelp {
  if (!code) return OTHER;
  return Object.hasOwn(HELP, code) ? HELP[code] : INVALID_CODES.has(code) ? INVALID : OTHER;
}

export const MIN_DISMISS_REASON = 10;

/** Text for the header chip; what needs a person comes before what is only waiting. */
export function queueSummary(counts: { waiting: number; blocked: number }): { tone: 'blocked' | 'waiting' | 'clear'; text: string } {
  if (counts.blocked > 0) return { tone: 'blocked', text: `Điểm: ${counts.blocked} bài cần xử lý` };
  if (counts.waiting > 0) return { tone: 'waiting', text: `Điểm: ${counts.waiting} bài chờ gửi` };
  return { tone: 'clear', text: 'Điểm: đã gửi hết' };
}
