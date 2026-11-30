import type { Metadata, Viewport } from "next";
import { Alegreya, Alegreya_Sans } from "next/font/google";
import "./globals.css";

const serif = Alegreya({ variable: "--serif", subsets: ["latin"], style: ["normal", "italic"] });
const sans = Alegreya_Sans({ variable: "--sans", subsets: ["latin"], weight: ["400", "500", "700"] });

export const metadata: Metadata = { title: "Lanternfall", description: "A roleplaying table for two, with an AI dungeon master." };
export const viewport: Viewport = { themeColor: "#1f3a36" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable}`}>
      <body>{children}</body>
    </html>
  );
}
