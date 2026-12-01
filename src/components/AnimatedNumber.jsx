import { useEffect, useRef, useState } from 'react';

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function formatTabularValue(value, decimals = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export default function AnimatedNumber({
  value,
  decimals = 0,
  duration = 680,
  prefix = '',
  suffix = '',
  className = '',
}) {
  const target = Number.isFinite(Number(value)) ? Number(value) : 0;
  const [display, setDisplay] = useState(() => (prefersReducedMotion() ? target : 0));
  const currentRef = useRef(display);
  const rafRef = useRef(null);

  useEffect(() => {
    if (prefersReducedMotion() || duration <= 0) {
      currentRef.current = target;
      setDisplay(target);
      return undefined;
    }

    const from = Number.isFinite(currentRef.current) ? currentRef.current : 0;
    if (Math.abs(target - from) < 1e-6) {
      currentRef.current = target;
      setDisplay(target);
      return undefined;
    }

    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      // easeOutExpo for crisp, snappy medical dashboard feel
      const eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
      const next = from + (target - from) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [target, duration]);

  const rounded = decimals > 0 ? Number(display.toFixed(decimals)) : Math.round(display);

  return (
    <span className={`tabular-num ${className}`.trim()} dir="ltr">
      {prefix}
      {formatTabularValue(rounded, decimals)}
      {suffix}
    </span>
  );
}
