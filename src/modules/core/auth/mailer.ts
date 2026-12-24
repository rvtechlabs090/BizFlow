import nodemailer from "nodemailer";
import { getEnv } from "@/lib/env";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

/** Header-injection guard: header-bound fields must be single-line. */
function assertSingleLine(field: string, value: string): void {
  if (/[\r\n]/.test(value)) throw new Error(`Invalid ${field}: line breaks are not allowed`);
}

function validate(msg: MailMessage): void {
  assertSingleLine("recipient", msg.to);
  if (/[,;]/.test(msg.to)) throw new Error("Invalid recipient: exactly one address is allowed");
  assertSingleLine("subject", msg.subject);
}

export function createSmtpMailer(url: string, from: string): Mailer {
  assertSingleLine("from address", from);
  const transport = nodemailer.createTransport(url);
  return {
    async send(msg) {
      validate(msg);
      await transport.sendMail({
        from,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        ...(msg.html !== undefined ? { html: msg.html } : {}),
      });
    },
  };
}

export function createMemoryMailer(): Mailer & { outbox: MailMessage[] } {
  const outbox: MailMessage[] = [];
  return {
    outbox,
    async send(msg) {
      validate(msg);
      outbox.push({ ...msg });
    },
  };
}

let singleton: Mailer | undefined;

/** Memory mailer under NODE_ENV=test, SMTP (Mailpit in dev) otherwise. */
export function getMailer(): Mailer {
  if (!singleton) {
    if (process.env.NODE_ENV === "test") {
      singleton = createMemoryMailer();
    } else {
      const e = getEnv();
      singleton = createSmtpMailer(e.SMTP_URL, e.MAIL_FROM);
    }
  }
  return singleton;
}
