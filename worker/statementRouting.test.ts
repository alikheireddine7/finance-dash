import assert from "node:assert/strict";
import test from "node:test";
import { createAuthSessionToken } from "./auth";
import { isStatementSurface, routeStatementSurface } from "./statementRouting";
import { createStatementPassword, passwordAccountForLogin } from "./statementPassword";

const secret = "statement-routing-test-secret-with-enough-entropy";
const password = await createStatementPassword("routing-test-only-password");
const env = {
  STATEMENT_PASSWORD_USERS_JSON: JSON.stringify({ "ali m": password, alaa: password }),
  AUTH_SESSION_SECRET: secret, TELEGRAM_BOT_TOKEN: "test-bot", TELEGRAM_AUTH_USERS_JSON: JSON.stringify({ Ali: "1", "Ali M": "2", Alaa: "3", Amin: "4" }),
  TELEGRAM_PASSWORDLESS_USERS_JSON: "[]", TELEGRAM_OTP_STATE: { getByName: () => ({}) }, ASSETS: { fetch: async (request: Request) => new Response(new URL(request.url).pathname) }
} as unknown as WorkerEnv;
async function request(hostname: string, path: string, username: string) {
  const subject = passwordAccountForLogin(hostname, username) ? `statement-password:${username}:${password.salt}` : username;
  return new Request(`https://${hostname}${path}`, { headers: { Cookie: `__Host-finance_session=${await createAuthSessionToken(secret, hostname, subject)}` } });
}
test("statements host cannot route into finance or public financial hooks", async () => {
  for (const path of ["/api/snapshot", "/api/telegram/webhook", "/api/internal/documents/archive-invoices"]) {
    assert.equal((await routeStatementSurface(await request("statements.thatcanadian.dev", path, "ali"), env))?.status, 404);
  }
  assert.equal(await routeStatementSurface(await request("finance.thatcanadian.dev", "/api/snapshot", "ali"), env), null);
  assert.equal(isStatementSurface(new URL("https://finance.thatcanadian.dev/statements-elsewhere")), false);
});
test("only the three named existing users can open statements", async () => {
  for (const username of ["ali", "ali m", "alaa"]) {
    const response = await routeStatementSurface(await request("statements.thatcanadian.dev", "/", username), env);
    assert.equal(response?.status, 200);
  }
  assert.equal((await routeStatementSurface(await request("statements.thatcanadian.dev", "/", "amin"), env))?.status, 403);
  assert.equal((await routeStatementSurface(new Request("https://statements.thatcanadian.dev/"), env))?.status, 303);
});
test("sessions are host bound and static OCR assets carry no private access", async () => {
  const token = await createAuthSessionToken(secret, "finance.thatcanadian.dev", "ali");
  assert.equal((await routeStatementSurface(new Request("https://statements.thatcanadian.dev/", { headers: { Cookie: `__Host-finance_session=${token}` } }), env))?.status, 303);
  const asset = await routeStatementSurface(new Request("https://finance.thatcanadian.dev/statement-ocr-assets/pdf.min.mjs"), env);
  assert.equal(asset?.status, 200); assert.equal(asset?.headers.get("Access-Control-Allow-Origin"), "*");
});

