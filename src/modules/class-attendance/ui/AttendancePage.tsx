import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../identity-access/public';
import { readSessionCode, type SessionCode } from '../domain/check-in';
import { useCheckIn } from '../queries/use-check-in';
import { QrScanner } from './QrScanner';

const BUTTON = 'inline-flex min-h-12 w-full items-center justify-center rounded-xl px-5 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700';

/** Student check-in: scan the code the teacher shows, or open its link from the phone's own camera. */
export default function AttendancePage() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { send, sending, message, clear } = useCheckIn();
  const [scanning, setScanning] = useState(false);

  // Opened from a link: send it once and drop the code from the address bar.
  useEffect(() => {
    const code = readSessionCode(location.search);
    if (!code || !user) return;
    navigate(location.pathname, { replace: true });
    void send(code);
  }, [location.pathname, location.search, navigate, send, user]);

  const onCode = useCallback((code: SessionCode) => { setScanning(false); void send(code); }, [send]);

  if (!user) {
    return (
      <div className="mx-auto max-w-md space-y-4">
        <h2 className="text-xl font-bold text-slate-900">Điểm danh buổi học</h2>
        <p className="text-slate-700">Điểm danh cần đăng nhập bằng mã học viên và mật khẩu. Xác thực CCCD thôi thì chưa đủ.</p>
        <Link to="/login" className={`${BUTTON} bg-brand-500 text-white hover:bg-brand-600`}>Đăng nhập</Link>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h2 className="text-xl font-bold text-slate-900">Điểm danh buổi học</h2>
      {!scanning && !message && !sending && <p className="text-slate-700">Giáo viên chiếu mã QR trong lớp. Bấm nút dưới đây rồi hướng camera vào mã.</p>}
      {sending && <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-slate-700">Đang gửi điểm danh...</p>}
      {message && (
        <div role={message.done ? 'status' : 'alert'} className={`rounded-xl border p-4 ${message.done ? 'border-green-200 bg-green-50 text-green-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
          <p className="text-lg font-bold">{message.title}</p>
          <p className="mt-1">{message.detail}</p>
        </div>
      )}
      {scanning && <QrScanner onCode={onCode} />}
      {scanning ? (
        <button type="button" onClick={() => setScanning(false)} className={`${BUTTON} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50`}>Dừng quét</button>
      ) : !sending && !message?.done && (
        <button type="button" onClick={() => { clear(); setScanning(true); }} className={`${BUTTON} bg-brand-500 text-white hover:bg-brand-600`}>{message ? 'Quét lại' : 'Quét mã điểm danh'}</button>
      )}
      {message?.done && !scanning && <Link to="/dashboard" className={`${BUTTON} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50`}>Về trang chủ</Link>}
    </div>
  );
}
