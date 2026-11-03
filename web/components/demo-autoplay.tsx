'use client';

import { useEffect, useRef, useState } from 'react';

// The first scene is shorter, so a visitor sees the demo move right away.
const FIRST_SCENE_MS = 3500;
const SCENE_MS = 4500;
const TICK_MS = 100;

/**
 * Plays the CSS-only demo tabs in a loop. The current scene's progress is a tint filling its tab
 * (--demo-progress on .demo, drawn in globals.css). It only moves the radio inputs the tabs already use, so
 * without script the demo still works by clicking. Pauses on hover, on keyboard focus and while off screen;
 * a tab chosen by the person stops it; no autoplay for visitors who prefer reduced motion.
 */
export function DemoAutoplay() {
  const ref = useRef<HTMLSpanElement>(null);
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
    demo.addEventListener('focusin', enter);
    demo.addEventListener('focusout', leave);
    const observer = new IntersectionObserver(([entry]) => { visible.current = entry.isIntersecting; }, { threshold: 0.1 });
    observer.observe(demo);

    return () => {
      inputs.forEach((input) => input.removeEventListener('change', onChange));
      demo.removeEventListener('mouseenter', enter);
      demo.removeEventListener('mouseleave', leave);
      demo.removeEventListener('focusin', enter);
      demo.removeEventListener('focusout', leave);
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

  useEffect(() => {
    const demo = ref.current?.closest<HTMLElement>('.demo');
    demo?.style.setProperty('--demo-progress', String(playing ? progress : 0));
  }, [playing, progress]);

  return <span ref={ref} hidden />;
}
