import { useEffect, useMemo, useState } from 'react';

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function ProgressiveAnswer({ text, animate = false, className = 'agent-answer chat-answer-body' }) {
  const fullText = String(text ?? '');
  const lines = useMemo(() => fullText.split('\n'), [fullText]);
  const shouldAnimate = Boolean(animate && lines.length > 1 && !prefersReducedMotion());

  const [visibleLines, setVisibleLines] = useState(() => (shouldAnimate ? 1 : lines.length));

  useEffect(() => {
    if (!shouldAnimate) {
      setVisibleLines(lines.length);
      return undefined;
    }

    setVisibleLines(1);
    const totalSteps = lines.length;
    const stepMs = Math.max(26, Math.min(75, Math.round(700 / totalSteps)));

    const timer = setInterval(() => {
      setVisibleLines((prev) => {
        if (prev >= totalSteps) {
          clearInterval(timer);
          return totalSteps;
        }
        return prev + 1;
      });
    }, stepMs);

    return () => clearInterval(timer);
  }, [fullText, lines.length, shouldAnimate]);

  const isRevealing = shouldAnimate && visibleLines < lines.length;
  const shownText = isRevealing ? lines.slice(0, visibleLines).join('\n') : fullText;

  return (
    <div className="progressive-answer-wrap">
      <pre className={className} dir="auto">
        {shownText}
      </pre>
      {isRevealing && (
        <button
          type="button"
          className="btn-link-subtle small"
          onClick={() => setVisibleLines(lines.length)}
        >
          إظهار كامل الإجابة
        </button>
      )}
    </div>
  );
}
