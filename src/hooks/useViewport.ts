import { useEffect, useState } from 'react';

export interface ViewportState {
  isDesktop: boolean;
  isMobile: boolean;
  isTouch: boolean;
  width: number;
  height: number;
}

const DESKTOP_QUERY = '(min-width: 1024px)';
const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

function readViewport(): ViewportState {
  if (typeof window === 'undefined') {
    return { isDesktop: true, isMobile: false, isTouch: false, width: 1280, height: 800 };
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  const isDesktop = typeof window.matchMedia === 'function'
    ? window.matchMedia(DESKTOP_QUERY).matches
    : width >= 1024;
  const isTouch = typeof window.matchMedia === 'function'
    ? window.matchMedia(TOUCH_QUERY).matches
    : false;
  return {
    isDesktop,
    isMobile: !isDesktop,
    isTouch,
    width,
    height,
  };
}

export function useViewport(): ViewportState {
  const [state, setState] = useState<ViewportState>(() => readViewport());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mqDesktop = typeof window.matchMedia === 'function' ? window.matchMedia(DESKTOP_QUERY) : null;
    const mqTouch = typeof window.matchMedia === 'function' ? window.matchMedia(TOUCH_QUERY) : null;

    let rafId = 0;
    const update = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const next = readViewport();
        document.documentElement.setAttribute('data-layout', next.isDesktop ? 'desktop' : 'mobile');
        document.documentElement.setAttribute('data-input', next.isTouch ? 'touch' : 'pointer');
        setState((prev) =>
          prev.isDesktop === next.isDesktop &&
          prev.isTouch === next.isTouch &&
          prev.width === next.width &&
          prev.height === next.height
            ? prev
            : next
        );
      });
    };

    document.documentElement.setAttribute('data-layout', state.isDesktop ? 'desktop' : 'mobile');
    document.documentElement.setAttribute('data-input', state.isTouch ? 'touch' : 'pointer');

    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('orientationchange', update, { passive: true });
    mqDesktop?.addEventListener?.('change', update);
    mqTouch?.addEventListener?.('change', update);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      mqDesktop?.removeEventListener?.('change', update);
      mqTouch?.removeEventListener?.('change', update);
    };
  }, []);

  return state;
}
