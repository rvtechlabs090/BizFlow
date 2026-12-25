import type { Metadata } from "next";
import { DataTable } from "@/components/data-table/DataTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import { listAuditLogs } from "@/modules/core";
import { firstParam } from "../../../_lib/form";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

export const metadata: Metadata = { title: "Audit log" };

const PAGE_SIZE = 25;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `yyyy-mm-dd` in the business time zone (Asia/Colombo, UTC+05:30). `endOfDay` returns the next midnight (exclusive bound). */
function parseDay(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw || !DAY.test(raw)) return undefined;
  const d = new Date(`${raw}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return undefined;
  return endOfDay ? new Date(d.getTime() + 86_400_000) : d;
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtxOrRedirect();
  const sp = await searchParams;
  return orForbidden(async () => {
    const page = Math.max(1, Math.trunc(Number(firstParam(sp.page))) || 1);
    const action = (firstParam(sp.action) ?? "").slice(0, 100);
    const fromRaw = firstParam(sp.from);
    const toRaw = firstParam(sp.to);
    const { rows, total } = await listAuditLogs(ctx, {
      page,
      pageSize: PAGE_SIZE,
      action: action || undefined,
      from: parseDay(fromRaw, false),
      to: parseDay(toRaw, true),
    });
    return (
      <section className="grid gap-4" aria-labelledby="audit-heading">
        <div>
          <h2 id="audit-heading" className="text-lg font-medium">
            Audit log
          </h2>
          <p className="text-sm text-muted-foreground">A read-only record of changes in your business. Sensitive values are redacted.</p>
        </div>
        <form method="get" role="search" aria-label="Filter audit log" className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="audit-action">Action</Label>
            <Input id="audit-action" name="action" defaultValue={action} placeholder="e.g. member" maxLength={100} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="audit-from">From</Label>
            <Input id="audit-from" name="from" type="date" defaultValue={fromRaw && DAY.test(fromRaw) ? fromRaw : ""} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="audit-to">To</Label>
            <Input id="audit-to" name="to" type="date" defaultValue={toRaw && DAY.test(toRaw) ? toRaw : ""} />
          </div>
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>
        <DataTable
          caption="Audit log entries"
          searchable={false}
          columns={[
            { key: "at", header: "When" },
            { key: "actor", header: "Who" },
            { key: "action", header: "Action" },
            { key: "entity", header: "Entity" },
            { key: "details", header: "Details" },
          ]}
          rows={rows.map((r) => ({
            id: r.id,
            cells: {
              at: <span className="whitespace-nowrap">{formatDateTime(r.at)}</span>,
              actor: r.actorName ?? "System",
              action: <code className="text-xs">{r.action}</code>,
              entity: (
                <span className="text-xs">
                  {r.entityType}
                  {r.entityId ? <span className="block break-all text-muted-foreground">{r.entityId}</span> : null}
                </span>
              ),
              details:
                r.before || r.after ? (
                  <details className="max-w-md text-xs">
                    <summary className="cursor-pointer text-primary">View changes</summary>
                    {r.before && (
                      <p className="mt-1 break-all">
                        <span className="font-medium">Before:</span> <code>{r.before}</code>
                      </p>
                    )}
                    {r.after && (
                      <p className="mt-1 break-all">
                        <span className="font-medium">After:</span> <code>{r.after}</code>
                      </p>
                    )}
                  </details>
                ) : (
                  <span className="text-muted-foreground">None</span>
                ),
            },
          }))}
          total={total}
          page={page}
          pageSize={PAGE_SIZE}
          emptyTitle="No audit entries"
          emptyDescription="Nothing matches these filters."
        />
      </section>
    );
  });
}
