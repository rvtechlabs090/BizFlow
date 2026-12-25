import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { listModules } from "@/modules/core";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { ModuleToggle } from "./ModuleToggle";

export const metadata: Metadata = { title: "Modules" };

export default async function ModulesPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    const modules = await listModules(ctx);
    return (
      <section className="grid gap-4" aria-labelledby="modules-heading">
        <div>
          <h2 id="modules-heading" className="text-lg font-medium">
            Modules
          </h2>
          <p className="text-sm text-muted-foreground">Turn product areas on or off. Available modules depend on your plan.</p>
        </div>
        {modules.length === 0 ? (
          <EmptyState title="No modules available" />
        ) : (
          <ul className="divide-y rounded-xl border">
            {modules.map((m) => (
              <li key={m.code} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="grid gap-0.5">
                  <span className="flex items-center gap-2 font-medium">
                    {m.name}
                    <Badge variant={m.enabled ? "default" : "outline"}>{m.enabled ? "On" : "Off"}</Badge>
                  </span>
                  {m.dependsOn.length > 0 && (
                    <span className="text-xs text-muted-foreground">Requires {m.dependsOn.join(", ")}</span>
                  )}
                </div>
                {m.code === "core" ? (
                  <span className="text-xs text-muted-foreground">Always on</span>
                ) : (
                  <ModuleToggle
                    code={m.code}
                    name={m.name}
                    enabled={m.enabled}
                    disabledReason={m.enabled ? undefined : m.canEnable ? undefined : (m.reason ?? "Cannot be enabled")}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  });
}
