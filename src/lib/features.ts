/**
 * "Ask your data" needs the local API server (server/), which the public GitHub Pages build doesn't have.
 * It shows in `npm run dev`; set VITE_ENABLE_ASK=true at build time once the API is hosted somewhere.
 */
export const ASK_ENABLED = import.meta.env.DEV || import.meta.env.VITE_ENABLE_ASK === 'true'
