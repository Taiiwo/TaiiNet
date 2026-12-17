"use client";

import React from "react";
import { Bell, Moon, Radio, ShieldCheck, SlidersHorizontal, Sun, Type, X } from "lucide-react";
import type {
  AppPreferences,
  FontSizeScale,
  NetworkPrivacyMode,
  ThemeMode,
} from "@/lib/preferences";

interface AppSettingsModalProps {
  prefs: AppPreferences;
  unreadCount: number;
  onChangePrefs: (next: AppPreferences) => void;
  onMarkAllRead: () => void;
  onClose: () => void;
}

export function AppSettingsModal({
  prefs,
  unreadCount,
  onChangePrefs,
  onMarkAllRead,
  onClose,
}: AppSettingsModalProps) {
  const setTheme = (theme: ThemeMode) => onChangePrefs({ ...prefs, theme });
  const setFontSize = (fontSize: FontSizeScale) =>
    onChangePrefs({ ...prefs, fontSize });
  const setPrivacyMode = (privacyMode: NetworkPrivacyMode) =>
    onChangePrefs({ ...prefs, privacyMode });

  return (
    <div
      data-testid="app-settings-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md border border-zinc-700 bg-[#0e0e11] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Appearance &amp; Client Settings
            </h2>
          </div>
          <button
            type="button"
            data-testid="btn-close-app-settings"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Theme */}
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              Theme
            </div>
            <div className="grid grid-cols-2 gap-px bg-zinc-800 border border-zinc-800">
              <button
                type="button"
                data-testid="btn-theme-dark"
                onClick={() => setTheme("dark")}
                className={`inline-flex items-center justify-center gap-2 py-2 font-mono text-xs transition ${
                  prefs.theme === "dark"
                    ? "bg-zinc-100 text-zinc-950 font-semibold"
                    : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Moon className="h-3.5 w-3.5" /> Obsidian Dark
              </button>
              <button
                type="button"
                data-testid="btn-theme-light"
                onClick={() => setTheme("light")}
                className={`inline-flex items-center justify-center gap-2 py-2 font-mono text-xs transition ${
                  prefs.theme === "light"
                    ? "bg-zinc-100 text-zinc-950 font-semibold"
                    : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Sun className="h-3.5 w-3.5" /> Paper Light
              </button>
            </div>
          </div>

          {/* Font Size */}
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              <Type className="h-3 w-3" /> Font Size
            </div>
            <div className="grid grid-cols-3 gap-px bg-zinc-800 border border-zinc-800">
              {(
                [
                  ["compact", "Compact"],
                  ["default", "Default"],
                  ["comfortable", "Large"],
                ] as const
              ).map(([size, label]) => (
                <button
                  key={size}
                  type="button"
                  data-testid={`btn-font-${size}`}
                  onClick={() => setFontSize(size)}
                  className={`py-2 font-mono text-xs transition ${
                    prefs.fontSize === size
                      ? "bg-zinc-100 text-zinc-950 font-semibold"
                      : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Notifications */}
          <div className="space-y-2 pt-2 border-t border-zinc-800">
            <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              <Bell className="h-3 w-3" /> Notifications
            </div>
            <div className="flex items-center justify-between gap-3 border border-zinc-800 bg-[#09090b] px-3 py-2.5">
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.notificationsEnabled}
                  onChange={(e) =>
                    onChangePrefs({
                      ...prefs,
                      notificationsEnabled: e.target.checked,
                    })
                  }
                  className="accent-emerald-400"
                />
                Show unread notification badges
              </label>
              {unreadCount > 0 && (
                <button
                  type="button"
                  data-testid="btn-mark-all-read"
                  onClick={onMarkAllRead}
                  className="border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-emerald-400 hover:border-zinc-500"
                >
                  Mark {unreadCount} read
                </button>
              )}
            </div>
          </div>

          {/* Default Stage Rebroadcast Capacity */}
          <div className="space-y-2 pt-2 border-t border-zinc-800">
            <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              <Radio className="h-3 w-3 text-emerald-400" /> Default Stage
              Rebroadcast Uplink
            </div>
            <select
              value={prefs.defaultRebroadcastSlots}
              onChange={(e) =>
                onChangePrefs({
                  ...prefs,
                  defaultRebroadcastSlots: Number(e.target.value),
                })
              }
              className="w-full border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-200 focus:border-zinc-500 focus:outline-none"
            >
              <option value={0}>0 peers (Leaf viewer only — minimal upload)</option>
              <option value={2}>2 peers (Balanced)</option>
              <option value={3}>3 peers (Recommended — earns higher tier)</option>
              <option value={4}>4 peers (High uplink broadcaster helper)</option>
            </select>
          </div>

          {/* Network & IP Privacy Mode */}
          <div className="space-y-2 pt-2 border-t border-zinc-800">
            <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              <ShieldCheck className="h-3 w-3 text-emerald-400" /> Network &amp;
              IP Privacy
            </div>
            <div className="grid grid-cols-2 gap-px bg-zinc-800 border border-zinc-800">
              <button
                type="button"
                data-testid="btn-privacy-standard"
                onClick={() => setPrivacyMode("standard")}
                className={`py-2 px-2 font-mono text-[11px] transition ${
                  prefs.privacyMode === "standard"
                    ? "bg-zinc-100 text-zinc-950 font-semibold"
                    : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Direct WebRTC P2P
              </button>
              <button
                type="button"
                data-testid="btn-privacy-relay-only"
                onClick={() => setPrivacyMode("relay-only")}
                className={`py-2 px-2 font-mono text-[11px] transition ${
                  prefs.privacyMode === "relay-only"
                    ? "bg-emerald-400 text-zinc-950 font-semibold"
                    : "bg-[#09090b] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Hide My IP (Relay-Only)
              </button>
            </div>
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              {prefs.privacyMode === "relay-only"
                ? "Direct WebRTC STUN/host ICE and public trackers are disabled. Peers never see your IP (routes via relays; reload to apply)."
                : "Direct WebRTC offloads bandwidth P2P using ephemeral transport keys & Dandelion++ stem diffusion. Connected peers can see your IP unless you use Relay-Only mode or a VPN."}
            </p>
          </div>
        </div>

        <div className="border-t border-zinc-800 px-5 py-3 flex justify-end bg-[#09090b]">
          <button
            type="button"
            onClick={onClose}
            className="bg-zinc-100 px-4 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
