import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL("https://solanacloud.dev"),
  title: "SolanaCloud: private AI inference you can verify",
  description:
    "Confidential AI inference on attested hardware, with per-token payments settled on Solana against enclave-signed receipts.",
  openGraph: {
    title: "SolanaCloud",
    description: "Private AI inference you can verify, settled on Solana.",
    url: "https://solanacloud.dev",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
