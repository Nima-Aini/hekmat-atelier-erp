import { notFound } from "next/navigation";
import { readPlatformConfig } from "@/lib/platformAccounts";
import PlatformConsole from "./PlatformConsole";

export const dynamic = "force-dynamic";
export const metadata = { title: "مدیریت مرکزی آتلیه‌ها", robots: { index: false, follow: false } };

export default function PlatformPage() {
  try { if (!readPlatformConfig()) notFound(); }
  catch { notFound(); }
  return <PlatformConsole />;
}
