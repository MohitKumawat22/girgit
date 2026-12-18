import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ColorSense — Ambient Object Color Reader",
  description:
    "Hold any object near your laptop webcam. Pure white studio display lighting captures its true color automatically.",
  verification: {
    google: "rf_l0pVT82aMRzsU87pOJuQtrEyvGa2BRbbPMuOloSw",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
