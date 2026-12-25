import type { HistoryEntry } from "@/modules/hrm";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeHistoryValue, formatIsoDate, humanize } from "./helpers";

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
              <TableCell>{describeHistoryValue(h.from)}</TableCell>
              <TableCell>{describeHistoryValue(h.to)}</TableCell>
              <TableCell>{h.note ?? ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