test("only the partner review shell and static bundles open publicly on the statements host", async () => {
  const host = "https://statements.thatcanadian.dev";
  const publicPage = await routeStatementSurface(new Request(`${host}/statements/partner`), env);
  assert.equal(publicPage?.status, 200);
  assert.equal(await publicPage?.text(), "/statements");
  assert.equal(publicPage?.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(publicPage?.headers.get("Cache-Control"), "no-store");
  assert.equal((await routeStatementSurface(new Request(`${host}/assets/StatementPartnerReview-abCde12_.js`), env))?.status, 200);
  assert.equal((await routeStatementSurface(new Request(`${host}/statements/partner-settings`), env))?.status, 303);
  assert.equal((await routeStatementSurface(new Request(`${host}/api/statements/partner`), env))?.status, 401);
  const privateApi = await routeStatementSurface(new Request(`${host}/api/statements/bootstrap`, { headers: { Authorization: `Bearer ${"a".repeat(64)}` } }), env);
  assert.equal(privateApi?.status, 401);
});

test("Statements test delegates to Finance and never accepts the former password flow", async () => {
  const host = "test.thatcanadian.dev";
  const route = (path: string, init?: RequestInit) => routeStatementSurface(new Request(`https://${host}${path}`, init), env);
  const page = await (await route("/login"))!.text();
  assert.match(page, /Continue with Finance/);
  assert.doesNotMatch(page, /name="password"|name="username"/);
  assert.equal((await route("/login", { method: "POST", body: "step=password" }))?.status, 405);
  for (const subject of ["ali", "statement-password:ali m:" + password.salt, "finance-test:Alaa"]) {
    assert.equal((await routeStatementSurface(await request(host, "/", subject), env))?.status, 303);
  }
  assert.equal((await route("/api/statements/bootstrap"))?.status, 401);
  assert.equal((await route("/api/snapshot"))?.status, 404);
  assert.equal((await route("/auth/finance"))?.status, 400);
  assert.equal((await route("/auth/finance/start?returnTo=%2F%2Fexample.org"))?.headers.get("Set-Cookie")?.includes(".%2F;"), true);
});

test("test login exchanges only a browser-bound code and creates an independent session", async t => {
  const testOrigin = "https://test.thatcanadian.dev";
  const finance = "https://finance.thatcanadian.dev";
  const isolated = { AUTH_SESSION_SECRET: secret } as WorkerEnv;
  const route = (path: string, init?: RequestInit) => routeStatementSurface(new Request(testOrigin + path, init), isolated);
  const start = await route("/auth/finance/start?returnTo=" + encodeURIComponent("/?company=artec&view=transactions"));
  const location = new URL(start!.headers.get("Location")!);
  assert.equal(location.origin + location.pathname, finance + "/auth/statements-test");
  assert.deepEqual([...location.searchParams.keys()], ["challenge"]);
  const cookie = start!.headers.get("Set-Cookie")!.split(";")[0];
  const code = "a".repeat(64);
  let user = "Alaa";
  const exchange = t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(input, finance + "/auth/statements-test/redeem");
    assert.equal(init.redirect, "manual");
    assert.equal(new Headers(init.headers).get("Cookie"), null);
    const form = new URLSearchParams(String(init.body));
    assert.equal(form.get("code"), code);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("verifier")!));
    assert.equal(Buffer.from(hash).toString("base64url"), location.searchParams.get("challenge"));
    return Response.json({ username: user });
  });
  const callback = (Origin: string, Cookie: string) => route("/auth/finance", {
    method: "POST", headers: { Origin, Cookie }, body: new URLSearchParams({ code })
  });
  assert.equal((await callback("https://example.org", cookie))?.status, 400);
  assert.equal((await callback(finance, ""))?.status, 400);
  assert.equal(exchange.mock.callCount(), 0);
  assert.equal((await callback(finance, cookie))?.status, 400);
  for (user of ["Ali", "Ali M"]) {
    const result = await callback(finance, cookie);
    assert.equal(result?.status, 303);
    assert.equal(result.headers.get("Location"), "/?company=artec&view=transactions");
    const headers = { Cookie: result.headers.get("Set-Cookie")!.split(";")[0] };
    assert.deepEqual(await (await route("/api/session", { headers }))?.json(), { username: user, role: "administrator" });
    assert.equal((await route("/api/snapshot", { headers }))?.status, 404);
    assert.equal((await routeStatementSurface(new Request("https://statements.thatcanadian.dev/", { headers }), env))?.status, 303);
    assert.match((await route("/logout", { headers }))!.headers.get("Set-Cookie")!, /Max-Age=0/);
  }
});
