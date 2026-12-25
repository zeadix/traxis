import { useCallback, useRef, useState } from "react";

const preference = "xv-skip-launch";

function readPreference() {
  try { return localStorage.getItem(preference) === "1"; }
  catch { return false; }
}

export function useLaunch(autoShow: boolean) {
  const [skip, setSkip] = useState(readPreference);
  const [page, setPage] = useState(autoShow && !skip);
  const touched = useRef(false);
  const save = useCallback((value: boolean) => {
    try {
      if (value) localStorage.setItem(preference,"1");
      else localStorage.removeItem(preference);
    } catch { /* The preference still works for this session. */ }
    setSkip(value);
  }, []);
  const show = useCallback(() => {
    touched.current = true;
    setPage(true);
  }, []);
  const close = useCallback(() => {
    touched.current = true;
    setPage(false);
  }, []);
  const desktopReady = useCallback(() => {
    if (!touched.current && !readPreference()) show();
  }, [show]);
  return {page,show,close,skip,save,desktopReady};
}
