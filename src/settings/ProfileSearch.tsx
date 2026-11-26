/**
 * Settings → Permissions → Agent searches (find across profiles, 0.9.1).
 *
 * An agent working in another Chrome profile may ask BrowserZap to look in this one (browser_profile_probe): a
 * background tab, read-only, closed again. This block lets the person keep this profile out of those searches and
 * shows the recent ones. It saves at once, like the pairing fields under Advanced: a privacy switch must not wait
 * for a Save press.
 */

import { useEffect, useState } from 'preact/hooks';
import { PROBE_ACTIVITY_KEY, PROBE_OPT_OUT_KEY, type ProbeActivity, normalizeProbeActivity } from './probe-keys';

export function ProfileSearchSection() {
  const [optOut, setOptOut] = useState(false);
  const [activity, setActivity] = useState<ProbeActivity[]>([]);

  useEffect(() => {
    const load = () => chrome.storage.local.get([PROBE_OPT_OUT_KEY, PROBE_ACTIVITY_KEY]).then((s) => {
      setOptOut(s[PROBE_OPT_OUT_KEY] === true);
      setActivity(normalizeProbeActivity(s[PROBE_ACTIVITY_KEY]));
    }).catch(() => {});
    load();
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && (PROBE_OPT_OUT_KEY in changes || PROBE_ACTIVITY_KEY in changes)) load();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  const toggle = (next: boolean) => {
    setOptOut(next);
    chrome.storage.local.set({ [PROBE_OPT_OUT_KEY]: next }).catch(() => setOptOut(!next));
  };

  return (
    <div class="flex flex-col gap-2 border-t border-line pt-4" id="profile-search">
      <h3 class="m-0 text-[13px] font-semibold">Agent searches in this profile</h3>
      <p class="m-0 text-[12px] text-fg-2">
        An agent working in another profile can check whether a site or project is here: a background tab, read-only,
        closed again. It learns only "signed in", "found" and a count — never page text or names.
      </p>
      <label class="flex items-center gap-2 text-[13px]">
        <input id="probe-opt-out" type="checkbox" checked={optOut} onChange={(e) => toggle((e.currentTarget as HTMLInputElement).checked)} />
        Keep this profile out of agent searches
      </label>
      {activity.length > 0 ? (
        <ul class="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px] text-fg-2" aria-label="Recent agent searches">
          {activity.slice(0, 5).map((a) => (
            <li key={`${a.at}-${a.site}`}>{new Date(a.at).toLocaleString()} · {a.site} · {a.outcome}</li>
          ))}
        </ul>
      ) : (
        <p class="m-0 text-[12px] text-fg-2">No agent has searched this profile yet.</p>
      )}
    </div>
  );
}
