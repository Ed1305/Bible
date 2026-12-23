"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import BottomNav from "./BottomNav";
import OfflineBanner from "./OfflineBanner";
import StatusBar from "./StatusBar";

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const dark = pathname === "/progress";

  return (
    <>
      <OfflineBanner />
      <div
        className={
          "mx-auto flex min-h-screen w-full shell-w flex-col " +
          (dark ? "bg-navy text-white" : "bg-bg")
        }
      >
        <StatusBar />
        <main className="flex-1 pb-24">{children}</main>
      </div>
      <BottomNav />
    </>
  );
}
