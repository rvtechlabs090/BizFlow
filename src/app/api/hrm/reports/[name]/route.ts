import { loadApiContext } from "../../_lib/apiContext";
import { respondWithReport } from "../../_lib/reportResponse";

export const dynamic = "force-dynamic";

/** `GET /api/hrm/reports/<name>[?format=csv&...params]` (see `respondWithReport`). */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  return respondWithReport(() => loadApiContext(req), name, new URL(req.url));
}
