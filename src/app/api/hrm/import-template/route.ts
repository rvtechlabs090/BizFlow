import { ForbiddenError } from "@/lib/errors";
import { getEmployeeImportTemplate } from "@/modules/hrm";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

export const dynamic = "force-dynamic";

/** Permission-checked CSV template (header + one example row). */
export async function GET(): Promise<Response> {
  const ctx = await getCtxOrRedirect();
  try {
    const body = getEmployeeImportTemplate(ctx);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="employee-import-template.csv"',
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response("Forbidden", { status: 403, headers: { "Cache-Control": "private, no-store" } });
    throw err;
  }
}
