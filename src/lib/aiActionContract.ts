export type AIProposalParameters = {
  targetId?: string;
  targetRef?: string;
  targetDate?: string;
  params?: Record<string, string>;
  input?: Record<string, unknown>;
  query?: Record<string, string>;
};
export type AIActionProposal = { operation: string; parameters: AIProposalParameters };
export type AIFieldChange = { field: string; before: string | null; after: string | null };
export type AIConfirmation = {
  confirmationId: string;
  targetId: string | null;
  targetLabel?: string | null;
  label: string;
  amount: unknown;
  parameters: { input?: Record<string, unknown> };
  preview?: unknown;
  comparison?: AIFieldChange[] | null;
  requiredPhrase?: string | null;
  consequences: string;
};
export type AIConfirmationRequest =
  | { action: "execute_action"; confirmationId: string; confirmed: true; phrase?: string }
  | { action: "cancel_action" | "operation_status"; confirmationId: string };
export type AIConfirmationStatus = "pending" | "expired" | "processing" | "cancelled" | "failed" | "verified" | "unverified";
