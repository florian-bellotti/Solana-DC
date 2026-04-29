import { ImageResponse } from "next/og";

export const alt = "validator-map — Find your spot next to the stake";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: "#fffbeb",
          color: "#0a0a0a",
          padding: "72px 80px",
          display: "flex",
          flexDirection: "column",
          fontFamily: "system-ui, sans-serif",
          position: "relative",
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: 24,
            fontWeight: 800,
            letterSpacing: "0.22em",
            textTransform: "uppercase",
          }}
        >
          validator-map
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            marginTop: 40,
            fontSize: 124,
            fontWeight: 800,
            lineHeight: 0.92,
            letterSpacing: "-0.055em",
          }}
        >
          <span style={{ display: "flex" }}>Find your spot</span>
          <span style={{ display: "flex", marginTop: 4 }}>
            <span
              style={{
                display: "flex",
                background: "#facc15",
                padding: "0 18px",
                marginLeft: -18,
              }}
            >
              next to
            </span>
          </span>
          <span style={{ display: "flex", marginTop: 4 }}>the stake.</span>
        </div>

        <div
          style={{
            display: "flex",
            position: "absolute",
            left: 80,
            bottom: 64,
            fontSize: 26,
            fontWeight: 600,
            color: "#525252",
            letterSpacing: "-0.005em",
            maxWidth: 940,
          }}
        >
          Every Solana mainnet validator, mapped to its physical datacenter.
        </div>

        <svg
          width="140"
          height="182"
          viewBox="0 0 100 130"
          style={{ position: "absolute", top: 72, right: 80 }}
        >
          <path
            d="M50 0 C22 0 0 22 0 50 C0 87 50 130 50 130 C50 130 100 87 100 50 C100 22 78 0 50 0 Z"
            fill="#0a0a0a"
          />
          <circle cx="50" cy="50" r="16" fill="#facc15" />
        </svg>
      </div>
    ),
    { ...size },
  );
}
