import { openEmployeePhoto } from "@/modules/hrm";
import { loadApiContext } from "../../../_lib/apiContext";
import { respondWithFile } from "../../../_lib/fileResponse";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return respondWithFile(() => loadApiContext(req), (ctx) => openEmployeePhoto(ctx, id), "inline");
}
