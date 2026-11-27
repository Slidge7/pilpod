/**
 * Space's developer tools: test cards, the frame meter and the switches in the help
 * panel ("?"). On in dev builds, and in a release build made with
 * `VITE_SPACE_DEV_TOOLS=1` (scripts/build-measure.cmd), so the P3 targets can be
 * measured without React's development build, which renders twice (StrictMode) and runs
 * extra checks. Off in a normal release: Vite replaces both values at build time and
 * the tools are left out of the bundle.
 */
export const SPACE_DEV_TOOLS: boolean = import.meta.env.DEV || import.meta.env.VITE_SPACE_DEV_TOOLS === "1";
