/**
 * Settings → Permissions: what the agent may do without asking (src/permissions/rules.ts).
 *
 * Since 0.9 the choices are a draft: this component reports them upward and the
 * page writes them with one Save. Nothing here touches chrome.storage.
 */

import {
  CATEGORIES,
  CATEGORY_INFO,
  DEFAULT_PERMISSIONS,
  type PermissionCategory,
  type PermissionChoice,
  type Permissions,
  withCategory,
  withoutSite,
} from '../permissions/rules';

const CHOICE_LABEL: Record<PermissionChoice, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

function Choices({ category, value, onPick }: { category: PermissionCategory; value: PermissionChoice; onPick: (c: PermissionChoice) => void }) {
  const { label, choices } = CATEGORY_INFO[category];
  return (
    <div class="perm-choices inline-flex shrink-0 rounded-lg border border-line bg-bg-1 p-0.5" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice} type="button" role="radio" aria-checked={value === choice ? 'true' : 'false'}
          data-category={category} data-choice={choice}
          class={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${value === choice
            ? choice === 'block' ? 'bg-danger/15 text-danger' : choice === 'allow' ? 'bg-ok/15 text-ok' : 'bg-accent/15 text-accent'
            : 'text-fg-2 hover:bg-bg-2 hover:text-fg-1'}`}
          onClick={() => onPick(choice)}>
          {CHOICE_LABEL[choice]}
        </button>
      ))}
    </div>
  );
}

export function PermissionsSection({ permissions, onChange }: { permissions: Permissions; onChange: (next: Permissions) => void }) {
  return (
    <div class="flex flex-col gap-5">
      <p class="m-0 text-[13px] leading-relaxed text-fg-1">
        Typing, clicking and attaching files go ahead. A final action (submit, send, delete, pay) asks you first:
        <strong> Approve once</strong>, <strong>Deny</strong>, or <strong>Always allow on this site</strong>.
      </p>

      <ul id="perm-categories" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
        {CATEGORIES.map((category) => {
          const info = CATEGORY_INFO[category];
          return (
            <li key={category} class="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div class="min-w-0">
                <p class="m-0 flex items-center gap-2 text-[13px] font-semibold">
                  {info.label}
                  <span class={`pill ${info.kind === 'commit' ? 'pill-warn' : 'pill-ok'}`}>{info.kind === 'commit' ? 'final' : 'preparation'}</span>
                </p>
                <p class="hint m-0">{info.examples}{category === 'payment' ? ' · always asks, can be blocked' : ''}</p>
              </div>
              <Choices category={category} value={permissions.categories[category]}
                onPick={(choice) => onChange(withCategory(permissions, category, choice))} />
            </li>
          );
        })}
      </ul>

      <div class="flex flex-col gap-2">
        <h3 class="panel-title m-0">Allowed on specific sites</h3>
        {permissions.sites.length === 0
          ? (
            <div id="perm-sites-empty" class="rounded-xl border border-dashed border-line bg-bg-0 p-3">
              <p class="m-0 text-[12px] text-fg-2">None yet. Choose <strong>Always allow on this site</strong> on an approval card to add one.</p>
            </div>
          )
          : (
            <ul id="perm-sites" class="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line bg-bg-0 p-0">
              {permissions.sites.map((site) => (
                <li key={`${site.origin}|${site.category}`} class="flex items-center justify-between gap-3 p-3">
                  <span class="min-w-0">
                    <span class="block truncate text-[13px] font-medium">{site.origin.replace(/^https?:\/\//, '')}</span>
                    <span class="hint">{CATEGORY_INFO[site.category].label}</span>
                  </span>
                  <button type="button" class="btn btn-ghost perm-site-remove" data-origin={site.origin} data-category={site.category}
                    onClick={() => onChange(withoutSite(permissions, site.origin, site.category))}>Remove</button>
                </li>
              ))}
            </ul>
          )}
      </div>

      <div class="rounded-xl border border-line bg-bg-0 p-3">
        <p class="m-0 text-[13px] font-semibold">Always yours</p>
        <p class="hint m-0">Passwords, one-time codes and card numbers: the agent never types them. The page asks you, you type, and press Done. No setting changes this.</p>
      </div>

      <button id="perm-reset" type="button" class="btn btn-ghost self-start" onClick={() => onChange(DEFAULT_PERMISSIONS)}>Reset to defaults</button>
    </div>
  );
}
