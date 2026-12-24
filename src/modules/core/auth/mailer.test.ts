import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn().mockResolvedValue({});
vi.mock("nodemailer", () => ({
  default: { createTransport: vi.fn(() => ({ sendMail })) },
}));

import nodemailer from "nodemailer";
import { createMemoryMailer, createSmtpMailer, getMailer } from "./mailer";

describe("memory mailer", () => {
  it("records messages", async () => {
    const m = createMemoryMailer();
    await m.send({ to: "a@x.com", subject: "Hi", text: "body" });
    expect(m.outbox).toEqual([{ to: "a@x.com", subject: "Hi", text: "body" }]);
  });

  it("rejects CR/LF in to and subject", async () => {
    const m = createMemoryMailer();
    await expect(m.send({ to: "a@x.com\r\nBcc: e@evil.com", subject: "s", text: "t" })).rejects.toThrow();
    await expect(m.send({ to: "a@x.com", subject: "s\nBcc: e@evil.com", text: "t" })).rejects.toThrow();
    expect(m.outbox).toHaveLength(0);
  });
});

describe("recipient", () => {
  it("allows a single address only", async () => {
    const m = createMemoryMailer();
    await expect(m.send({ to: "a@x.com, b@x.com", subject: "s", text: "t" })).rejects.toThrow();
    await expect(m.send({ to: "a@x.com;b@x.com", subject: "s", text: "t" })).rejects.toThrow();
  });
});

describe("smtp mailer", () => {
  beforeEach(() => sendMail.mockClear());

  it("maps the message onto the transport", async () => {
    const m = createSmtpMailer("smtp://localhost:1025", "BizOS <no-reply@bizos.local>");
    expect(nodemailer.createTransport).toHaveBeenCalledWith("smtp://localhost:1025");
    await m.send({ to: "a@x.com", subject: "Hi", text: "body", html: "<p>body</p>" });
    expect(sendMail).toHaveBeenCalledWith({
      from: "BizOS <no-reply@bizos.local>",
      to: "a@x.com",
      subject: "Hi",
      text: "body",
      html: "<p>body</p>",
    });
  });

  it("rejects header injection before touching the transport", async () => {
    const m = createSmtpMailer("smtp://localhost:1025", "BizOS <no-reply@bizos.local>");
    await expect(m.send({ to: "a@x.com\r\nBcc: e@evil.com", subject: "s", text: "t" })).rejects.toThrow();
    await expect(m.send({ to: "a@x.com", subject: "s\r\nX: y", text: "t" })).rejects.toThrow();
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe("getMailer", () => {
  it("returns a memory mailer singleton under NODE_ENV=test", () => {
    const a = getMailer();
    expect(getMailer()).toBe(a);
    expect("outbox" in a).toBe(true);
  });
});
