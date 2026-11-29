export type MediaSettingsPrefs = {
  audioDeviceId: string
  videoDeviceId: string
  speakerDeviceId: string
  noiseSuppression: boolean
  echoCancellation: boolean
  autoGainControl: boolean
  lowBandwidth: boolean
}

const KEY = 'nearbyt:media-prefs'

export const DEFAULT_MEDIA_PREFS: MediaSettingsPrefs = {
  audioDeviceId: '',
  videoDeviceId: '',
  speakerDeviceId: '',
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  lowBandwidth: false,
}

export function loadMediaPrefs(): MediaSettingsPrefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return DEFAULT_MEDIA_PREFS
    return { ...DEFAULT_MEDIA_PREFS, ...JSON.parse(raw) }
  } catch {
    return DEFAULT_MEDIA_PREFS
  }
}

export function saveMediaPrefs(prefs: MediaSettingsPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota errors
  }
}
