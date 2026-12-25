"use client";

import { SCOPE_OPTIONS } from "./grants";

type Perm = { code: string; moduleCode: string; supportsScope: boolean; description: string };

/**
 * Permission matrix grouped by module. Checkbox `perm:<code>`; for scoped permissions a native
 * select `scope:<code>` limited to the scopes the permission supports (others are always "all").
 */
export function PermissionMatrix({
  permissions,
  granted,
  readOnly = false,
}: {
  permissions: Perm[];
  granted: Record<string, string>;
  readOnly?: boolean;
}) {
  const modules = [...new Set(permissions.map((p) => p.moduleCode))];
  return (
    <div className="grid gap-4">
      {modules.map((m) => (
        <fieldset key={m} className="rounded-xl border">
          <legend className="ml-3 px-1 text-sm font-medium capitalize">{m}</legend>
          <ul className="divide-y">
            {permissions
              .filter((p) => p.moduleCode === m)
              .map((p) => {
                const scope = granted[p.code];
                const on = scope !== undefined;
                return (
                  <li key={p.code} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                    <label className="flex min-w-0 flex-1 items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        name={`perm:${p.code}`}
                        defaultChecked={on}
                        disabled={readOnly}
                        className="mt-0.5 size-4 rounded border-input accent-primary"
                      />
                      <span className="grid min-w-0">
                        <span className="font-medium">{p.description}</span>
                        <code className="text-xs text-muted-foreground">{p.code}</code>
                      </span>
                    </label>
                    {p.supportsScope ? (
                      <select
                        name={`scope:${p.code}`}
                        defaultValue={scope ?? "all"}
                        disabled={readOnly}
                        aria-label={`Data scope for ${p.description}`}
                        className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm disabled:opacity-60"
                      >
                        {SCOPE_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-xs text-muted-foreground">All data</span>
                    )}
                  </li>
                );
              })}
          </ul>
        </fieldset>
      ))}
    </div>
  );
}
