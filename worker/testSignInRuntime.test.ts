import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

test("Statements test exchanges the Finance code in the Cloudflare runtime and refuses redirects", async () => {
  const config = JSON.parse(readFileSync("wrangler.test.jsonc", "utf8"));
  const bundle = await build({
    entryPoints: [config.main], bundle: true, format: "esm", platform: "browser",
    external: ["node:*", "cloudflare:*"], write: false
  });
  const requests: string[] = [];
  const runtime = new Miniflare({
    telemetry: { enabled: false }, workers: [{
      config: {
        name: "test-sign-in", type: "worker",
        compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
        manifest: { mainModule: "worker.mjs", modules: { "worker.mjs": { type: "esm", contents: bundle.outputFiles[0].text } } },
        exports: config.exports,
        env: {
          AUTH_SESSION_SECRET: { type: "text", value: "isolated-session-test-only" },
          CONVEX_URL: { type: "text", value: config.vars.CONVEX_URL }
        }
      },
      // Exercise workerd's actual fetch implementation. Stub only the external service.
      dev: { outboundService: { type: "fetcher", handler: async (request: Pick<Request, "url" | "method" | "headers" | "text">) => {
        requests.push(request.url);
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("Cookie"), null);
        const form = new URLSearchParams(await request.text());
        assert.match(form.get("verifier")!, /^[\w-]{43}$/);
        if (form.get("code") === "b".repeat(64)) return Response.redirect("https://example.org/", 307);
        return Response.json({ username: "Ali M" });
      } } }
    }]
  });
  const site = config.vars.PUBLIC_APP_URL;
  const exchange = async (code: string) => {
    const start = await runtime.dispatchFetch(site + "/auth/finance/start?returnTo=%2F%3Fcompany%3Dartec", { redirect: "manual" });
    assert.equal(start.status, 303);
    return runtime.dispatchFetch(site + "/auth/finance", {
      method: "POST", redirect: "manual", body: "code=" + code,
      headers: {
        Cookie: start.headers.get("Set-Cookie")!.split(";")[0],
        Origin: "https://finance.thatcanadian.dev", "Content-Type": "application/x-www-form-urlencoded"
      }
    });
  };
  try {
    const result = await exchange("a".repeat(64));
    assert.equal(result.status, 303);
    assert.equal(result.headers.get("Location"), "/?company=artec");
    const session = await runtime.dispatchFetch(site + "/api/session", {
      headers: { Cookie: result.headers.get("Set-Cookie")!.split(";")[0] }
    });
    assert.deepEqual(await session.json(), { username: "Ali M", role: "administrator" });
    const refused = await exchange("b".repeat(64));
    assert.equal(refused.status, 400);
    assert.doesNotMatch(refused.headers.get("Set-Cookie") ?? "", /__Host-finance_session=/);
    assert.deepEqual(requests, Array(2).fill("https://finance.thatcanadian.dev/auth/statements-test/redeem"));
  } finally { await runtime.dispose(); }
});
