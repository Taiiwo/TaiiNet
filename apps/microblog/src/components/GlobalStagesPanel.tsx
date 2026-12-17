"use client";

import React, { useMemo, useState } from "react";
import { Globe, Lock, Plus, Radio, Users } from "lucide-react";
import {
  type MaterializedDoc,
  randomLocalId,
  type StageRole,
  type TaiiNetClient,
} from "taiinet";
import { StageRoomPanel } from "@/components/StageRoomPanel";
import {
  type FollowPayload,
  type MicroblogSchema,
  normalizeHandle,
  type ProfilePayload,
  shortKey,
  type StageAccessScope,
  type StageAnnouncementPayload,
} from "@/lib/schema";

interface GlobalStagesPanelProps {
  client: TaiiNetClient<MicroblogSchema>;
  pubkey: string;
  displayName: string;
  stages: MaterializedDoc<StageAnnouncementPayload>[];
  follows: MaterializedDoc<FollowPayload>[];
  profileMap: Map<string, MaterializedDoc<ProfilePayload>>;
  handleOwnerMap: Map<string, string>;
  defaultRebroadcastSlots?: number;
}

export function GlobalStagesPanel({
  client,
  pubkey,
  displayName,
  stages,
  follows,
  profileMap,
  handleOwnerMap,
  defaultRebroadcastSlots = 3,
}: GlobalStagesPanelProps) {
  const [activeStageSelection, setActiveStageSelection] = useState<{
    stageId: string;
    initialRole: StageRole;
  } | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [access, setAccess] = useState<StageAccessScope>("public");
  const [inviteHandlesInput, setInviteHandlesInput] = useState("");
  const [allowAudience, setAllowAudience] = useState(true);
  const [creating, setCreating] = useState(false);

  const myFollowingSet = useMemo(
    () =>
      new Set(
        follows.filter((f) => f.pubkey === pubkey).map((f) => f.targetPubkey),
      ),
    [follows, pubkey],
  );

  const canAccessStage = (stage: MaterializedDoc<StageAnnouncementPayload>) => {
    if (stage.hostPubkey === pubkey) return true;
    if (stage.speakerPubkeys?.includes(pubkey)) return true;
    if (stage.invitedPubkeys?.includes(pubkey)) return true;
    if (stage.access === "public") return true;
    if (stage.access === "followers") {
      return myFollowingSet.has(stage.hostPubkey);
    }
    if (stage.access === "following") {
      return follows.some(
        (f) => f.pubkey === stage.hostPubkey && f.targetPubkey === pubkey,
      );
    }
    return false;
  };

  const liveGlobalStages = useMemo(
    () =>
      stages.filter(
        (s) => s.scope === "global" && s.status === "live" && canAccessStage(s),
      ),
    [stages, follows, pubkey, myFollowingSet],
  );

  const activeStage = activeStageSelection
    ? (liveGlobalStages.find(
        (s) => s.stageId === activeStageSelection.stageId,
      ) ?? null)
    : null;

  const handleStartStage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || creating) return;
    setCreating(true);
    try {
      const stageId = `gstage-${randomLocalId(6)}`;
      const invitedPubkeys: string[] = [];
      for (const raw of inviteHandlesInput.split(/[,\s]+/)) {
        const clean = normalizeHandle(raw);
        if (!clean) continue;
        const resolved =
          handleOwnerMap.get(clean) ?? (clean.length === 64 ? clean : null);
        if (resolved && resolved !== pubkey) {
          invitedPubkeys.push(resolved);
        }
      }

      await client.collection("stages").put(
        {
          stageId,
          title: title.trim(),
          description: description.trim(),
          hostPubkey: pubkey,
          scope: "global",
          access,
          invitedPubkeys: Array.from(new Set(invitedPubkeys)),
          speakerPubkeys: [pubkey, ...Array.from(new Set(invitedPubkeys))],
          allowAudience,
          status: "live",
        },
        { localId: stageId },
      );

      setTitle("");
      setDescription("");
      setInviteHandlesInput("");
      // Host enters standalone stage immediately as Speaker
      setActiveStageSelection({ stageId, initialRole: "speaker" });
    } finally {
      setCreating(false);
    }
  };

  const handleEndStage = async (
    stage: MaterializedDoc<StageAnnouncementPayload>,
  ) => {
    if (stage.hostPubkey !== pubkey) return;
    await client.collection("stages").put(
      {
        ...stage,
        status: "ended",
      },
      { entityId: stage.entityId },
    );
    setActiveStageSelection(null);
  };

  const handlePromoteSpeaker = async (
    stage: MaterializedDoc<StageAnnouncementPayload>,
    targetPubkey: string,
    canSpeak: boolean,
  ) => {
    if (stage.hostPubkey !== pubkey) return;
    const set = new Set(stage.speakerPubkeys ?? [stage.hostPubkey]);
    if (canSpeak) set.add(targetPubkey);
    else set.delete(targetPubkey);
    await client.collection("stages").put(
      {
        ...stage,
        speakerPubkeys: Array.from(set),
      },
      { entityId: stage.entityId },
    );
  };

  // STANDALONE FULL-VIEWPORT TWITCH/MEETING STAGE VIEW
  // Hides the Start Stage dialogue & directory completely while watching/broadcasting!
  if (activeStage && activeStageSelection) {
    const isPermittedSpeaker =
      activeStage.hostPubkey === pubkey ||
      (activeStage.speakerPubkeys ?? []).includes(pubkey);

    return (
      <StageRoomPanel
        client={client}
        roomId={activeStage.stageId}
        title={activeStage.title}
        subtitle={`Global Stage · Access: ${activeStage.access.toUpperCase()} · Host: ${profileMap.get(activeStage.hostPubkey)?.displayName ?? shortKey(activeStage.hostPubkey)}`}
        pubkey={pubkey}
        displayName={displayName}
        canSpeak={isPermittedSpeaker}
        canSpeakPeer={(pk) =>
          pk === activeStage.hostPubkey ||
          (activeStage.speakerPubkeys ?? []).includes(pk)
        }
        canVideo={isPermittedSpeaker}
        allowAudience={activeStage.allowAudience}
        isModerator={activeStage.hostPubkey === pubkey}
        autoJoinRole={activeStageSelection.initialRole}
        defaultMaxChildren={defaultRebroadcastSlots}
        standalone={true}
        profileMap={profileMap}
        onPromoteSpeaker={(targetPk, speak) =>
          void handlePromoteSpeaker(activeStage, targetPk, speak)
        }
        onEndStage={() => void handleEndStage(activeStage)}
        onClose={() => setActiveStageSelection(null)}
      />
    );
  }

  return (
    <div data-testid="global-stages-panel" className="w-full px-5 py-5 space-y-6 pb-12">
      {/* Start a Global Stage */}
      <section className="border border-zinc-800 bg-[#0e0e11] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Start a Global P2P Stage
            </h2>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            VOICE · WEBCAM · SCREEN SHARE · DAISY-CHAINED AUDIENCE
          </span>
        </div>

        <form onSubmit={handleStartStage} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              data-testid="input-global-stage-title"
              type="text"
              maxLength={100}
              placeholder="Stage title (e.g. Live Architecture Q&A)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
            <select
              data-testid="select-global-stage-access"
              value={access}
              onChange={(e) => setAccess(e.target.value as StageAccessScope)}
              className="border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-200 focus:border-zinc-500 focus:outline-none"
            >
              <option value="public">Public (Anyone on TaiiNet)</option>
              <option value="followers">
                Followers Only (People who follow you)
              </option>
              <option value="following">People You Follow</option>
              <option value="invited">Invited Handles Only</option>
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              type="text"
              placeholder="Optional description..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
            <input
              data-testid="input-stage-invite-handles"
              type="text"
              placeholder="Invite speakers/viewers by @handle (comma separated)"
              value={inviteHandlesInput}
              onChange={(e) => setInviteHandlesInput(e.target.value)}
              className="border border-zinc-800 bg-[#09090b] px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={allowAudience}
                onChange={(e) => setAllowAudience(e.target.checked)}
                className="accent-emerald-400"
              />
              Enable audience rebroadcasting (viewers daisy-chain streams
              downstream)
            </label>
            <button
              type="submit"
              data-testid="btn-start-global-stage"
              disabled={!title.trim() || creating}
              className="inline-flex items-center gap-1.5 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? "Starting…" : "Go Live"}
            </button>
          </div>
        </form>
      </section>

      {/* Live Global Stages List */}
      <section className="border border-zinc-800 bg-[#0e0e11]">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
          <span className="font-mono text-xs uppercase tracking-wider text-zinc-300">
            Live Global Stages ({liveGlobalStages.length})
          </span>
        </div>

        {liveGlobalStages.length === 0 ? (
          <div className="p-10 text-center font-mono text-xs text-zinc-500">
            No live global stages visible right now. Start one above to stream
            voice, webcam, or screen directly over WebRTC.
          </div>
        ) : (
          <div
            data-testid="global-stages-list"
            className="divide-y divide-zinc-800"
          >
            {liveGlobalStages.map((stage) => {
              const hostName =
                profileMap.get(stage.hostPubkey)?.displayName ??
                shortKey(stage.hostPubkey);
              const isHost = stage.hostPubkey === pubkey;
              return (
                <div
                  key={stage.stageId}
                  data-testid="global-stage-card"
                  className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-zinc-900/40 transition"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                      <h3 className="text-sm font-semibold text-zinc-100 truncate">
                        {stage.title}
                      </h3>
                      <span className="inline-flex items-center gap-1 border border-zinc-700 bg-[#09090b] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {stage.access === "public" ? (
                          <Globe className="h-2.5 w-2.5 text-emerald-400" />
                        ) : (
                          <Lock className="h-2.5 w-2.5 text-amber-400" />
                        )}
                        {stage.access.toUpperCase()}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500">
                      <span>host: {hostName}</span>
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3 w-3" />
                        {stage.speakerPubkeys.length} speaker(s)
                      </span>
                      {stage.description && (
                        <span className="truncate">{stage.description}</span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid={`btn-open-stage-${stage.stageId}`}
                    onClick={() =>
                      setActiveStageSelection({
                        stageId: stage.stageId,
                        // Audience is default on Tune In (host rejoins as speaker)
                        initialRole: isHost ? "speaker" : "audience",
                      })
                    }
                    className="inline-flex items-center gap-1.5 bg-zinc-100 px-3.5 py-1.5 font-mono text-xs font-semibold text-zinc-950 hover:bg-white transition"
                  >
                    <Radio className="h-3.5 w-3.5" />
                    {isHost ? "Rejoin Broadcast" : "Tune In"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
