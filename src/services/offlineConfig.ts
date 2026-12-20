// Role from the authenticated atelier database only. Never accept a client role.
export function enabledFor(role: string | null | undefined) {
  return process.env.PLATFORM_CONTROL_ONLY !== "true" &&
    process.env.HEKMAT_OFFLINE_MANAGERS === "true" &&
    process.env.HEKMAT_OFFLINE_ENABLED === "true" && role === "admin";
}
