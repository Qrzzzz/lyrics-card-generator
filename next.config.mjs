/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  experimental: {
    optimizePackageImports: ["lucide-react", "framer-motion"]
  },
  // Cover art is rendered directly and the app does not use next/image. Keep
  // the optimizer route disabled so image-proxy cannot feed untrusted bytes
  // into the native sharp/libvips decoder bundled by Next.js.
  images: {
    unoptimized: true
  },
  async headers() {
    const contentSecurityPolicy = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      // html-to-image fetches same-origin object URLs while embedding locally
      // uploaded cover art into the isolated export snapshot.
      "connect-src 'self' blob: https:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'"
    ].join("; ");
    const immutableCache = "public, max-age=31536000, immutable";
    return [
      {
        source: "/_next/static/:path*",
        headers: [{ key: "Cache-Control", value: immutableCache }]
      },
      {
        // Only content-versioned font requests get the immutable policy.
        // Unversioned external references must revalidate after an upgrade.
        source: "/fonts/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }]
      },
      {
        source: "/fonts/:path*",
        has: [{ type: "query", key: "v", value: "[a-f0-9]{16}" }],
        headers: [{ key: "Cache-Control", value: immutableCache }]
      },
      {
        source: "/app-icon.png",
        headers: [{ key: "Cache-Control", value: immutableCache }]
      },
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=()" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" }
        ]
      }
    ];
  }
};

export default nextConfig;
