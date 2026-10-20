import type { PhotonicsAPI } from './index'

declare global {
  interface Window {
    api: PhotonicsAPI
  }
}
