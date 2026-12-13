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

test("Statements test uses only its password accounts without Telegram or finance access", async () => {
  const host = "test.thatcanadian.dev";
  const isolated = {
    ...env, TELEGRAM_BOT_TOKEN: undefined, TELEGRAM_AUTH_USERS_JSON: undefined,
    STATEMENT_PASSWORD_USERS_JSON: JSON.stringify({ ali: password, "ali m": password }),
  } as unknown as WorkerEnv;
  for (const name of ["ali", "ali m"]) {
    const response = await routeStatementSurface(await request(host, "/", name), isolated);
    assert.equal(await response?.text(), "/statements");
    assert.equal((await routeStatementSurface(await request(host, "/api/snapshot", name), isolated))?.status, 404);
  }
  const foreign = await request("statements.thatcanadian.dev", "/", "ali m");
  assert.equal((await routeStatementSurface(new Request(`https://${host}/`, { headers: foreign.headers }), isolated))?.status, 303);
  assert.equal((await routeStatementSurface(await request(host, "/", "alaa"), isolated))?.status, 303);
  assert.equal((await routeStatementSurface(new Request(`https://${host}/api/statements/bootstrap`), isolated))?.status, 401);
  assert.equal((await routeStatementSurface(new Request(`https://${host}/`), env))?.status, 503);
});
