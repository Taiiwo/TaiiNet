export type ThemeMode = "dark" | "light";
export type FontSizeScale = "compact" | "default" | "comfortable";
export type NetworkPrivacyMode = "standard" | "relay-only";

export interface AppPreferences {
  theme: ThemeMode;
  fontSize: FontSizeScale;
  notificationsEnabled: boolean;
  defaultRebroadcastSlots: number;
  privacyMode: NetworkPrivacyMode;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  theme: "dark",
  fontSize: "default",
  notificationsEnabled: true,
  defaultRebroadcastSlots: 3,
  privacyMode: "standard",
};

const PREFS_STORAGE_KEY = "taiinet:ui-prefs:v1";

export function loadAppPreferences(): AppPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_APP_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<AppPreferences>;
    return {
      theme: parsed.theme === "light" ? "light" : "dark",
      fontSize:
        parsed.fontSize === "compact" || parsed.fontSize === "comfortable"
          ? parsed.fontSize
          : "default",
      notificationsEnabled:
        typeof parsed.notificationsEnabled === "boolean"
          ? parsed.notificationsEnabled
          : true,
      defaultRebroadcastSlots:
        typeof parsed.defaultRebroadcastSlots === "number"
          ? Math.max(0, Math.min(8, Math.floor(parsed.defaultRebroadcastSlots)))
          : 3,
      privacyMode:
        parsed.privacyMode === "relay-only" ? "relay-only" : "standard",
    };
  } catch {
    return { ...DEFAULT_APP_PREFERENCES };
  }
}

export function saveAppPreferences(prefs: AppPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {}
}

export function applyAppPreferences(prefs: AppPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.fontSize = prefs.fontSize;
}
