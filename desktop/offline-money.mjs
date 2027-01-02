const digits = "۰۱۲۳۴۵۶۷۸۹";
const wholeToman = new Intl.NumberFormat("fa-IR");

function minorUnits(value) {
  const parsed = typeof value === "string" && /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(value);
  if (!parsed) return null;
  const [, sign, whole, fraction = ""] = parsed;
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return sign ? -amount : amount;
}

function formatMinorUnits(amount) {
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const whole = wholeToman.format(absolute / 100n);
  const decimal = String(absolute % 100n).padStart(2, "0").replace(/0$/, "");
  return (negative ? "−" : "") + whole +
    (absolute % 100n ? "٫" + decimal.replace(/\d/g, digit => digits[Number(digit)]) : "") + " تومان";
}

export function formatOfflineMoney(value) {
  const amount = minorUnits(value);
  return amount === null ? "—" : formatMinorUnits(amount);
}

export function totalOfflineMoney(rows, kind, field) {
  let total = 0n;
  for (const row of rows) {
    if (row.kind === kind) total += minorUnits(row[field]) ?? 0n;
  }
  return formatMinorUnits(total);
}
