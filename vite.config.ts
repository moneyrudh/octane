import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The editor is a static web app: there is no server side. Tests have their own config
// (vitest.config.ts) and do not load these plugins.
export default defineConfig({
  plugins: [react(), tailwindcss()],
});
