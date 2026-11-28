import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@repo/shared";
import { cookies } from "next/headers";

const COOKIE_NAME = "superadmin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

// The cookie must prove knowledge of the superadmin credentials; a bare flag ("1") could be
// set by anyone. Changing SUPERADMIN_PASSWORD signs every session out.
// ponytail: static token, no per-session expiry/revocation; add a signed timestamp if needed.
function sessionToken(): string {
  return createHmac("sha256", env.SUPERADMIN_PASSWORD)
    .update(`superadmin-session:${env.SUPERADMIN_EMAIL.trim().toLowerCase()}`)
    .digest("hex");
}

export async function getSuperadminSession(): Promise<boolean> {
  const store = await cookies();
  const value = Buffer.from(store.get(COOKIE_NAME)?.value ?? "");
  const expected = Buffer.from(sessionToken());
  return value.length === expected.length && timingSafeEqual(value, expected);
}

export async function setSuperadminSession() {
  const store = await cookies();
  store.set(COOKIE_NAME, sessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSuperadminSession() {
  const store = await cookies();
  store.set(COOKIE_NAME, "", { path: "/", expires: new Date(0) });
}

export async function getSuperadminCookieHeader(): Promise<Record<string, string>> {
  const store = await cookies();
  const value = store.get(COOKIE_NAME)?.value;
  if (!value) return {};
  return { Cookie: `${COOKIE_NAME}=${value}` };
}

export async function getServerAuthCookieHeader(): Promise<Record<string, string>> {
  const store = await cookies();
  const header = store.toString();
  if (!header) return {};
  return { Cookie: header };
}
