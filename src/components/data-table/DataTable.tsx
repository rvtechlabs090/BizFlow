"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type DataTableColumn = { key: string; header: ReactNode; className?: string };
/** Cells are pre-rendered nodes so a server page can build rows without sending functions to the client. */
export type DataTableRow = { id: string; cells: Record<string, ReactNode> };

export type DataTableProps = {
  columns: DataTableColumn[];
  rows: DataTableRow[];
  /** Total number of matching rows on the server (not just this page). */
  total: number;
  /** 1-based current page and page size, as parsed by the server page from the URL. */
  page: number;
  pageSize: number;
  /** Current search text (from the URL). Omit `searchable` to hide the box. */
  query?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Force the skeleton (e.g. while a client-side fetch runs). Navigation also shows it automatically. */
  loading?: boolean;
  caption: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  /** Keep `emptyAction` visible when a search term yields no rows (e.g. a Clear-filters link). */
  keepEmptyActionOnSearch?: boolean;
  /** URL parameter names; defaults `page` and `q`. */
  pageParam?: string;
  queryParam?: string;
};

/**
 * Generic table with server-side pagination and search. State lives in the URL
 * (`?page=2&q=text`): controls navigate with the router, so the server page re-runs and fetches the
 * next slice. Shows a skeleton while navigating and an EmptyState when nothing matches.
 */
export function DataTable({
  columns,
  rows,
  total,
  page,
  pageSize,
  query = "",
  searchable = true,
  searchPlaceholder = "Search...",
  loading = false,
  caption,
  emptyTitle = "Nothing here yet",
  emptyDescription,
  emptyAction,
  keepEmptyActionOnSearch = false,
  pageParam = "page",
  queryParam = "q",
}: DataTableProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(query);
  const busy = loading || pending;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  function go(next: { page?: number; q?: string }) {
    const sp = new URLSearchParams(params.toString());
    if (next.q !== undefined) {
      if (next.q) sp.set(queryParam, next.q);
      else sp.delete(queryParam);
      sp.delete(pageParam);
    }
    if (next.page !== undefined) {
      if (next.page > 1) sp.set(pageParam, String(next.page));
      else sp.delete(pageParam);
    }
    const qs = sp.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname));
  }

  function onSearch(e: FormEvent) {
    e.preventDefault();
    go({ q: text.trim() });
  }

  return (
    <div className="grid gap-3">
      {searchable && (
        <form role="search" onSubmit={onSearch} className="flex max-w-sm gap-2">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={`Search ${caption}`}
              className="pl-8"
            />
          </div>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
      )}

      {!busy && rows.length === 0 ? (
        <EmptyState
          title={query ? "No results" : emptyTitle}
          description={query ? (keepEmptyActionOnSearch ? "Try a different search term or clear the filters." : "Try a different search term.") : emptyDescription}
          action={query && !keepEmptyActionOnSearch ? undefined : emptyAction}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border" aria-busy={busy}>
          <Table>
            <caption className="sr-only">{caption}</caption>
            <TableHeader>
              <TableRow>
                {columns.map((c) => (
                  <TableHead key={c.key} className={c.className}>
                    {c.header}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {busy
                ? Array.from({ length: Math.min(pageSize, 5) }, (_, i) => (
                    <TableRow key={`s${i}`}>
                      {columns.map((c) => (
                        <TableCell key={c.key}>
                          <Skeleton className="h-4 w-3/4" />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                : rows.map((r) => (
                    <TableRow key={r.id}>
                      {columns.map((c) => (
                        <TableCell key={c.key} className={c.className}>
                          {r.cells[c.key]}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
            </TableBody>
          </Table>
        </div>
      )}

      {total > 0 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
          <p aria-live="polite">
            {from}-{to} of {total}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1 || busy} onClick={() => go({ page: page - 1 })}>
              <ChevronLeftIcon aria-hidden="true" />
              Previous
            </Button>
            <span>
              Page {page} of {pageCount}
            </span>
            <Button variant="outline" size="sm" disabled={page >= pageCount || busy} onClick={() => go({ page: page + 1 })}>
              Next
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
