import type { AIProposalParameters } from "./aiActionContract";

export const managementReports = ["retention", "equipment", "staffing", "calendar", "pricing"] as const;

export type BusinessRead =
  | { kind: "view"; operation: string; parameters: AIProposalParameters; question: string }
  | { kind: "customer_count" }
  | { kind: "customers"; search?: string }
  | { kind: "debtors" }
  | { kind: "finance"; period: string }
  | { kind: "management"; report: typeof managementReports[number]; period: string }
  | { kind: BusinessCollection; count?: boolean; filter?: string };

export type BusinessCollection = "contracts" | "reservations" | "personnel" | "equipment";

export type BusinessResult = {
  reply: string;
  source: string;
  asOf: string;
  period?: string;
  link?: { href: string; label: string };
  recommendations?: string[];
  metrics?: { label: string; value: string }[];
  table?: {
    columns: string[];
    rows: string[][];
    total: number;
    nextPage?: number;
    read?: BusinessRead;
  };
};
