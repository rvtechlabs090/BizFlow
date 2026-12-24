import type { MailMessage } from "./mailer";

type Body = Omit<MailMessage, "to">;

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

function build(subject: string, name: string | null, lines: string[], url?: string, cta?: string): Body {
  const n = name === null ? null : oneLine(name);
  const greet = n === null ? "Hello," : `Hi ${n},`;
  const text = [greet, "", ...lines, ...(url ? ["", url] : []), "", "BizOS"].join("\n");
  const html =
    `<p>${n === null ? "Hello," : `Hi ${esc(n)},`}</p>` +
    lines.map((l) => `<p>${esc(l)}</p>`).join("") +
    (url ? `<p><a href="${esc(url)}">${esc(cta ?? url)}</a></p>` : "") +
    "<p>BizOS</p>";
  return { subject, text, html };
}

/** Generic greeting: the recipient may not be the person who typed the name at registration. */
export function verificationEmail(_name: string, url: string): Body {
  return build(
    "Verify your BizOS email address",
    null,
    ["Welcome to BizOS. Confirm your email address to finish setting up your account (link valid for 24 hours):"],
    url,
    "Verify email",
  );
}

export function existingAccountEmail(name: string, url: string): Body {
  return build(
    "You already have a BizOS account",
    name,
    [
      "Someone tried to register with this email address, but you already have a BizOS account.",
      "You can sign in, or reset your password if you have forgotten it. If this was not you, you can ignore this email.",
    ],
    url,
    "Sign in",
  );
}

export function passwordResetEmail(name: string, url: string): Body {
  return build(
    "Reset your BizOS password",
    name,
    [
      "We received a request to reset your password (link valid for 1 hour and usable once).",
      "If you did not request this, you can ignore this email.",
    ],
    url,
    "Reset password",
  );
}

export function passwordChangedEmail(name: string): Body {
  return build("Your BizOS password was changed", name, [
    "Your password was just changed and you were signed out of all devices.",
    "If this was not you, reset your password immediately.",
  ]);
}
