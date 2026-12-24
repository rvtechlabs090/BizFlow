import "server-only";
import { cookies } from "next/headers";
import { sessionCookieOptions } from "@/modules/core";

/** Session cookie value of the current request, if any. */
export async function getSessionToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(sessionCookieOptions("tenant").name)?.value;
}

/** Sets the session cookie with the core-defined attributes (HttpOnly, SameSite=Lax, Secure in production). */
export async function setSessionCookie(token: string): Promise<void> {
  const { name, ...opts } = sessionCookieOptions("tenant");
  const store = await cookies();
  store.set(name, token, opts);
}

export async function clearSessionCookie(): Promise<void> {
  const { name, ...opts } = sessionCookieOptions("tenant");
  const store = await cookies();
  store.set(name, "", { ...opts, maxAge: 0 });
}
