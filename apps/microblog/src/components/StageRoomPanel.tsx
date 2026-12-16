"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Hand,
  Headphones,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Network,
  PhoneOff,
  Radio,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import {
  type MaterializedDoc,
  type StageEngineSnapshot,
  StageMediaEngine,
  type StageRole,
  type TaiiNetClient,
} from "taiinet";
import {
  type MicroblogSchema,
  type ProfilePayload,
  shortKey,
} from "@/lib/schema";

interface StageRoomPanelProps {
  client: TaiiNetClient<MicroblogSchema>;
  roomId: string;
  title: string;
  subtitle?: string;
  pubkey: string;
  displayName: string;
  canSpeak: boolean;
  canVideo: boolean;
  allowAudience: boolean;
  isModerator: boolean;
  profileMap: Map<string, MaterializedDoc<ProfilePayload>>;
  onPromoteSpeaker?: (targetPubkey: string, canSpeak: boolean) => void;
  onEndStage?: () => void;
  onClose?: () => void;
}

function StreamTile({
  stream,
  label,
  muted,
  badge,
  isRelayed,
}: {
  stream: MediaStream | null;
  label: string;
  muted: boolean;
  badge: string;
  isRelayed?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasVideo = Boolean(stream && stream.getVideoTracks().length > 0);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
  }, [stream]);

  return (
    <div className="relative border border-zinc-800 bg-[#09090b] overflow-hidden aspect-video flex flex-col justify-between">
      {stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted}
          className={`w-full h-full object-cover ${hasVideo ? "block" : "hidden"}`}
        />
      ) : null}

      {!hasVideo && (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 p-4">
          <div className="h-12 w-12 border border-zinc-700 bg-zinc-900 flex items-center justify-center font-mono text-lg font-semibold text-zinc-200">
            {(label[0] || "?").toUpperCase()}
          </div>
          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            Audio / Standby
          </span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-black/80 border-t border-zinc-800/80 px-2.5 py-1.5 font-mono text-[11px]">
        <span className="text-zinc-200 truncate">{label}</span>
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
  canVideo,
  allowAudience,
  isModerator,
  profileMap,
  onPromoteSpeaker,
  onEndStage,
  onClose,
}: StageRoomPanelProps) {
  const engineRef = useRef<StageMediaEngine | null>(null);
  const [joined, setJoined] = useState(false);
  const [snapshot, setSnapshot] = useState<StageEngineSnapshot | null>(null);
  const [maxChildren, setMaxChildren] = useState(3);

  // Sync dynamic role updates when moderator promotes/demotes us
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !joined) return;
    if (!canSpeak && engine.getSnapshot().role === "speaker") {
      engine.setRole("audience");
    }
  }, [canSpeak, joined]);

  useEffect(() => {
    return () => {
      engineRef.current?.leave();
      engineRef.current = null;
    };
  }, [roomId]);

  const handleJoin = (asRole: StageRole) => {
    if (asRole === "speaker" && !canSpeak) return;
    if (asRole === "audience" && !allowAudience && !canSpeak) return;
    engineRef.current?.leave();
    const engine = new StageMediaEngine({
      roomId,
      mesh: client.getMesh(),
      pubkey,
      displayName,
      role: asRole,
      maxChildren,
      onStateChange: (snap) => setSnapshot(snap),
    });
    engineRef.current = engine;
    setSnapshot(engine.getSnapshot());
    setJoined(true);
  };

  const handleLeave = () => {
    engineRef.current?.leave();
    engineRef.current = null;
    setJoined(false);
    setSnapshot(null);
  };

  const nameFor = (pk: string, fallback?: string) =>
    profileMap.get(pk)?.displayName || fallback || `Peer ${shortKey(pk)}`;

  const speakers = (snapshot?.participants ?? []).filter(
    (p) => p.role === "speaker",
  );
  const audience = (snapshot?.participants ?? []).filter(
    (p) => p.role === "audience",
  );

  return (
    <div
      data-testid="stage-room-panel"
      className="border border-zinc-800 bg-[#0e0e11] flex flex-col"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Radio
            className={`h-4 w-4 shrink-0 ${
              joined ? "text-emerald-400" : "text-zinc-400"
            }`}
          />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-100 truncate">
              {title}
            </h2>
            <p className="font-mono text-[11px] text-zinc-500 truncate">
              {subtitle ??
                "WebRTC P2P Voice, Webcam, Screen Share & Daisy-Chained Audience Rebroadcast"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 border border-zinc-800 bg-[#09090b] px-2.5 py-1 font-mono text-[10px] text-emerald-400">
            <ShieldCheck className="h-3 w-3" />
            ZERO SERVER MEDIA BANDWIDTH
          </span>
          {onEndStage && isModerator && (
            <button
              type="button"
              data-testid="btn-end-stage"
              onClick={() => {
                handleLeave();
                onEndStage();
              }}
              className="border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-mono text-[11px] text-rose-300 hover:bg-rose-500/20 transition"
            >
              End Stage
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={() => {
                handleLeave();
                onClose();
              }}
              className="border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Not Joined Landing View */}
      {!joined ? (
        <div className="p-8 text-center space-y-5">
          <div className="mx-auto max-w-lg space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
              WebRTC Mesh Broadcast Room
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Speakers mesh directly for voice, webcam, and screen sharing.
              {allowAudience
                ? " Audience viewers automatically join the self-healing daisy-chain tree and rebroadcast streams downstream based on their uplink capacity."
                : " Audience mode is disabled on this channel — only permitted speakers can join."}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            {canSpeak && (
              <button
                type="button"
                data-testid="btn-join-speaker"
                onClick={() => handleJoin("speaker")}
                className="inline-flex items-center gap-2 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition"
              >
                <Mic className="h-3.5 w-3.5" />
                Join as Speaker
              </button>
            )}
            {allowAudience && (
              <button
                type="button"
                data-testid="btn-join-audience"
                onClick={() => handleJoin("audience")}
                className="inline-flex items-center gap-2 border border-zinc-700 bg-zinc-900 px-4 py-2 font-mono text-xs text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 transition"
              >
                <Headphones className="h-3.5 w-3.5 text-emerald-400" />
                Join as Audience (Rebroadcast)
              </button>
            )}
            {!canSpeak && !allowAudience && (
              <div className="border border-amber-500/30 bg-amber-500/10 px-4 py-2 font-mono text-xs text-amber-300">
                You do not have SPEAK permission and audience mode is disabled.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="p-5 space-y-5">
          {/* Media Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border border-zinc-800 bg-[#09090b] p-3">
            <div className="flex flex-wrap items-center gap-2">
              {snapshot?.role === "speaker" ? (
                <>
                  <button
                    type="button"
                    data-testid="btn-toggle-mic"
                    onClick={() => void engineRef.current?.toggleMic()}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs border transition ${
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
                    {snapshot.micOn ? "Mic On" : "Mic Off"}
                  </button>

                  {canVideo && (
                    <>
                      <button
                        type="button"
                        data-testid="btn-toggle-cam"
                        onClick={() => void engineRef.current?.toggleCamera()}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs border transition ${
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
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs border transition ${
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
                        {snapshot.screenOn ? "Sharing Screen" : "Share Screen"}
                      </button>
                    </>
                  )}

                  {allowAudience && (
                    <button
                      type="button"
                      onClick={() => engineRef.current?.setRole("audience")}
                      className="inline-flex items-center gap-1.5 border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      <Headphones className="h-3 w-3" /> Move to Audience
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="btn-raise-hand"
                    onClick={() =>
                      engineRef.current?.setHandRaised(!snapshot?.handRaised)
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs border transition ${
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
                      className="inline-flex items-center gap-1.5 bg-zinc-100 px-3 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white"
                    >
                      <Mic className="h-3.5 w-3.5" /> Step Up to Speak
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
                <span>Rebroadcast slots:</span>
                <select
                  data-testid="select-rebroadcast-slots"
                  value={maxChildren}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setMaxChildren(n);
                    engineRef.current?.setMaxChildren(n);
                  }}
                  className="border border-zinc-800 bg-[#0e0e11] px-2 py-1 font-mono text-[11px] text-zinc-200"
                >
                  <option value={0}>0 (Leaf only)</option>
                  <option value={2}>2 peers</option>
                  <option value={3}>3 peers</option>
                  <option value={4}>4 peers (High uplink)</option>
                </select>
              </label>

              <button
                type="button"
                data-testid="btn-leave-stage"
                onClick={handleLeave}
                className="inline-flex items-center gap-1.5 border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-mono text-xs text-rose-300 hover:bg-rose-500/20 transition"
              >
                <PhoneOff className="h-3.5 w-3.5" /> Leave
              </button>
            </div>
          </div>

          {snapshot?.mediaError && (
            <div className="border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-mono text-xs text-amber-200">
              {snapshot.mediaError}
            </div>
          )}

          {/* Video / Audio Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {snapshot?.role === "speaker" && (
              <StreamTile
                stream={snapshot.localStream}
                label={`${displayName} (You)`}
                muted={true}
                badge={`TIER 0 · ${snapshot.micOn ? "MIC" : "MUTED"}${snapshot.camOn ? " · CAM" : ""}${snapshot.screenOn ? " · SCR" : ""}`}
              />
            )}
            {(snapshot?.remoteStreams ?? []).map((rs) => {
              const tier = snapshot?.topology.tierByPeer[rs.peerId] ?? 0;
              return (
                <StreamTile
                  key={rs.peerId}
                  stream={rs.stream}
                  label={nameFor(rs.pubkey)}
                  muted={false}
                  badge={`TIER ${tier}`}
                  isRelayed={rs.isRelayed}
                />
              );
            })}
            {snapshot?.role === "audience" &&
              (snapshot.remoteStreams ?? []).length === 0 && (
                <div className="sm:col-span-2 lg:col-span-3 border border-dashed border-zinc-800 bg-[#09090b] p-8 text-center font-mono text-xs text-zinc-500">
                  Connected as Audience (Tier{" "}
                  {snapshot.topology.tierByPeer[snapshot.localPeerId] ?? "—"}).
                  Waiting for a Speaker to enable Mic, Webcam, or Screen Share…
                </div>
              )}
          </div>

          {/* Live Roster & Daisy-Chain Rebroadcast Topology */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Speakers & Audience Roster */}
            <div className="border border-zinc-800 bg-[#09090b] p-4 space-y-3">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-emerald-400" />
                  Stage Roster ({snapshot?.participants.length ?? 0})
                </span>
                <span>
                  {speakers.length} speakers · {audience.length} audience
                </span>
              </div>

              <div className="space-y-1.5" data-testid="stage-roster">
                {(snapshot?.participants ?? []).map((p) => {
                  const tier = snapshot?.topology.tierByPeer[p.peerId] ?? 0;
                  const kids =
                    snapshot?.topology.childrenByPeer[p.peerId]?.length ?? 0;
                  return (
                    <div
                      key={p.peerId}
                      className="flex items-center justify-between gap-2 border border-zinc-800/80 bg-[#0e0e11] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              p.role === "speaker"
                                ? "bg-emerald-400"
                                : "bg-zinc-500"
                            }`}
                          />
                          <span className="text-zinc-200 font-medium truncate">
                            {nameFor(p.pubkey, p.displayName)}
                            {p.peerId === snapshot?.localPeerId ? " (you)" : ""}
                          </span>
                          {p.handRaised && (
                            <span className="border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                              HAND RAISED
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500 pl-3.5">
                          {p.role.toUpperCase()} · Tier {tier} · rebroadcasting
                          to {kids}/{p.maxChildren}
                        </div>
                      </div>

                      {isModerator &&
                        onPromoteSpeaker &&
                        p.pubkey !== pubkey && (
                          <button
                            type="button"
                            onClick={() =>
                              onPromoteSpeaker(p.pubkey, p.role !== "speaker")
                            }
                            className="inline-flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-300 hover:border-zinc-500 shrink-0"
                          >
                            {p.role === "speaker" ? (
                              <>
                                <UserMinus className="h-3 w-3" /> Audience
                              </>
                            ) : (
                              <>
                                <UserPlus className="h-3 w-3 text-emerald-400" />{" "}
                                Invite Speaker
                              </>
                            )}
                          </button>
                        )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Daisy-Chain Distribution Topology */}
            <div
              data-testid="stage-topology-panel"
              className="border border-zinc-800 bg-[#09090b] p-4 space-y-3"
            >
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <Network className="h-3.5 w-3.5 text-emerald-400" />
                  Daisy-Chain Rebroadcast Tree
                </span>
                <span>
                  Your Tier:{" "}
                  {snapshot
                    ? (snapshot.topology.tierByPeer[snapshot.localPeerId] ?? 0)
                    : 0}
                </span>
              </div>

              <div className="space-y-1.5 font-mono text-[11px]">
                {snapshot &&
                  Object.entries(snapshot.topology.tierByPeer)
                    .sort((a, b) => a[1] - b[1])
                    .map(([pid, tier]) => {
                      const p = snapshot.participants.find(
                        (x) => x.peerId === pid,
                      );
                      const parent = snapshot.topology.parentByPeer[pid];
                      const kids = snapshot.topology.childrenByPeer[pid] ?? [];
                      return (
                        <div
                          key={pid}
                          className="flex items-center justify-between border border-zinc-800/80 bg-[#0e0e11] px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="text-zinc-300 truncate">
                            {"─".repeat(Math.min(tier, 4))} T{tier}{" "}
                            {p ? nameFor(p.pubkey, p.displayName) : pid.slice(0, 8)}
                          </span>
                          <span className="text-[10px] text-zinc-500 shrink-0">
                            {parent ? `← ${parent.slice(0, 8)}` : "ORIGIN"} ·{" "}
                            {kids.length}↓
                          </span>
                        </div>
                      );
                    })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
