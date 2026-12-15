// The text of the worker a game runs in: `worker.ts` and everything it imports, bundled into
// one script by the plugin in vite.config.ts.
declare module "virtual:play-runtime" {
  const source: string;
  export default source;
}
