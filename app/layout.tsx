import type { Metadata, Viewport } from "next";
import "leaflet/dist/leaflet.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Halal Food Guide",
  description: "Find halal restaurants, butchers, grocers and products near you.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      {/* Browser extensions add attributes to <body>; don't report that as a hydration error. */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
