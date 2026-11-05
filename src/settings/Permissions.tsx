/** Settings → Permissions: what the agent may do without asking (src/permissions/rules.ts). */

import { useEffect, useState } from 'preact/hooks';
import {
  CATEGORIES,
  CATEGORY_INFO,
  DEFAULT_PERMISSIONS,
  PERMISSIONS_KEY,
  type PermissionCategory,
  type PermissionChoice,
  type Permissions,
  normalizePermissions,
  withCategory,
  withoutSite,
} from '../permissions/rules';

const CHOICE_LABEL: Record<PermissionChoice, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

function usePermissions(): [Permissions, (next: Permissions) => void] {
  const [permissions, setPermissions] = useState<Permissions>(DEFAULT_PERMISSIONS);
  useEffect(() => {
    chrome.storage.local.get(PERMISSIONS_KEY).then((s) => setPermissions(normalizePermissions(s[PERMISSIONS_KEY]))).catch(() => {});
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[PERMISSIONS_KEY]) setPermissions(normalizePermissions(changes[PERMISSIONS_KEY].newValue));
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);
  const save = (next: Permissions) => {
    setPermissions(next);
    void chrome.storage.local.set({ [PERMISSIONS_KEY]: next });
  };
  return [permissions, save];
}

function Choices({ category, value, onPick }: { category: PermissionCategory; value: PermissionChoice; onPick: (c: PermissionChoice) => void }) {
  const { label, choices } = CATEGORY_INFO[category];
  return (
    <div class="perm-choices inline-flex shrink-0 rounded-lg border border-line bg-bg-1 p-0.5" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice} type="button" role="radio" aria-checked={value === choice ? 'true' : 'false'}
          data-category={category} data-choice={choice}
          class={`rounded-md px-3 py-1 text-[12px] font-medium ${value === choice
            ? choice === 'block' ? 'bg-danger/15 text-danger' : choice === 'allow' ? 'bg-ok/15 text-ok' : 'bg-accent/15 text-accent'
            : 'text-fg-2 hover:text-fg-1'}`}
          onClick={() => onPick(choice)}>
          {CHOICE_LABEL[choice]}
        </button>
      ))}
    </div>
  );
}

export function PermissionsSection() {
  const [permissions, save] = usePermissions();
  return (
    <div class="flex flex-col gap-4">
      <p class="m-0 text-[13px] text-fg-1">
        Typing, clicking and attaching files go ahead. A final action (submit, send, delete, pay) asks you first:
        <strong> Approve once</strong>, <strong>Deny</strong>, or <strong>Always allow on this site</strong>.
      </p>

      <ul id="perm-categories" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
        {CATEGORIES.map((category) => {
          const info = CATEGORY_INFO[category];
          return (
            <li key={category} class="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div class="min-w-0">
                <p class="m-0 flex items-center gap-2 text-[13px] font-semibold">
                  {info.label}
                  <span class={`pill ${info.kind === 'commit' ? 'pill-warn' : 'pill-ok'}`}>{info.kind === 'commit' ? 'final' : 'preparation'}</span>
                </p>
                <p class="hint m-0">{info.examples}{category === 'payment' ? ' · always asks, can be blocked' : ''}</p>
              </div>
              <Choices category={category} value={permissions.categories[category]}
                onPick={(choice) => save(withCategory(permissions, category, choice))} />
            </li>
          );
        })}
      </ul>

      <div class="flex flex-col gap-2">
        <h3 class="panel-title m-0">Allowed on specific sites</h3>
        {permissions.sites.length === 0
          ? <p id="perm-sites-empty" class="hint m-0">None yet. Choose “Always allow on this site” on an approval card to add one.</p>
          : (
            <ul id="perm-sites" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
              {permissions.sites.map((site) => (
                <li key={`${site.origin}|${site.category}`} class="flex items-center justify-between gap-3 p-3">
                  <span class="min-w-0">
                    <span class="block truncate text-[13px] font-medium">{site.origin.replace(/^https?:\/\//, '')}</span>
                    <span class="hint">{CATEGORY_INFO[site.category].label}</span>
                  </span>
                  <button type="button" class="btn btn-ghost perm-site-remove" data-origin={site.origin} data-category={site.category}
                    onClick={() => save(withoutSite(permissions, site.origin, site.category))}>Remove</button>
                </li>
              ))}
            </ul>
          )}
      </div>

      <div class="rounded-xl border border-line bg-bg-0 p-3">
        <p class="m-0 text-[13px] font-semibold">Always yours</p>
        <p class="hint m-0">Passwords, one-time codes and card numbers: the agent never types them. The page asks you, you type, and press Done. No setting changes this.</p>
      </div>

      <button id="perm-reset" type="button" class="btn btn-ghost self-start" onClick={() => save(DEFAULT_PERMISSIONS)}>Reset to defaults</button>
    </div>
  );
}
