export type PhoneChoice = "primary" | "secondary" | "both";
export const exportPermission = "studio.customers.export_phones";
export function canExportPhones(actor: { roleCode?: string; permissions: Set<string> }) {
  // Only unrestricted atelier managers can read across projects and unassigned customers.
  return actor.roleCode === "admin" && actor.permissions.has("*");
}

export function compactPhone(input: string) {
  return input.replace(/[۰-۹٠-٩]/g, d => String(d.charCodeAt(0) & 15))
    .replace(/[\s().\u200c-\u200f\u2010-\u2015-]/g, "")
    .replace(/^(?:\+98|0098|98)0?(?=9)/, "0");
}

export function iranMobile(input?: string | null) {
  const value = compactPhone(input ?? "");
  return /^09[0-9]{9}$/.test(value) ? value : null;
}

// One bit per possible suffix, allocated in 512-byte pages only as needed.
// Duplicates consume no additional space. No cursor stays open during download.
export class PhoneExport {
  counts = { customers: 0, valid: 0, invalid: 0, duplicates: 0, exported: 0 };
  private pages = new Map<number, Uint32Array>();
  private choice: PhoneChoice;
  constructor(choice: PhoneChoice = "primary") { this.choice = choice; }

  add(mobile: string | null, phone: string | null) {
    this.counts.customers++;
    if (this.choice !== "secondary") this.insert(mobile);
    if (this.choice !== "primary") this.insert(phone);
  }

  private insert(raw: string | null) {
    const normalized = iranMobile(raw);
    if (!normalized) { this.counts.invalid++; return; }
    this.counts.valid++;
    const n = Number(normalized.slice(2));
    const key = n >>> 12;
    let page = this.pages.get(key);
    if (!page) { page = new Uint32Array(128); this.pages.set(key, page); }
    const index = (n >>> 5) & 127;
    const mask = 1 << (n & 31);
    if (page[index] & mask) { this.counts.duplicates++; return; }
    page[index] |= mask;
    this.counts.exported++;
  }

  *chunks() {
    let buffer = "", first = true;
    for (const key of Array.from(this.pages.keys()).sort((a, b) => b - a)) {
      const page = this.pages.get(key)!;
      for (let i = page.length - 1; i >= 0; i--) {
        let word = page[i];
        while (word) {
          const bit = 31 - Math.clz32(word);
          word ^= 1 << bit;
          buffer += (first ? "" : "\r\n") + "09" + String(key * 4096 + i * 32 + bit).padStart(9, "0");
          first = false;
          if (buffer.length >= 16384) { yield buffer; buffer = ""; }
        }
      }
    }
    if (buffer) yield buffer;
  }

  stream() {
    const iterator = this.chunks(), encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const part = iterator.next();
        if (part.done) controller.close();
        else controller.enqueue(encoder.encode(part.value));
      },
      cancel() { iterator.return(undefined); },
    });
  }
}
