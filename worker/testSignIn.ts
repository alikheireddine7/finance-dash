import { Buffer } from "node:buffer";
import { testUsers } from "../shared/statementsTest";
import { boundedBytes } from "./documentIntake";

const finance = "https://finance.thatcanadian.dev";
export const testStart = "/auth/finance/start";
export const testCallback = "/auth/finance";
export const verifierCookie = "__Host-statements_test_login";

export async function startFinanceLogin(returnTo: string) {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const url = new URL("/auth/statements-test", finance);
  url.searchParams.set("challenge", Buffer.from(digest).toString("base64url"));
  // The private verifier and original test URL stay on this host.
  const path = encodeURIComponent(returnTo);
  const cookie = `${verifierCookie}=${verifier}.${path.length <= 3000 ? path : "%2F"}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600`;
  return { location: url.href, cookie };
}

export async function finishFinanceLogin(request: Request, pending: string | null, exchange: typeof fetch = fetch) {
  if (request.method !== "POST" || request.headers.get("Origin") !== finance ||
      request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded" ||
      !pending || !/^[\w-]{43}\./.test(pending)) return null;

  try {
    const verifier = pending.slice(0, 43);
    const returnTo = decodeURIComponent(pending.slice(44));
    const form = new URLSearchParams(new TextDecoder().decode(await boundedBytes(request.body, 512)));
    const code = form.get("code");
    if (!code || !/^[a-f0-9]{64}$/.test(code)) return null;
    // Workers requires manual redirects. Reject every redirect before it can forward the code.
    const response = await exchange(finance + "/auth/statements-test/redeem", {
      method: "POST", redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ verifier, code }).toString(),
    });
    if (response.status !== 200) return null;
    const result = await response.json() as { username?: unknown };
    const username = testUsers.find(name => name === result.username);
    return username ? { username, returnTo } : null;
  } catch { return null; }
}
