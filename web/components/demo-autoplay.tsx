'use client';

import { useEffect, useRef, useState } from 'react';

// The first scene is shorter, so a visitor sees the demo move right away.
const FIRST_SCENE_MS = 3500;
const SCENE_MS = 4500;
const TICK_MS = 100;

/**
 * Plays the CSS-only demo tabs in a loop: one scene every SCENE_MS, a progress bar for the current one.
 * It only moves the radio inputs the tabs already use, so without script the demo still works by clicking.
 * Pauses on hover and while off screen; a tab chosen by the person stops it until Play; no autoplay for
 * visitors who prefer reduced motion.
 */
export function DemoAutoplay() {
  const ref = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const hovered = useRef(false);
  const visible = useRef(false);
  const elapsed = useRef(0);

  useEffect(() => {
    const demo = ref.current?.closest('.demo');
    if (!demo) return;
    const inputs = Array.from(demo.querySelectorAll<HTMLInputElement>('input[name="demo"]'));
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);

    // A tab the person picks stops the loop on that scene.
    const onChange = (event: Event) => {
      if (event.isTrusted) {
        setPlaying(false);
        elapsed.current = 0;
        setProgress(0);
      }
    };
    inputs.forEach((input) => input.addEventListener('change', onChange));
    const enter = () => { hovered.current = true; };
    const leave = () => { hovered.current = false; };
    demo.addEventListener('mouseenter', enter);
    demo.addEventListener('mouseleave', leave);
    const observer = new IntersectionObserver(([entry]) => { visible.current = entry.isIntersecting; }, { threshold: 0.1 });
    observer.observe(demo);

    return () => {
      inputs.forEach((input) => input.removeEventListener('change', onChange));
      demo.removeEventListener('mouseenter', enter);
      demo.removeEventListener('mouseleave', leave);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (hovered.current || !visible.current || document.hidden) return;
      elapsed.current += TICK_MS;
      const inputs = Array.from(ref.current?.closest('.demo')?.querySelectorAll<HTMLInputElement>('input[name="demo"]') ?? []);
      const current = inputs.findIndex((input) => input.checked);
      const sceneMs = current === 0 ? FIRST_SCENE_MS : SCENE_MS;
      if (elapsed.current >= sceneMs) {
        elapsed.current = 0;
        const next = inputs[(current + 1) % inputs.length];
        if (next) next.checked = true;
      }
      setProgress(Math.min(1, elapsed.current / sceneMs));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);

  return (
    <div ref={ref} className="mx-auto mb-3 flex w-full max-w-md items-center gap-3">
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-soft" aria-hidden="true">
        <div className="h-full rounded-full bg-brand transition-[width] duration-100 ease-linear" style={{ width: `${playing ? progress * 100 : 0}%` }} />
      </div>
      <button
        type="button"
        onClick={() => setPlaying((value) => !value)}
        className="rounded-full border border-line bg-surface px-3 py-0.5 text-[12px] font-medium text-muted hover:text-fg"
        aria-label={playing ? 'Pause the demo' : 'Play the demo'}
      >
        {playing ? '❚❚ Pause' : '▶ Play'}
      </button>
    </div>
  );
}
