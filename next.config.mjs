/** @type {import('next').NextConfig} */
const backendHttpUrl = process.env.BACKEND_HTTP_URL || "http://127.0.0.1:8000";

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
  async rewrites() {
    return [
      {
        source: "/api/health",
        destination: `${backendHttpUrl}/health`,
      },
    ];
  },
};

export default nextConfig;
