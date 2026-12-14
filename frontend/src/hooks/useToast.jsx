import { useCallback, useEffect, useState } from "react";

export function useToast() {
  const [notice, setNotice] = useState(null);
  const notify = useCallback(text => setNotice(text ? { text } : null), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  const toast = notice && <p className="toast" role="status">{notice.text}</p>;
  return [toast, notify];
}
