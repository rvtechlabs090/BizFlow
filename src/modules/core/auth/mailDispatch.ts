import { logger } from "@/lib/logger";
import type { Mailer, MailMessage } from "./mailer";

const pending = new Set<Promise<void>>();

/**
 * Sends mail without making the caller wait on SMTP, so response time does not reveal whether a
 * mail was sent. Failures are logged without recipient or content. The mailer's `send` is invoked
 * synchronously (the memory mailer records immediately).
 */
export function sendDetached(mailer: Mailer, msg: MailMessage, label: string): void {
  let p: Promise<void>;
  try {
    p = Promise.resolve(mailer.send(msg));
  } catch (err) {
    p = Promise.reject(err);
  }
  const tracked: Promise<void> = p.catch((err) => {
    logger.error("mail send failed", { label, err });
  });
  pending.add(tracked);
  void tracked.finally(() => pending.delete(tracked));
}

/** Test helper: resolves once all detached sends have settled. Never changes public results. */
export async function flushPendingMail(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
