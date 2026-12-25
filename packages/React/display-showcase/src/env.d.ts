/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MJAPI_URL?: string;
  readonly VITE_MJAPI_WS_URL?: string;
  readonly VITE_MJAPI_TOKEN?: string;
  readonly VITE_MJAPI_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
