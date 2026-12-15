import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "rolldown";
import { defineConfig, type Plugin } from "vite";

/**
 * Makes the text of the game's worker available as `virtual:play-runtime`.
 *
 * A game runs in the sandbox (src/engine/sandbox.ts), which is a page of its own that can
 * load nothing: it has to be handed its code as text. So the worker and everything it
 * imports, the physics engine included, are bundled here into one script, and the editor
 * imports that script as a string. It is several megabytes, so the editor loads it only
 * when a game is first played.
 */
function playRuntime(): Plugin {
  const name = "virtual:play-runtime";
  const resolved = `\0${name}`;
  return {
    name: "play-runtime",
    resolveId: (source) => (source === name ? resolved : undefined),
    async load(id) {
      if (id !== resolved) return undefined;
      const { output } = await build({ input: "src/engine/play/worker.ts", write: false, logLevel: "silent", output: { format: "iife", minify: true } });
      const chunk = output[0];
      // In development, a change to any file of the runtime builds it again.
      for (const file of chunk.moduleIds) if (!file.startsWith("\0")) this.addWatchFile(file);
      return `export default ${JSON.stringify(chunk.code)};`;
    },
  };
}

// The editor is a static web app: there is no server side. Tests have their own config
// (vitest.config.ts) and do not load these plugins.
export default defineConfig({
  plugins: [react(), tailwindcss(), playRuntime()],
});
