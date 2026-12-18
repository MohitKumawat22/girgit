import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "ColorSense — Free Webcam Color Detector (MacBook NoCamera Alternative)";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(180deg, #ffffff 0%, #f5f5f7 100%)",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
          padding: "64px",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: 96,
            height: 96,
            borderRadius: 28,
            background: "linear-gradient(135deg, #ff3b30 0%, #ffcc00 35%, #34c759 65%, #007aff 100%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 28,
            boxShadow: "0 16px 40px rgba(0, 113, 227, 0.18)",
          }}
        >
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 999,
              background: "#ffffff",
            }}
          />
        </div>
        <div
          style={{
            fontSize: 22,
            fontWeight: 600,
            color: "#0071e3",
            marginBottom: 14,
            letterSpacing: "-0.01em",
          }}
        >
          Free Web Alternative to MacBook NoCamera
        </div>
        <div
          style={{
            fontSize: 72,
            fontWeight: 700,
            color: "#1d1d1f",
            letterSpacing: "-0.035em",
            lineHeight: 1.05,
            marginBottom: 18,
          }}
        >
          ColorSense
        </div>
        <div
          style={{
            fontSize: 28,
            color: "#6e6e73",
            maxWidth: 820,
            lineHeight: 1.4,
          }}
        >
          Hold any object near your webcam. Pure white studio display lighting captures HEX, RGB, HSL &amp; OKLCH colors automatically.
        </div>
      </div>
    ),
    size
  );
}
