import { statementPartnerPath } from "../shared/statementPartnerReview";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./styles.css";

const Workspace = import.meta.env.MODE === "statements-test" ? null : lazy(() => import("./App"));
const StatementWorkspace = lazy(() => import("./features/statements/StatementApp"));
const isStatementWorkspace = import.meta.env.MODE === "statements-test" || window.location.hostname === "statements.thatcanadian.dev" || /^\/statements(?:\/|$)/.test(window.location.pathname);
const PartnerReview = lazy(() => import("./features/statements/StatementPartnerReview"));
const isPartnerReview = window.location.pathname.replace(/\/$/, "") === statementPartnerPath;
const CurrentWorkspace = isPartnerReview ? PartnerReview : isStatementWorkspace ? StatementWorkspace : Workspace!;
if (isStatementWorkspace) document.title = isPartnerReview ? "Partner Review · Statements" : "Statements Dashboard";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <Suspense fallback={<main className="loading-screen" role="status">Loading workspace…</main>}>
        <CurrentWorkspace />
      </Suspense>
    </TooltipProvider>
  </StrictMode>
);
