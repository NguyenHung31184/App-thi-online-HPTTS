/**
 * Student check-in by the QR of a class session (owner, 01/01/2027). The code changes every minute and is made and checked by the
 * shared database (RPC attendance_qr_check_in, migration 202701011500 in the management app); this app only reads the QR and reports.
 */
export interface SessionCode {
  sessionId: string;
  code: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CODE = /^[0-9a-f]{12}$/i;

/** The session and code in a scanned text or in the page's own query string; null when it is some other QR. */
export function readSessionCode(text: string): SessionCode | null {
  const query = text.includes('?') ? text.slice(text.indexOf('?') + 1).split('#')[0] : '';
  const params = new URLSearchParams(query);
  const sessionId = params.get('b') ?? '';
  const code = params.get('m') ?? '';
  return UUID.test(sessionId) && CODE.test(code) ? { sessionId, code } : null;
}

export type CheckInStatus = 'ok' | 'already' | 'expired' | 'closed' | 'not_in_class' | 'unknown' | 'signed_out';

export interface CheckInResult {
  status: CheckInStatus;
  className?: string;
  checkedAt?: string;
}

export interface CheckInMessage {
  done: boolean;
  title: string;
  detail: string;
}

const time = (iso: string | undefined) =>
  iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : '';

export function checkInMessage(result: CheckInResult): CheckInMessage {
  const where = result.className ? `Lớp ${result.className}` : 'Buổi học';
  switch (result.status) {
    case 'ok':
      return { done: true, title: 'Đã ghi nhận bạn có mặt', detail: `${where}, lúc ${time(result.checkedAt)}. Giáo viên soát lại danh sách rồi mới tính giờ học.` };
    case 'already':
      return { done: true, title: 'Bạn đã điểm danh buổi này rồi', detail: `${where}, lúc ${time(result.checkedAt)}. Không cần quét lại.` };
    case 'expired':
      return { done: false, title: 'Mã này đã hết hạn', detail: 'Mã đổi mỗi phút. Quét lại mã đang hiện trên màn hình của giáo viên.' };
    case 'closed':
      return { done: false, title: 'Giáo viên đã chốt buổi học', detail: 'Bạn có mặt mà chưa kịp quét thì báo giáo viên thêm tên.' };
    case 'not_in_class':
      return { done: false, title: 'Tài khoản này không có trong lớp của buổi học', detail: 'Kiểm tra bạn đăng nhập đúng tài khoản của mình. Đúng rồi mà vẫn báo thế này thì báo giáo viên.' };
    case 'signed_out':
      return { done: false, title: 'Cần đăng nhập', detail: 'Đăng nhập bằng mã học viên rồi quét lại.' };
    case 'unknown':
      return { done: false, title: 'Không tìm thấy buổi học của mã này', detail: 'Quét lại mã đang hiện trên màn hình của giáo viên.' };
  }
}
