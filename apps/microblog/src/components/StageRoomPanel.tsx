"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Hand,
  Headphones,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  Network,
  Pause,
  PhoneOff,
  Play,
  Radio,
  Send,
  Settings,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  type MaterializedDoc,
  type StageEngineSnapshot,
  StageMediaEngine,
  type StageRole,
  type TaiiNetClient,
} from "taiinet";
import {
  formatRelativeTime,
  type MicroblogSchema,
  type ProfilePayload,
  shortKey,
} from "@/lib/schema";
import { useAutoScroll } from "@/lib/useAutoScroll";

interface StageChatMessage {
  id: string;
  pubkey: string;
  displayName: string;
  role: StageRole;
  text: string;
  ts: number;
}

interface StageRoomPanelProps {
  client: TaiiNetClient<MicroblogSchema>;
  roomId: string;
  title: string;
  subtitle?: string;
  pubkey: string;
  displayName: string;
  canSpeak: boolean;
  /** Optional RBAC validator checking whether any remote pubkey is authorized to speak */
  canSpeakPeer?: (pubkey: string) => boolean;
  canVideo: boolean;
  allowAudience: boolean;
  isModerator: boolean;
  /** Automatically join immediately as audience (Tune In) or speaker (Go Live / Voice Channel) */
  autoJoinRole?: StageRole;
  defaultMaxChildren?: number;
  /** Render full-viewport standalone broadcast height */
  standalone?: boolean;
  profileMap: Map<string, MaterializedDoc<ProfilePayload>>;
  onPromoteSpeaker?: (targetPubkey: string, canSpeak: boolean) => void;
  onEndStage?: () => void;
  onClose?: () => void;
}

function StreamTile({
  stream,
  label,
  muted,
  volume,
  paused,
  fitMode,
  badge,
  isRelayed,
  featured,
}: {
  stream: MediaStream | null;
  label: string;
  muted: boolean;
  volume: number;
  paused: boolean;
  fitMode: "contain" | "cover";
  badge: string;
  isRelayed?: boolean;
  featured?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasVideo = Boolean(stream && stream.getVideoTracks().length > 0);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
  }, [stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted || paused;
    el.volume = Math.max(0, Math.min(1, volume));
    if (paused) {
      try {
        el.pause();
      } catch {}
    } else if (stream) {
      void el.play().catch(() => {});
    }
  }, [muted, volume, paused, stream]);

  return (
    <div
      data-keep-dark="true"
      className={`relative border border-zinc-800 bg-[#050507] overflow-hidden flex flex-col justify-between ${
        featured ? "w-full h-full min-h-[280px]" : "aspect-video"
      }`}
    >
      {stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted || paused}
          className={`w-full h-full ${
            fitMode === "cover" ? "object-cover" : "object-contain"
          } bg-black ${hasVideo ? "block" : "hidden"}`}
        />
      ) : null}

      {!hasVideo && (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6">
          <div className="h-16 w-16 border border-zinc-700 bg-zinc-900 flex items-center justify-center font-mono text-2xl font-semibold text-zinc-100">
            {(label[0] || "?").toUpperCase()}
          </div>
          <div className="text-center space-y-1">
            <div className="text-sm font-medium text-zinc-200">{label}</div>
            <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
              Live Audio / Standby
            </div>
          </div>
        </div>
      )}

      {paused && (
        <div
          data-testid="stage-paused-overlay"
          className="absolute inset-0 bg-black/75 flex items-center justify-center"
        >
          <div className="border border-zinc-700 bg-[#09090b] px-4 py-2 font-mono text-xs uppercase tracking-widest text-zinc-200">
            Stream Paused Locally
          </div>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-black/80 border-t border-zinc-800/80 px-3 py-1.5 font-mono text-[11px]">
        <span className="text-zinc-100 truncate">{label}</span>
        <span className="inline-flex items-center gap-1.5 shrink-0">
          {isRelayed && (
            <span className="border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-400">
              RELAYED
            </span>
          )}
          <span className="text-[10px] text-zinc-400">{badge}</span>
        </span>
      </div>
    </div>
  );
}

