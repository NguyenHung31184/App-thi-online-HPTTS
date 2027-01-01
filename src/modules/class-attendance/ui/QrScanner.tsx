import { useEffect, useRef, useState } from 'react';
import { openCamera, playCameraVideo, stopCamera } from '../../../platform/media/camera';
import { scanFrame } from '../../../platform/media/qr';
import { readSessionCode, type SessionCode } from '../domain/check-in';

const EVERY_MS = 200;

/** Rear camera; reports the first session code it sees. Mount it to start, unmount it to release the camera. */
export function QrScanner({ onCode }: { onCode: (code: SessionCode) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  const [problem, setProblem] = useState('');
  const [hint, setHint] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { report.current = onCode; }, [onCode]);

  useEffect(() => {
    const stop = new AbortController();
    const canvas = document.createElement('canvas');
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    setProblem('');
    (async () => {
      try {
        stream = await openCamera({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }, { signal: stop.signal });
        const element = video.current;
        if (!element) { stopCamera(stream); return; }
        element.srcObject = stream;
        await playCameraVideo(element, stop.signal);
        timer = setInterval(() => {
          const text = scanFrame(element, canvas);
          if (!text) return;
          const code = readSessionCode(text);
          if (!code) { setHint('Đây không phải mã điểm danh của buổi học.'); return; }
          clearInterval(timer);
          report.current(code);
        }, EVERY_MS);
      } catch (error) {
        if (stop.signal.aborted) return;
        stopCamera(stream);
        const denied = error instanceof DOMException && error.name === 'NotAllowedError';
        setProblem(denied ? 'Điện thoại chưa cho phép dùng camera. Mở quyền Camera cho trang này rồi bấm Thử lại.' : error instanceof Error ? error.message : 'Không mở được camera.');
      }
    })();
    return () => { stop.abort(); clearInterval(timer); stopCamera(stream); };
  }, [attempt]);

  if (problem) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <p>{problem}</p>
        <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-3 min-h-11 rounded-lg border border-red-300 bg-white px-4 font-semibold">Thử lại</button>
      </div>
    );
  }
  return (
    <div>
      <video ref={video} playsInline muted aria-label="Hình từ camera" className="aspect-square w-full rounded-xl bg-slate-900 object-cover" />
      <p role="status" className="mt-2 text-sm text-slate-600">{hint || 'Hướng camera vào mã QR trên màn hình của giáo viên.'}</p>
    </div>
  );
}
