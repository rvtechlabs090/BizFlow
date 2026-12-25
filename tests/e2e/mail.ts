import { expect } from "@playwright/test";
import { MAILPIT_API } from "./env";

interface MailpitSummary {
  ID: string;
  Subject: string;
}

async function searchTo(to: string): Promise<MailpitSummary[]> {
  const res = await fetch(`${MAILPIT_API}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  return ((await res.json()) as { messages: MailpitSummary[] }).messages;
}

/** Throws a clear error when Mailpit (SMTP 1025 / API 8025) is not running. */
export async function assertMailpitReachable(): Promise<void> {
  try {
    const res = await fetch(`${MAILPIT_API}/api/v1/info`);
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw new Error(`Mailpit is not reachable at ${MAILPIT_API} (start it with npm run db:up): ${String(err)}`);
  }
}

export async function clearMailFor(to: string): Promise<void> {
  await fetch(`${MAILPIT_API}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`, { method: "DELETE" });
}

/** Polls until a mail to `to` whose body links to `pathPart` arrives; returns that link. */
export async function waitForLink(to: string, pathPart: string): Promise<string> {
  let link = "";
  await expect
    .poll(
      async () => {
        for (const m of await searchTo(to)) {
          const res = await fetch(`${MAILPIT_API}/api/v1/message/${m.ID}`);
          const text = ((await res.json()) as { Text?: string }).Text ?? "";
          const found = text.match(/https?:\/\/[^\s<>"]+/g)?.find((u) => u.includes(pathPart));
          if (found) {
            link = found;
            return true;
          }
        }
        return false;
      },
      { message: `mail to ${to} with a ${pathPart} link`, timeout: 30_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  return link;
}
