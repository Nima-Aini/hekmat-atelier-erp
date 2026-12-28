// Root publishes by rename. Always open the current pathname, never a pinned pilot file.
export const proofDir = "/var/backups/hekmat-manager/verified-v2";
export function matches(record, binding) {
  return !!record && /^[a-z0-9-]+$/.test(binding.id) && [1,2].includes(binding.slot) &&
    /^[a-f0-9]{32}$/.test(binding.generation) && /^[a-f0-9]{64}$/.test(binding.fingerprint) &&
    ["id","slot","generation","fingerprint"].every(k => record[k] === binding[k]);
}
export function fresh(record, binding, boot, mtime, now, hours = 36) {
  return matches(record,binding) && /^[0-9a-f-]{36}$/.test(boot) && record.boot === boot &&
    /^[a-f0-9]{64}$/.test(record.sha256) && Number.isSafeInteger(record.verifiedAt) &&
    Math.abs(mtime-record.verifiedAt) < 5000 && mtime <= now && record.verifiedAt <= now &&
    now - Math.min(mtime,record.verifiedAt) < Math.min(36,hours)*3600000;
}
