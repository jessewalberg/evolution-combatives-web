// The client files of this build, which vite.config.ts gives the Worker (docs/browser-errors.md, "A frame's file");
// null in `vite dev` and in the browser's own build.
declare module 'virtual:client-assets' {
    const files: readonly string[] | null
    export default files
}
