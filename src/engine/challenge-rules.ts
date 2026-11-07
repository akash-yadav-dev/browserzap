/**
 * Page engine: when a CAPTCHA widget on the page is a challenge for the person (backlog E-7).
 *
 * Many sites load reCAPTCHA or Turnstile in the background (invisible mode, or a widget kept hidden until a form is
 * sent). Signed-in Medium pages did, and every snapshot said "Verification page detected" with `task_pause` as the
 * next action, handing a working page to the person. A widget counts only when a person can see it at a size they
 * could interact with. Pure, so tests/challenge-rules.test.mjs can pin it.
 */

export interface WidgetFacts {
  visible: boolean;
  width: number;
  height: number;
  /** The iframe's src, or '' for an element. */
  src: string;
  /** Cloudflare's whole-page challenge form: it is the page, whatever its size. */
  challengeForm: boolean;
}

/** Smaller than this in either direction is a badge or a placeholder, not something to solve. */
export const MIN_WIDGET_PX = 60;

export function widgetIsChallenge(f: WidgetFacts): boolean {
  if (!f.visible) return false;
  if (f.challengeForm) return true;
  // reCAPTCHA's invisible mode shows only a badge (and its challenge frame stays hidden until triggered).
  if (/[?&]size=invisible\b/.test(f.src)) return false;
  return f.width >= MIN_WIDGET_PX && f.height >= MIN_WIDGET_PX;
}
