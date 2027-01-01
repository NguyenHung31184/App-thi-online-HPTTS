import { useCallback, useEffect, useRef, useState } from 'react';
import { submitCheckIn } from '../application/submit-check-in';
import type { CheckInMessage, SessionCode } from '../domain/check-in';

/** Sends one scanned code at a time; the message stays until the next scan. */
export function useCheckIn() {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<CheckInMessage | null>(null);
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const send = useCallback(async (code: SessionCode) => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage(null);
    const next = await submitCheckIn(code);
    busy.current = false;
    if (live.current) { setMessage(next); setSending(false); }
  }, []);

  return { send, sending, message, clear: useCallback(() => setMessage(null), []) };
}
