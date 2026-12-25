import type { MailMessage } from "../auth/mailer";

type Body = Omit<MailMessage, "to">;

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/** Invitation mail. Names are user-controlled: HTML-escaped in `html`, single-lined for the subject. */
export function invitationEmail(
  businessName: string,
  inviterName: string | null,
  url: string,
): Body {
  const biz = oneLine(businessName);
  const who = inviterName ? `${oneLine(inviterName)} has invited you` : "You have been invited";
  const line = `${who} to join ${biz} on BizOS (link valid for 7 days and usable once).`;
  return {
    subject: `You have been invited to ${biz} on BizOS`,
    text: ["Hello,", "", line, "", url, "", "If you were not expecting this, you can ignore this email.", "", "BizOS"].join("\n"),
    html:
      `<p>Hello,</p><p>${esc(line)}</p>` +
      `<p><a href="${esc(url)}">Accept invitation</a></p>` +
      "<p>If you were not expecting this, you can ignore this email.</p><p>BizOS</p>",
  };
}
