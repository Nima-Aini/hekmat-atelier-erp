export const modules = {
  customers: "مشتریان",
  contracts: "قراردادها",
  calendar: "تقویم",
  reservations: "رزروها",
  finance: "امور مالی",
  personnel: "پرسنل",
  equipment: "تجهیزات",
  bookings: "رزرو تجهیزات",
  services: "خدمات",
  visits: "مراجعات روزانه",
  reminders: "یادآورها",
};
export type Module = keyof typeof modules;
export type Row = Record<string, string>;
export type Data = Partial<Record<Module, Row[]>>;
export type Pdf = {
  kind: "official" | "invoice" | "report";
  id: string;
  sha256: string;
  bytes: string;
};
export type Snapshot = {
  access?: string;
  version: 1;
  reader: 1;
  serials?: string;
  id: string;
  atelier: string;
  atelierName: string;
  user: string;
  userName: string;
  time: string;
  scope: Module[];
  reports: boolean;
  data: Data;
  pdfs: Pdf[];
};
export const fields: Record<Module, string> = {
  customers: "mobile phone address city notes",
  contracts:
    "date status customerId serial services notes program delivery location",
  calendar: "date end status location",
  reservations: "date end status person mobile",
  finance:
    "date status kind amount paid balance deposit discount contractId method",
  personnel: "role status",
  equipment: "category status",
  bookings: "date end status",
  services: "category",
  visits: "date person status customerId notes",
  reminders: "date status",
};
