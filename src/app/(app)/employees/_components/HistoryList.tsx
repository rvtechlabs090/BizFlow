import type { HistoryEntry } from "@/modules/hrm";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatIsoDate, humanize } from "./helpers";

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "None";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const label = o.name ?? o.title ?? o.label ?? o.employmentType ?? o.status;
    if (typeof label === "string") return label;
    return Object.values(o)
      .filter((x) => typeof x === "string" || typeof x === "number")
      .join(", ") || "None";
  }
  return "None";
}

/** Employment history, newest first. Values come from the service as plain JSON. */
export function HistoryList({ entries }: { entries: HistoryEntry[] }) {
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">No history recorded yet.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border">
      <Table>
        <caption className="sr-only">Employment history</caption>
        <TableHeader>
          <TableRow>
            <TableHead>Effective</TableHead>
            <TableHead>Change</TableHead>
            <TableHead>From</TableHead>
            <TableHead>To</TableHead>
            <TableHead>Note</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((h) => (
            <TableRow key={h.id}>
              <TableCell>{formatIsoDate(h.effectiveOn)}</TableCell>
              <TableCell>{humanize(h.changeType)}</TableCell>
              <TableCell>{show(h.from)}</TableCell>
              <TableCell>{show(h.to)}</TableCell>
              <TableCell>{h.note ?? ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