export function StageRoomPanel({
  client,
  roomId,
  title,
  subtitle,
  pubkey,
  displayName,
  canSpeak,
  canSpeakPeer,
  canVideo,
  allowAudience,
  isModerator,
  autoJoinRole,
  defaultMaxChildren = 3,
  standalone = true,
  profileMap,
  onPromoteSpeaker,
  onEndStage,
  onClose,
}: StageRoomPanelProps) {
  const engineRef = useRef<StageMediaEngine | null>(null);
  const stageCanvasRef = useRef<HTMLDivElement | null>(null);

  const [joined, setJoined] = useState(false);
  const [snapshot, setSnapshot] = useState<StageEngineSnapshot | null>(null);
  const [maxChildren, setMaxChildren] = useState(defaultMaxChildren);

  // Twitch-style broadcast playback & UI state
  const [paused, setPaused] = useState(false);
  const [outputMuted, setOutputMuted] = useState(false);
  const [outputVolume, setOutputVolume] = useState(0.9);
  const [fitMode, setFitMode] = useState<"contain" | "cover">("contain");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showChat, setShowChat] = useState(true);
  const [showTopologyDrawer, setShowTopologyDrawer] = useState(true);

  // Live Stage Chat state (ephemeral P2P chat synced across speakers + audience!)
  const [chatMessages, setChatMessages] = useState<StageChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const chatScroll = useAutoScroll(roomId, chatMessages.length);

  const startEngine = (asRole: StageRole) => {
    const effectiveRole: StageRole =
      asRole === "speaker" && !canSpeak
        ? "audience"
        : asRole === "audience" && !allowAudience && canSpeak
          ? "speaker"
          : asRole;
    if (effectiveRole === "audience" && !allowAudience && !canSpeak) return;

    engineRef.current?.leave();
    const engine = new StageMediaEngine({
      roomId,
      mesh: client.getMesh(),
      pubkey,
      displayName,
      role: effectiveRole,
      maxChildren,
      canSpeak: canSpeakPeer,
      onStateChange: (snap) => setSnapshot(snap),
    });
    engineRef.current = engine;
    setSnapshot(engine.getSnapshot());
    setJoined(true);
  };

  // Auto-join immediately when `autoJoinRole` is specified (e.g. Tune In -> audience, Go Live -> speaker)
  useEffect(() => {
    if (autoJoinRole) {
      startEngine(autoJoinRole);
    }
    return () => {
      engineRef.current?.leave();
      engineRef.current = null;
    };
  }, [roomId, autoJoinRole]);

  // Keep dynamic role enforcement synced when moderator promotes/demotes us
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !joined) return;
    if (!canSpeak && engine.getSnapshot().role === "speaker") {
      engine.setRole("audience");
    }
  }, [canSpeak, joined]);

  // Subscribe to Live Stage Chat ephemeral topic
  useEffect(() => {
    const chatTopic = `eph:stage-chat:${roomId}`;
    client.getMesh().subscribe([chatTopic]);
    const unsub = client.onEphemeral(chatTopic, (msg) => {
      const p = msg.payload as {
        text?: string;
        displayName?: string;
        role?: StageRole;
      } | null;
      if (!p || typeof p.text !== "string" || !p.text.trim()) return;
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [
          ...prev.slice(-200),
          {
            id: msg.id,
            pubkey: msg.pubkey,
            displayName: p.displayName || `Peer ${shortKey(msg.pubkey)}`,
            role: p.role === "speaker" ? "speaker" : "audience",
            text: p.text!,
            ts: msg.ts,
          },
        ];
      });
    });

    return () => {
      unsub();
      client.getMesh().unsubscribe([chatTopic]);
    };
  }, [client, roomId]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const handleToggleFullscreen = async () => {
    const el = stageCanvasRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

  const handleLeave = () => {
    engineRef.current?.leave();
    engineRef.current = null;
    setJoined(false);
    setSnapshot(null);
    if (onClose) onClose();
  };

  const handleSendStageChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text) return;
    const role: StageRole = snapshot?.role ?? (canSpeak ? "speaker" : "audience");
    const localMsg: StageChatMessage = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      pubkey,
      displayName,
      role,
      text,
      ts: Date.now(),
    };
    setChatMessages((prev) => [...prev.slice(-200), localMsg]);
    setChatDraft("");
    client.publishEphemeral(`eph:stage-chat:${roomId}`, {
      text,
      displayName,
      role,
    });
    chatScroll.scrollToBottom("smooth");
  };

  const nameFor = (pk: string, fallback?: string) =>
    profileMap.get(pk)?.displayName || fallback || `Peer ${shortKey(pk)}`;

  const speakers = (snapshot?.participants ?? []).filter(
    (p) => p.role === "speaker",
  );
  const audience = (snapshot?.participants ?? []).filter(
    (p) => p.role === "audience",
  );

  // Build visible stream tiles (local speaker + remote streams)
  const activeTiles: {
    key: string;
    stream: MediaStream | null;
    label: string;
    muted: boolean;
    badge: string;
    isRelayed?: boolean;
  }[] = [];

  if (snapshot?.role === "speaker") {
    activeTiles.push({
      key: `local-${snapshot.localPeerId}`,
      stream: snapshot.localStream,
      label: `${displayName} (You)`,
      muted: true,
      badge: `TIER 0 · ${snapshot.micOn ? "MIC" : "MUTED"}${snapshot.camOn ? " · CAM" : ""}${snapshot.screenOn ? " · SCR" : ""}`,
    });
  }
  for (const rs of snapshot?.remoteStreams ?? []) {
    const tier = snapshot?.topology.tierByPeer[rs.peerId] ?? 0;
    activeTiles.push({
      key: rs.peerId,
      stream: rs.stream,
      label: nameFor(rs.pubkey),
      muted: outputMuted,
      badge: `TIER ${tier}`,
      isRelayed: rs.isRelayed,
    });
  }

  return (
    <div
      data-testid="stage-room-panel"
      className={`${
        standalone ? "h-[calc(100vh-3.5rem)]" : "h-full"
      } w-full flex overflow-hidden bg-[#09090b]`}
    >
      {/* LEFT: FULL-HEIGHT BROADCAST STAGE / MEETING CANVAS */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Stage Header Bar */}
        <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 bg-[#0b0b0e] px-4 py-2.5">
          <div className="flex items-center gap-3 min-w-0">
            {onClose && (
              <button
                type="button"
                data-testid="btn-stage-back"
                onClick={handleLeave}
                className="inline-flex items-center gap-1 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-600 hover:text-zinc-100 shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Stages
              </button>
            )}
            <span className="inline-flex items-center gap-1.5 border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 shrink-0">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              LIVE
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100 truncate">
                {title}
              </h2>
              {subtitle && (
                <p className="font-mono text-[10px] text-zinc-500 truncate">
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden md:inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[10px] text-zinc-300">
              <Users className="h-3 w-3 text-emerald-400" />
              {speakers.length} speaking · {audience.length} watching
            </span>

            <button
              type="button"
              data-testid="btn-toggle-topology"
              onClick={() => setShowTopologyDrawer((v) => !v)}
              className={`inline-flex items-center gap-1 border px-2.5 py-1 font-mono text-[10px] transition ${
                showTopologyDrawer
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-zinc-800 bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Network className="h-3 w-3" /> Mesh Tree
            </button>

            <button
              type="button"
              data-testid="btn-toggle-stage-chat"
              onClick={() => setShowChat((v) => !v)}
              className={`inline-flex items-center gap-1 border px-2.5 py-1 font-mono text-[10px] transition ${
                showChat
                  ? "border-zinc-600 bg-zinc-900 text-zinc-100"
                  : "border-zinc-800 bg-[#09090b] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <MessageSquare className="h-3 w-3" /> Chat
            </button>

            {onEndStage && isModerator && (
              <button
                type="button"
                data-testid="btn-end-stage"
                onClick={() => {
                  engineRef.current?.leave();
                  engineRef.current = null;
                  onEndStage();
                }}
                className="border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-mono text-[10px] text-rose-300 hover:bg-rose-500/20"
              >
                End Stage
              </button>
            )}
          </div>
        </header>

        {/* Manual Join Fallback (only shown if autoJoinRole was not provided) */}
        {!joined ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-5">
            <div className="max-w-md space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                WebRTC Broadcast &amp; Voice Room
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Join as a Speaker to broadcast audio, webcam, or screen share —
                or tune in as Audience to receive and daisy-chain rebroadcast
                the stream peer-to-peer.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {allowAudience && (
                <button
                  type="button"
                  data-testid="btn-join-audience"
                  onClick={() => startEngine("audience")}
                  className="inline-flex items-center gap-2 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white"
                >
                  <Headphones className="h-3.5 w-3.5" /> Tune In (Audience)
                </button>
              )}
              {canSpeak && (
                <button
                  type="button"
                  data-testid="btn-join-speaker"
                  onClick={() => startEngine("speaker")}
                  className="inline-flex items-center gap-2 border border-zinc-700 bg-zinc-900 px-4 py-2 font-mono text-xs text-zinc-200 hover:border-zinc-500"
                >
                  <Mic className="h-3.5 w-3.5 text-emerald-400" /> Join as
                  Speaker
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* MAIN VIDEO / SPEAKER CANVAS (Supports Fullscreen!) */}
            <div
              ref={stageCanvasRef}
              data-keep-dark="true"
              className="relative flex-1 min-h-0 bg-black flex flex-col overflow-hidden"
            >
              <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col">
                {activeTiles.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center border border-dashed border-zinc-800 bg-[#050507] p-8 text-center space-y-3">
                    <Radio className="h-8 w-8 text-emerald-400" />
                    <div className="space-y-1">
                      <div className="text-sm font-semibold text-zinc-100">
                        Tuned in as Audience (Tier{" "}
                        {snapshot?.topology.tierByPeer[
                          snapshot.localPeerId
                        ] ?? "—"}
                        )
                      </div>
                      <p className="font-mono text-xs text-zinc-500 max-w-md">
                        Connected to the P2P broadcast mesh. Waiting for a
                        speaker to enable their mic, webcam, or screen share…
                      </p>
                    </div>
                    {canSpeak && (
                      <button
                        type="button"
                        data-testid="btn-switch-speaker"
                        onClick={() => engineRef.current?.setRole("speaker")}
                        className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
                      >
                        <Mic className="h-3.5 w-3.5" /> Step Up to Speak
                      </button>
                    )}
                  </div>
                ) : activeTiles.length === 1 ? (
                  /* Twitch-Style Full-Bleed Featured Broadcaster */
                  <div className="flex-1 min-h-0">
                    <StreamTile
                      stream={activeTiles[0]!.stream}
                      label={activeTiles[0]!.label}
                      muted={activeTiles[0]!.muted}
                      volume={outputVolume}
                      paused={paused}
                      fitMode={fitMode}
                      badge={activeTiles[0]!.badge}
                      isRelayed={activeTiles[0]!.isRelayed}
                      featured={true}
                    />
                  </div>
                ) : (
                  /* Multi-Speaker Meeting / Call Grid */
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 my-auto">
                    {activeTiles.map((tile) => (
                      <StreamTile
                        key={tile.key}
                        stream={tile.stream}
                        label={tile.label}
                        muted={tile.muted}
                        volume={outputVolume}
                        paused={paused}
                        fitMode={fitMode}
                        badge={tile.badge}
                        isRelayed={tile.isRelayed}
                      />
                    ))}
                  </div>
                )}
              </div>

              {snapshot?.mediaError && (
                <div className="shrink-0 border-t border-amber-500/40 bg-amber-500/15 px-4 py-1.5 font-mono text-[11px] text-amber-200">
                  {snapshot.mediaError}
                </div>
              )}

              {/* STREAM SETTINGS POPOVER */}
              {showSettingsMenu && (
                <div
                  data-testid="stage-settings-popover"
                  className="absolute bottom-14 right-4 z-20 w-72 border border-zinc-700 bg-[#0e0e11] p-4 space-y-3 shadow-2xl"
                >
                  <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                    <span className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                      Stream &amp; Mesh Settings
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSettingsMenu(false)}
                      className="text-zinc-500 hover:text-zinc-200 font-mono text-xs"
                    >
                      ×
                    </button>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-zinc-400">
                      Video Scaling
                    </span>
                    <select
                      data-testid="select-video-fit"
                      value={fitMode}
                      onChange={(e) =>
                        setFitMode(e.target.value as "contain" | "cover")
                      }
                      className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-200"
                    >
                      <option value="contain">Fit (Show Full Screen Share)</option>
                      <option value="cover">Fill (Crop to Frame)</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase text-zinc-400">
                      Rebroadcast Uplink Slots (Tier Priority)
                    </span>
                    <select
                      data-testid="select-rebroadcast-slots"
                      value={maxChildren}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setMaxChildren(n);
                        engineRef.current?.setMaxChildren(n);
                      }}
                      className="w-full border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-200"
                    >
                      <option value={0}>0 peers (Leaf viewer only)</option>
                      <option value={2}>2 peers</option>
                      <option value={3}>3 peers (Recommended)</option>
                      <option value={4}>4 peers (High uplink)</option>
                    </select>
                  </label>

                  <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500 pt-1 border-t border-zinc-800">
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <ShieldCheck className="h-3 w-3" /> P2P WebRTC
                    </span>
                    <span>
                      Tier{" "}
                      {snapshot?.topology.tierByPeer[snapshot.localPeerId] ?? 0}
                    </span>
                  </div>
                </div>
              )}

              {/* BOTTOM TWITCH-STYLE PLAYER + MEETING CONTROL BAR */}
              <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 bg-[#0b0b0e] px-3 py-2">
                {/* Left: Playback Controls (Pause, Audio Mute, Volume Slider) */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="btn-stage-pause"
                    onClick={() => setPaused((p) => !p)}
                    className="inline-flex items-center gap-1 border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 hover:border-zinc-600"
                    title={paused ? "Resume stream" : "Pause stream"}
                  >
                    {paused ? (
                      <Play className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Pause className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden sm:inline">
                      {paused ? "Resume" : "Pause"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="btn-stage-mute-output"
                    onClick={() => setOutputMuted((m) => !m)}
                    className="border border-zinc-800 bg-[#09090b] p-1.5 text-zinc-300 hover:border-zinc-600"
                    title={outputMuted ? "Unmute stream audio" : "Mute stream audio"}
                  >
                    {outputMuted || outputVolume === 0 ? (
                      <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                  </button>

                  <input
                    data-testid="slider-stage-volume"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={outputMuted ? 0 : outputVolume}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setOutputVolume(v);
                      if (v > 0 && outputMuted) setOutputMuted(false);
                    }}
                    className="w-20 accent-emerald-400 cursor-pointer"
                    title="Stream volume"
                  />
                </div>

                {/* Center: Speaker / Audience Meeting Controls */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {snapshot?.role === "speaker" ? (
                    <>
                      <button
                        type="button"
                        data-testid="btn-toggle-mic"
                        onClick={() => void engineRef.current?.toggleMic()}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] border transition ${
                          snapshot.micOn
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                        }`}
                      >
                        {snapshot.micOn ? (
                          <Mic className="h-3.5 w-3.5" />
                        ) : (
                          <MicOff className="h-3.5 w-3.5" />
                        )}
                        {snapshot.micOn ? "Mic On" : "Mic"}
                      </button>

                      {canVideo && (
                        <>
                          <button
                            type="button"
                            data-testid="btn-toggle-cam"
                            onClick={() =>
                              void engineRef.current?.toggleCamera()
                            }
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] border transition ${
                              snapshot.camOn
                                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                                : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                            }`}
                          >
                            {snapshot.camOn ? (
                              <Video className="h-3.5 w-3.5" />
                            ) : (
                              <VideoOff className="h-3.5 w-3.5" />
                            )}
                            {snapshot.camOn ? "Cam On" : "Webcam"}
                          </button>

                          <button
                            type="button"
                            data-testid="btn-toggle-screen"
                            onClick={() =>
                              void engineRef.current?.toggleScreenShare()
                            }
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] border transition ${
                              snapshot.screenOn
                                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                                : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                            }`}
                          >
                            {snapshot.screenOn ? (
                              <Monitor className="h-3.5 w-3.5" />
                            ) : (
                              <MonitorOff className="h-3.5 w-3.5" />
                            )}
                            {snapshot.screenOn ? "Sharing" : "Screen"}
                          </button>
                        </>
                      )}

                      {allowAudience && (
                        <button
                          type="button"
                          onClick={() => engineRef.current?.setRole("audience")}
                          className="inline-flex items-center gap-1 border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 font-mono text-[10px] text-zinc-400 hover:text-zinc-200"
                        >
                          <Headphones className="h-3 w-3" /> Audience
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid="btn-raise-hand"
                        onClick={() =>
                          engineRef.current?.setHandRaised(
                            !snapshot?.handRaised,
                          )
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] border transition ${
                          snapshot?.handRaised
                            ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                            : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                        }`}
                      >
                        <Hand className="h-3.5 w-3.5" />
                        {snapshot?.handRaised ? "Hand Raised" : "Raise Hand"}
                      </button>
                      {canSpeak && (
                        <button
                          type="button"
                          data-testid="btn-switch-speaker"
                          onClick={() => engineRef.current?.setRole("speaker")}
                          className="inline-flex items-center gap-1.5 bg-zinc-100 px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-950 hover:bg-white"
                        >
                          <Mic className="h-3.5 w-3.5" /> Step Up to Speak
                        </button>
                      )}
                    </>
                  )}
                </div>

                {/* Right: Settings, Fullscreen, Leave */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="btn-stage-settings"
                    onClick={() => setShowSettingsMenu((v) => !v)}
                    className={`border p-1.5 transition ${
                      showSettingsMenu
                        ? "border-emerald-400 bg-emerald-500/15 text-emerald-300"
                        : "border-zinc-800 bg-[#09090b] text-zinc-300 hover:border-zinc-600"
                    }`}
                    title="Stream & Mesh Settings"
                  >
                    <Settings className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    data-testid="btn-stage-fullscreen"
                    onClick={() => void handleToggleFullscreen()}
                    className="border border-zinc-800 bg-[#09090b] p-1.5 text-zinc-300 hover:border-zinc-600"
                    title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  >
                    {isFullscreen ? (
                      <Minimize2 className="h-3.5 w-3.5" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="btn-leave-stage"
                    onClick={handleLeave}
                    className="inline-flex items-center gap-1 border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-mono text-[11px] text-rose-300 hover:bg-rose-500/20"
                  >
                    <PhoneOff className="h-3.5 w-3.5" /> Leave
                  </button>
                </div>
              </div>
            </div>

            {/* COLLAPSIBLE BOTTOM MESH TREE & STAGE ROSTER DRAWER */}
            {showTopologyDrawer && (
              <div className="shrink-0 max-h-44 overflow-y-auto border-t border-zinc-800 bg-[#0b0b0e] p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div
                  data-testid="stage-roster"
                  className="border border-zinc-800 bg-[#09090b] p-2.5 space-y-1.5"
                >
                  <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                    Participants ({snapshot?.participants.length ?? 0})
                  </div>
                  <div className="space-y-1">
                    {(snapshot?.participants ?? []).map((p) => (
                      <div
                        key={p.peerId}
                        className="flex items-center justify-between gap-2 bg-[#0e0e11] border border-zinc-800/80 px-2.5 py-1 text-[11px]"
                      >
                        <span className="truncate text-zinc-200">
                          <span
                            className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${
                              p.role === "speaker"
                                ? "bg-emerald-400"
                                : "bg-zinc-500"
                            }`}
                          />
                          {nameFor(p.pubkey, p.displayName)}
                          {p.peerId === snapshot?.localPeerId ? " (you)" : ""}
                          {p.handRaised ? " ✋" : ""}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono text-[9px] text-zinc-500 uppercase">
                            {p.role}
                          </span>
                          {isModerator &&
                            onPromoteSpeaker &&
                            p.pubkey !== pubkey && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPromoteSpeaker(
                                    p.pubkey,
                                    p.role !== "speaker",
                                  )
                                }
                                className="inline-flex items-center gap-0.5 border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300"
                              >
                                {p.role === "speaker" ? (
                                  <>
                                    <UserMinus className="h-2.5 w-2.5" /> Demote
                                  </>
                                ) : (
                                  <>
                                    <UserPlus className="h-2.5 w-2.5 text-emerald-400" />{" "}
                                    Speak
                                  </>
                                )}
                              </button>
                            )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div
                  data-testid="stage-topology-panel"
                  className="border border-zinc-800 bg-[#09090b] p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                    <span>Daisy-Chain Rebroadcast Tree</span>
                    <span className="text-emerald-400">
                      Your Tier:{" "}
                      {snapshot
                        ? (snapshot.topology.tierByPeer[snapshot.localPeerId] ??
                          0)
                        : 0}
                    </span>
                  </div>
                  <div className="space-y-1 font-mono text-[10px]">
                    {snapshot &&
                      Object.entries(snapshot.topology.tierByPeer)
                        .sort((a, b) => a[1] - b[1])
                        .map(([pid, tier]) => {
                          const p = snapshot.participants.find(
                            (x) => x.peerId === pid,
                          );
                          const parent = snapshot.topology.parentByPeer[pid];
                          const kids =
                            snapshot.topology.childrenByPeer[pid] ?? [];
                          return (
                            <div
                              key={pid}
                              className="flex items-center justify-between bg-[#0e0e11] border border-zinc-800/80 px-2.5 py-1"
                            >
                              <span className="text-zinc-300 truncate">
                                {"─".repeat(Math.min(tier, 4))} T{tier}{" "}
                                {p
                                  ? nameFor(p.pubkey, p.displayName)
                                  : pid.slice(0, 8)}
                              </span>
                              <span className="text-zinc-500 shrink-0">
                                {parent
                                  ? `← ${parent.slice(0, 8)}`
                                  : "ORIGIN"}{" "}
                                · {kids.length}↓
                              </span>
                            </div>
                          );
                        })}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* RIGHT: TWITCH-STYLE LIVE STAGE CHAT */}
      {showChat && (
        <aside
          data-testid="stage-chat-panel"
          className="w-80 xl:w-96 shrink-0 h-full border-l border-zinc-800 bg-[#0b0b0e] flex flex-col overflow-hidden"
        >
          <div className="shrink-0 flex items-center justify-between border-b border-zinc-800 px-4 py-3">
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-zinc-200">
              <MessageSquare className="h-3.5 w-3.5 text-emerald-400" />
              Live Stage Chat
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              P2P EPHEMERAL
            </span>
          </div>

          <div
            ref={chatScroll.containerRef}
            onScroll={chatScroll.onScroll}
            data-testid="stage-chat-list"
            className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2"
          >
            {chatMessages.length === 0 ? (
              <div className="h-full flex items-center justify-center p-6 text-center font-mono text-[11px] text-zinc-500">
                Welcome to the live stage chat. Messages flow directly between
                speakers and audience over the TaiiNet mesh.
              </div>
            ) : (
              chatMessages.map((m) => (
                <div
                  key={m.id}
                  data-testid="stage-chat-message"
                  className="text-xs leading-relaxed break-words"
                >
                  <span className="font-mono text-[10px] text-zinc-600 mr-1.5">
                    {formatRelativeTime(m.ts)}
                  </span>
                  {m.role === "speaker" && (
                    <span className="border border-emerald-500/30 bg-emerald-500/10 px-1 py-0.5 font-mono text-[9px] text-emerald-400 mr-1.5">
                      SPK
                    </span>
                  )}
                  <span className="font-semibold text-zinc-100 mr-1.5">
                    {m.displayName}:
                  </span>
                  <span className="text-zinc-300">{m.text}</span>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleSendStageChat}
            className="shrink-0 border-t border-zinc-800 p-2.5 flex gap-1.5 bg-[#09090b]"
          >
            <input
              data-testid="input-stage-chat"
              type="text"
              placeholder="Send a message to stage chat..."
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              className="flex-1 border border-zinc-800 bg-[#0e0e11] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
            <button
              type="submit"
              data-testid="btn-send-stage-chat"
              disabled={!chatDraft.trim()}
              className="bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </aside>
      )}
    </div>
  );
}
