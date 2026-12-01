import type { StatementCompanyId } from "./statements";

export const statementPartnerPath = "/statements/partner";
export const statementPartnerApi = "/api/statements/partner";
export const statementPartnerTokenPattern = /^[a-f0-9]{64}$/;
export const statementPartnerLinkDays = 30;
export const statementPartnerPageSize = 25;
export const statementPartnerSorts = ["date", "counterparty", "description", "reference", "amountMinor", "status"] as const;
export type StatementPartnerSort = typeof statementPartnerSorts[number];

export interface StatementPartnerLink {
  id: string;
  label: string;
  companyIds: StatementCompanyId[];
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
}
