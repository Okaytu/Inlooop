import type { MetadataRoute } from "next";
import { APP_NAME } from "@/lib/config";

// Lets phones and desktops install Inlooop as an app (no offline mode).
// The extra keys aren't in Next's manifest type yet; browsers read them from the file all the same.
type Manifest = MetadataRoute.Manifest & { handle_links?: "preferred" | "auto" | "not-preferred"; launch_handler?: { client_mode: string[] } };
export default function manifest(): Manifest {
  return {
    name: APP_NAME,
    short_name: APP_NAME,
    description: "Tasks, chat and files for your team.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // A link to Inlooop (an email's button, a message) opens in the installed app and reuses its window, instead
    // of a new browser tab. handle_links is Chrome's newer switch for that; browsers that don't know a key skip it.
    handle_links: "preferred",
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
    background_color: "#d9d9d9",
    theme_color: "#d9d9d9",
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
