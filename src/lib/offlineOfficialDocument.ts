import type { Snapshot } from "./offlineFields";
import { renderOfflineOfficialContract } from "./officialContractPrint";

export function renderActiveOfficialDocument(snapshot: Snapshot | null, contractId: string, revision: string) {
  const archive = snapshot?.officialDocuments;
  const selected = archive?.documents.find(row => row.contractId === contractId && row.revision === revision);
  if (!archive || !selected) throw new Error("Official revision is unavailable in the active package");
  return renderOfflineOfficialContract(selected.values, selected.serial, [
    archive.template.pages[0].bytes, archive.template.pages[1].bytes,
  ]);
}
