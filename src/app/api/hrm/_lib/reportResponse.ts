import { ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getAppDb, type Db, type RequestContext } from "@/modules/core";
import { friendlyMessage } from "../../../_lib/errorMessages";
import { getReport, isReportName, toCsv } from "@/modules/hrm";

const BASE = { "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } as const;
const json = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...BASE, "Content-Type": "application/json" } });

/**
 * Report download. No session -> 401; unknown report, missing permission, out-of-scope or hidden
 * report -> 404; bad parameters -> 400 with field messages. The CSV filename is static
 * (`<name>-<YYYYMMDD>.csv`): nothing the caller sends reaches a response header.
 */
export async function respondWithReport(
  loadCtx: () => Promise<RequestContext>,
  name: string,
  url: URL,
  db: Db = getAppDb(),
  opts: { maxRows?: number } = {},
): Promise<Response> {
  let ctx: RequestContext;
  try {
    ctx = await loadCtx();
  } catch (err) {
    if (err instanceof UnauthenticatedError) return json(401, { error: "Unauthenticated" });
    if (err instanceof ForbiddenError) return json(403, { error: "Forbidden" });
    logger.error("report request context failed", { error: err instanceof Error ? err.message : "unknown" });
    return json(500, { error: "Server error" });
  }
  if (!isReportName(name)) return json(404, { error: "Not found" });
  const format = url.searchParams.get("format");
  if (format !== null && format !== "csv" && format !== "json") return json(400, { error: "Invalid format" });
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (k !== "format" && !(k in query)) query[k] = v;
  try {
    const report = await getReport(ctx, name, query, db, opts);
    if (format !== "csv") return json(200, report);
    // Never export a silently cut file and never add a marker row: refuse instead.
    if (report.truncated) return json(400, { error: "Report too large", code: "REPORT_TOO_LARGE", message: friendlyMessage("REPORT_TOO_LARGE") });
    const stamp = report.generatedOn.replaceAll("-", "");
    return new Response(toCsv(report.rows, report.columns), {
      status: 200,
      headers: {
        ...BASE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}-${stamp}.csv"`,
        "X-Report-Truncated": String(report.truncated),
      },
    });
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ForbiddenError) return json(404, { error: "Not found" });
    if (err instanceof ValidationError) return json(400, { error: "Invalid parameters", fieldErrors: err.fieldErrors });
    logger.error("report failed", { error: err instanceof Error ? err.message : "unknown" });
    return json(500, { error: "Server error" });
  }
}
