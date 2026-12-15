export function enabledFor(id: string) {
  return (
    process.env.PLATFORM_CONTROL_ONLY !== "true" &&
    process.env.HEKMAT_OFFLINE_ENABLED === "true" &&
    !!id &&
    (process.env.HEKMAT_OFFLINE_EMPLOYEES || "")
      .split(",")
      .some((entry) => entry.trim() === id)
  );
}
