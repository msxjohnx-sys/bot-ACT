import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ACT Control Room",
  description: "Private owner dashboard for Advanced Discord Management Platform.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
