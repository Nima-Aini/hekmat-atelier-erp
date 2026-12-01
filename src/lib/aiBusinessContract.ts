export type BusinessRead =
  | { kind: "customer_count" }
  | { kind: "customers"; search?: string }
  | { kind: "debtors" }
  | { kind: "finance"; period: string }
  | { kind: BusinessCollection; count?: boolean; filter?: string };

export type BusinessCollection = "contracts" | "reservations" | "personnel" | "equipment";

export type BusinessResult = {
  reply: string;
  source: string;
  asOf: string;
  period?: string;
  metrics?: { label: string; value: string }[];
  table?: {
    columns: string[];
    rows: string[][];
    total: number;
    nextPage?: number;
    read?: BusinessRead;
  };
};
