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
export type StructuredOfficialDocument = {
  contractId: string;
  revision: string;
  serial: string;
  values: Record<string, string>;
};
export type StructuredOfficialArchive = {
  template: {
    version: "fardis-v1";
    pages: [{ sha256: string; bytes: string }, { sha256: string; bytes: string }];
  };
  documents: StructuredOfficialDocument[];
};
export type Snapshot = {
  access?: string;
  version: 1;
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
} & (
  | { reader: 1; officialDocuments?: never }
  | { reader: 2; officialDocuments: StructuredOfficialArchive }
);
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
