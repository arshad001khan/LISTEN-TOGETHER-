/// <reference types="vite/client" />

// The app is authored in JavaScript (JSX) but this file keeps the project
// TypeScript-aware for editors and future migration.
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string
  readonly VITE_YOUTUBE_API_KEY?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
