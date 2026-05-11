/// <reference types="vite/client" />

import type { HookApi } from '@shared/types'

declare global {
  interface Window {
    hookApi: HookApi
  }
}
