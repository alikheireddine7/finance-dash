import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { testDatabase, testHostname } from "../shared/statementsTest";

const config = "wrangler.test.jsonc";
const worker = JSON.parse(readFileSync(config, "utf8"));
if (worker.name !== "statements-test-ali" || worker.main !== "worker/statementsTest.ts"
  || worker.routes.length !== 1 || worker.routes[0].pattern !== testHostname || worker.routes[0].custom_domain !== true
  || worker.vars.CONVEX_URL !== testDatabase || worker.vars.PUBLIC_APP_URL !== `https://${testHostname}`
  || worker.workers_dev !== false || worker.preview_urls !== false || worker.triggers || worker.env) {
  throw new Error("Invalid Statements test target");
}
const keyFile = join(homedir(), ".config", "finance-dash-statements-test", "convex.env");
const key = process.env.CONVEX_DEPLOY_KEY ?? parseEnv(readFileSync(keyFile, "utf8")).CONVEX_DEPLOY_KEY;
if (!key?.startsWith("prod:proper-lemur-274|")) throw new Error("Expected the isolated Statements test deploy key");
const env: NodeJS.ProcessEnv = { ...process.env, CONVEX_DEPLOY_KEY: key };
delete env.CONVEX_DEPLOYMENT;
delete env.CONVEX_SELF_HOSTED_URL;
delete env.CONVEX_SELF_HOSTED_ADMIN_KEY;
if (execFileSync("convex", ["env", "get", "STATEMENT_ISOLATED"], { env, encoding: "utf8" }).trim() !== "1") {
  throw new Error("Statements test isolation flag is missing");
}
// The root tsconfig covers Convex and the application together.
execFileSync("npm", ["run", "lint"], { stdio: "inherit" });
execFileSync("npm", ["run", "build:statements-test"], { stdio: "inherit" });
execFileSync("wrangler", ["deploy", "--config", config, "--dry-run"], { stdio: "inherit" });
execFileSync("convex", ["deploy", "--codegen", "disable", "--typecheck", "disable"], { env, stdio: "inherit" });
const secrets = process.env.STATEMENTS_TEST_SECRETS_FILE;
execFileSync("wrangler", ["deploy", "--config", config, ...(secrets ? ["--secrets-file", secrets] : [])], { stdio: "inherit" });
