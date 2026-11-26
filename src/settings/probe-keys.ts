/**
 * Find across profiles (0.9.1): the two records `browser_profile_probe` keeps in each profile, shared by the
 * service worker (which honours and writes them) and the Settings page (which shows and changes them). Pure.
 *
 * - PROBE_OPT_OUT_KEY: true keeps this profile out of every agent search. Only the Settings page writes it: only an
 *   extension page can write chrome.storage, and no bridge message writes it, so an agent cannot turn it off.
 * - PROBE_ACTIVITY_KEY: the last 20 searches here, site and outcome only (never the text searched for).
 */
export const PROBE_OPT_OUT_KEY = 'bz_probe_opt_out';
export const PROBE_ACTIVITY_KEY = 'bz_probe_activity';

export interface ProbeActivity { at: number; site: string; outcome: string }

export function normalizeProbeActivity(raw: unknown): ProbeActivity[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is ProbeActivity => Boolean(e) && typeof e === 'object'
      && Number.isFinite((e as ProbeActivity).at) && typeof (e as ProbeActivity).site === 'string' && typeof (e as ProbeActivity).outcome === 'string')
    .slice(0, 20);
}
