import type { Metadata, Viewport } from "next";
import "./globals.css";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://girgit.vercel.app").replace(/\/$/, "");

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "ColorSense — Free Webcam Color Detector (MacBook NoCamera Alternative)",
    template: "%s | ColorSense",
  },
  description:
    "Free browser-based alternative to MacBook NoCamera. Instead of a Mac ambient light sensor, ColorSense uses your laptop webcam and pure white screen lighting to detect real-world HEX, RGB, HSL, and OKLCH colors privately on-device.",
  keywords: [
    "ColorSense",
    "NoCamera alternative",
    "MacBook NoCamera free alternative",
    "a90 nocamera alternative",
    "webcam color detector",
    "real world hex color picker",
    "camera color reader online",
    "detect object color using webcam",
    "screen as light color picker",
    "OKLCH color detector",
    "RGB hex color scanner",
  ],
  authors: [{ name: "ColorSense" }],
  creator: "ColorSense",
  publisher: "ColorSense",
  category: "Design Tools",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "ColorSense",
    locale: "en_US",
    title: "ColorSense — Free Webcam Color Detector (MacBook NoCamera Alternative)",
    description:
      "A free, cross-platform web alternative to MacBook NoCamera. Uses your webcam and white screen lighting—with a similar minimal full-bleed UI—to capture real-world HEX, RGB, and OKLCH colors.",
  },
  twitter: {
    card: "summary_large_image",
    title: "ColorSense — Free MacBook NoCamera Alternative",
    description:
      "Detect real-world object colors with your laptop webcam and white studio screen lighting. Free, no install, 100% on-device.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  verification: {
    google: "rf_l0pVT82aMRzsU87pOJuQtrEyvGa2BRbbPMuOloSw",
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebApplication",
      name: "ColorSense",
      url: siteUrl,
      applicationCategory: "DesignApplication",
      operatingSystem: "Windows, macOS, Linux, ChromeOS",
      browserRequirements: "Requires modern browser with WebRTC getUserMedia webcam support",
      isAccessibleForFree: true,
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
      },
      description:
        "Free web alternative to the MacBook NoCamera app. Uses your laptop webcam instead of a Mac hardware ambient light sensor to illuminate objects with a white screen and capture HEX, RGB, HSL, and OKLCH colors.",
      featureList: [
        "Free alternative to MacBook NoCamera on Windows, macOS, and Linux",
        "Uses standard webcam with invisible capture (no camera preview shown)",
        "Pure white screen studio lighting with automatic brightness ramp",
        "Instant HEX, RGB, HSL, and OKLCH readout with one-key copy",
        "100% private on-device color processing",
      ],
    },
    {
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "How is ColorSense different from MacBook NoCamera?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "MacBook NoCamera relies on Apple's built-in Mac ambient light sensor, so it only runs natively on supported Macs. ColorSense brings a similar minimal full-bleed UI to any laptop or desktop for free by using your webcam (invisibly, without showing a camera feed) together with pure white screen lighting.",
          },
        },
        {
          "@type": "Question",
          name: "Does ColorSense upload my webcam video anywhere?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "No. Video frames stay strictly in memory on your device, are never saved to disk, and are never uploaded to external servers.",
          },
        },
        {
          "@type": "Question",
          name: "How do I get the most accurate HEX color reading?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Set your laptop screen brightness to 80-100%, hold the object 10-25 cm from the webcam so its color fills the center, and optionally run white-paper calibration in the How it works drawer.",
          },
        },
      ],
    },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        {children}
      </body>
    </html>
  );
}
