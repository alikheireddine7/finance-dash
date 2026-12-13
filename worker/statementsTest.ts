import { testDatabase, testHostname } from "../shared/statementsTest";
import { routeStatementSurface } from "./statementRouting";
export { TelegramOtpState } from "./telegramOtpState";

export default {
  async fetch(request: Request, env: WorkerEnv) {
    const url = new URL(request.url);
    if (url.hostname !== testHostname || env.CONVEX_URL !== testDatabase) {
      return new Response("Incorrect test binding", { status: 503 });
    }
    if (url.pathname.startsWith("/api/internal/")) return new Response(null, { status: 404 });
    const response = await routeStatementSurface(request, env);
    if (!response) return new Response(null, { status: 404 });
    const result = new Response(response.body, response);
    result.headers.set("X-Robots-Tag", "noindex, nofollow");
    return result;
  },
};
