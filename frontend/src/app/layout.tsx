import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
const description =
  "Every Solana mainnet validator, mapped to its physical datacenter. Plan deployments by stake-weighted reach and round-trip latency.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "validator-map",
  description,
  openGraph: {
    type: "website",
    siteName: "validator-map",
    title: "validator-map — Find your spot next to the stake",
    description,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "validator-map — Find your spot next to the stake",
    description,
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full font-sans flex flex-col">{children}</body>
    </html>
  );
}
