'use client';

import { useState } from 'react';
import { Mark } from '@/components/mark';
import { storeLink } from '@/lib/site';

const LINKS = [
  { href: '/#demo', label: 'Product' },
  { href: '/use-cases', label: 'Use cases' },
  { href: '/compare', label: 'Compare' },
  { href: '/docs', label: 'Docs' },
  { href: '/benchmarks', label: 'Benchmarks' },
  { href: '/#pricing', label: 'Pricing' },
  { href: '/ideas', label: 'Roadmap' },
];

/**
 * The site header.
 *
 * Below 768px every nav link and the call to action collapse into one menu
 * panel behind the menu button. The button's `aria-expanded` is the single
 * source of truth: the icon, the label and the panel all read from it, so they
 * cannot drift apart.
 */
export function SiteHeader() {
  const [open, setOpen] = useState(false);

  function toggleTheme() {
    const root = document.documentElement;
    const isDark =
      root.classList.contains('dark') ||
      (!root.classList.contains('light') && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.classList.remove('dark', 'light');
    root.classList.add(isDark ? 'light' : 'dark');
    try {
      localStorage.setItem('bz-theme', isDark ? 'light' : 'dark');
    } catch {
      /* storage blocked: the choice just is not remembered */
    }
  }

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/85 backdrop-blur">
      <div className="wrap flex h-16 items-center justify-between gap-4">
        <a
          href="/"
          className="flex items-center gap-2.5 text-[18px] font-semibold tracking-[-0.015em] no-underline"
          aria-label="BrowserZap home"
        >
          <Mark className="size-7 shrink-0" />
          BrowserZap
        </a>

        {/* Desktop navigation */}
        <nav aria-label="Main" className="hidden items-center gap-1 text-[14px] lg:flex">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} className="whitespace-nowrap rounded-lg px-3 py-2 text-muted no-underline hover:text-fg">
              {link.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={toggleTheme}
            className="grid size-9 place-items-center rounded-lg text-muted hover:bg-soft hover:text-fg"
            aria-label="Switch between light and dark theme"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9Z" />
            </svg>
          </button>

          {/* Desktop call to action. On a phone it moves into the menu below. */}
          <a href={storeLink('header')} className="btn-nav ml-1 hidden whitespace-nowrap lg:inline-flex" data-ml-goal="store_click" data-ml-goal-place="header" rel="noopener">
            Add to Chrome
          </a>

          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="ml-1 grid size-9 place-items-center rounded-lg text-muted hover:bg-soft hover:text-fg lg:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
          >
            {open ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Menu panel: every link, and the call to action inside it, on small screens only. */}
      <div id="mobile-nav" className={open ? 'border-t border-line bg-canvas lg:hidden' : 'hidden'}>
        <nav aria-label="Mobile" className="wrap flex flex-col gap-1 py-3 text-[15px]">
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              onClick={() => setOpen(false)}
              className="rounded-lg px-3 py-2.5 text-muted no-underline hover:bg-soft hover:text-fg"
            >
              {link.label}
            </a>
          ))}
          <a href={storeLink('header-mobile')} onClick={() => setOpen(false)} className="btn-primary mt-2 w-full" data-ml-goal="store_click" data-ml-goal-place="header-mobile" rel="noopener">
            Add to Chrome
          </a>
        </nav>
      </div>
    </header>
  );
}
