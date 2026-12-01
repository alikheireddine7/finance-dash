import { statementContext, type StatementTransactionInput } from "../shared/statements";

export const statementDemoAccounts = [
  {
    workspace: "amg-holding", customer: "Cedar Bay Ventures", sale: "Portfolio reporting for November",
    supplier: "Northline Advisory", expense: "Corporate filing review",
    otherSupplier: "Mosaic Meeting Rooms", otherExpense: "Board meeting room rental",
    revenue: "4825.00", charge: "735.60",
  },
  {
    workspace: "artec", customer: "Alder Bridge Systems", sale: "Industrial layout design",
    supplier: "Caliper Workshop", expense: "Prototype calibration service",
    otherSupplier: "Copper Finch Supply", otherExpense: "Fixture and fastener order",
    revenue: "3267.00", charge: "318.45",
  },
  {
    workspace: "inch-engineering", customer: "Juniper Works", sale: "Structural survey milestone",
    supplier: "Ridgeway Instruments", expense: "Laser level rental",
    otherSupplier: "Stonepath Logistics", otherExpense: "Site equipment delivery",
    revenue: "5890.00", charge: "214.50",
  },
  {
    workspace: "digital-nudge", customer: "Orchid Market Studio", sale: "Campaign strategy and reporting",
    supplier: "Skyline Metrics Lab", expense: "Analytics subscription",
    otherSupplier: "Blue Lantern Audio", otherExpense: "Podcast placement",
    revenue: "2460.00", charge: "89.90",
  },
  {
    workspace: "inch-digital", customer: "Kite Harbour Media", sale: "Landing page design milestone",
    supplier: "Cloud Juniper Hosting", expense: "Managed hosting renewal",
    otherSupplier: "Aster Type Foundry", otherExpense: "Web font license",
    revenue: "1875.00", charge: "56.40",
  },
  {
    workspace: "mzs-bouw", customer: "Red Maple Properties", sale: "Renovation progress payment",
    supplier: "Bricklane Timber Supply", expense: "Interior framing materials",
    otherSupplier: "Forgepoint Tool Hire", otherExpense: "Masonry saw rental",
    revenue: "8460.00", charge: "1284.70",
  },
  {
    workspace: "revolut-lmd", customer: "Bramble House Creative", sale: "Production project deposit",
    supplier: "Silverpine Events", expense: "Studio support crew",
    otherSupplier: "Paper Kite Catering", otherExpense: "Production catering",
    revenue: "3920.00", charge: "412.75",
  },
  {
    workspace: "amex-lmd", customer: "Meadowline Exhibits", sale: "Event-cost reimbursement",
    supplier: "Lantern Post Studio", expense: "Video editing services",
    otherSupplier: "Marshlight Transport", otherExpense: "Crew transport",
    revenue: "1250.00", charge: "276.20",
  },
  {
    workspace: "wise-lmd", customer: "Horizon Grove Agency", sale: "International production services",
    supplier: "Seabrook Translation", expense: "Subtitle translation",
    otherSupplier: "Blue Oak Post", otherExpense: "Audio cleanup session",
    revenue: "2190.00", charge: "164.30",
  },
] as const;

type DemoAccount = typeof statementDemoAccounts[number];
const demoCards: Partial<Record<DemoAccount["workspace"], string>> = { "amg-holding": "5196", artec: "4440", "inch-engineering": "6805" };

export function statementDemoRows(demo: DemoAccount): StatementTransactionInput[] {
  const context = statementContext(demo.workspace);
  const entries = [
    { date: "2026-11-28", description: demo.sale, counterparty: demo.customer, amount: demo.revenue, direction: "in" },
    { date: "2026-11-27", description: demo.expense, counterparty: demo.supplier, amount: demo.charge, direction: "out" },
    { date: "2026-11-25", description: demo.otherExpense, counterparty: demo.otherSupplier, amount: "132.75", direction: "out" },
    { date: "2026-11-19", description: `Second instalment from ${demo.customer}`, counterparty: demo.customer, amount: "470.00", direction: "in" },
    { date: "2026-11-14", description: `October balance from ${demo.supplier}`, counterparty: demo.supplier, amount: "92.50", direction: "out" },
    { date: "2026-11-07", description: `Booking deposit for ${demo.otherSupplier}`, counterparty: demo.otherSupplier, amount: "60.00", direction: "out" },
    { date: "2026-10-29", description: `Advance from ${demo.customer}`, counterparty: demo.customer, amount: "350.00", direction: "in" },
    { date: "2026-10-23", description: `Card payment with unconfirmed merchant (${demo.workspace})`, amount: "24.90", direction: "out" },
  ] as const;
  const cardLastFour = demoCards[demo.workspace];
  return entries.map((entry, index) => ({
    ...context,
    ...entry,
    currency: demo.workspace === "wise-lmd" ? "GBP" : "EUR",
    source: "Demo entry",
    account: demo.workspace,
    reference: `DEMO-${demo.workspace.toUpperCase()}-${index + 1}`,
    ...(entry.direction === "out" && cardLastFour ? { cardLastFour } : {}),
  }));
}
