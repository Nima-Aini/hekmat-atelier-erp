"use client";

import { useEffect, useState } from "react";
import { AtelierModal } from "./AtelierModal";
import { EmptyState, ErrorState, LoadingState } from "./StatusView";
import { toJalaliDate } from "@/lib/dateUtils";
import { persianDigits } from "@/lib/officialContract";

type Revision = { revisionId: string; createdAt: string; serial: string | null };
export function OfficialContractHistory({ contractId, onClose }: { contractId: string; onClose: () => void }) {
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const printPath = `/api/atelier/contracts/${encodeURIComponent(contractId)}/official`;
  useEffect(() => {
    const request = new AbortController();
    void fetch(`${printPath}/archive`, { cache: "no-store", signal: request.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body.revisions)) throw Error(body.error || "تاریخچهٔ سند رسمی بارگیری نشد.");
        if (!request.signal.aborted) {
          setRevisions(body.revisions.map(({ revisionId, createdAt, serial }: Revision) => ({ revisionId, createdAt, serial })));
        }
      })
      .catch(reason => {
        if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "تاریخچهٔ سند رسمی بارگیری نشد.");
      })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [printPath, attempt]);
  function retry() {
    setError("");
    setLoading(true);
    setAttempt(value => value + 1);
  }
  return <AtelierModal title="تاریخچهٔ سند رسمی" onClose={onClose}>
    {loading ? <LoadingState /> : error ? <ErrorState text={error} retry={retry} /> : !revisions.length
      ? <EmptyState text="نسخهٔ اصلاحی ثبت نشده است." />
      : <ul className="space-y-2">{revisions.map(revision => <li key={revision.revisionId} className="atelier-panel flex flex-wrap items-center justify-between gap-3 p-3">
        <div>
          <div>{toJalaliDate(revision.createdAt, { showTime: true })}</div>
          <div className="text-sm">شمارهٔ رسمی {revision.serial ? persianDigits(revision.serial) : "—"}</div>
        </div>
        <a className="atelier-button-secondary" href={`${printPath}?revision=${encodeURIComponent(revision.revisionId)}`} target="_blank" rel="noopener noreferrer">
          مشاهده و چاپ نسخه
        </a>
      </li>)}</ul>}
  </AtelierModal>;
}
