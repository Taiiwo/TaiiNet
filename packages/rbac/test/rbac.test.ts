import { describe, expect, test } from "bun:test";
import { generateIdentity } from "@taiinet/core";
import {
  canReadMessageAtTimestamp,
  filterChannelMessages,
  type GovernanceEventInput,
  hasPermission,
  makeSpaceId,
  Permissions,
  reduceSpaceGovernance,
  resolveMemberPermissions,
  validateChannelMessage,
} from "../src/index.ts";

describe("packages/rbac (Causal Permissions, Slow Mode, History & Split-Brain Defense)", () => {
  test("P2-U5 & P3-S4: Owner governance works; regular member privilege escalation & unauthorized deletes are ignored", () => {
    const owner = generateIdentity();
    const bob = generateIdentity();
    const spaceId = "space-1";

    const events: GovernanceEventInput[] = [
      {
        id: "e1",
        pubkey: owner.pubkey,
        createdAt: 1000,
        payload: {
          action: "space.create",
          spaceId,
          name: "TaiiNet Guild",
          visibility: "public",
        },
      },
      // Bob attempts to forge ADMINISTRATOR role & delete #general -> ignored!
      {
        id: "e2",
        pubkey: bob.pubkey,
        createdAt: 1100,
        payload: {
          action: "role.upsert",
          spaceId,
          role: {
            id: "hacker",
            name: "Hacker Admin",
            color: "#ff0000",
            rank: 99,
            permissions: Permissions.ADMINISTRATOR,
          },
        },
      },
      {
        id: "e3",
        pubkey: bob.pubkey,
        createdAt: 1200,
        payload: {
          action: "channel.delete",
          spaceId,
          channelId: "general",
        },
      },
      // Owner bans Bob and deletes Bob's message
      {
        id: "e4",
        pubkey: owner.pubkey,
        createdAt: 1300,
        payload: {
          action: "member.ban",
          spaceId,
          targetPubkey: bob.pubkey,
          reason: "Spam",
        },
      },
      {
        id: "e5",
        pubkey: owner.pubkey,
        createdAt: 1400,
        payload: {
          action: "message.moderate_delete",
          spaceId,
          messageId: "bob-msg-1",
        },
      },
    ];

    const state = reduceSpaceGovernance(events)!;
    expect(state.roles.hacker).toBeUndefined();
    expect(state.channels.general).toBeDefined();
    expect(state.bannedPubkeys.has(bob.pubkey)).toBe(true);
    expect(state.moderatedMessageIds.has("bob-msg-1")).toBe(true);
    expect(resolveMemberPermissions(state, bob.pubkey, "general")).toBe(0);
  });

  test("P3-S5: Split-brain admin war converges deterministically when Owner revokes Admin2", () => {
    const owner = generateIdentity();
    const admin1 = generateIdentity();
    const admin2 = generateIdentity();
    const spaceId = "space-split";

    const events: GovernanceEventInput[] = [
      {
        id: "g0",
        pubkey: owner.pubkey,
        createdAt: 1000,
        payload: {
          action: "space.create",
          spaceId,
          name: "Ops",
          visibility: "public",
        },
      },
      {
        id: "g1",
        pubkey: owner.pubkey,
        createdAt: 1010,
        payload: {
          action: "role.upsert",
          spaceId,
          role: {
            id: "admin",
            name: "Admin",
            color: "#22c55e",
            rank: 50,
            permissions:
              Permissions.BAN_MEMBERS |
              Permissions.KICK_MEMBERS |
              Permissions.MANAGE_MESSAGES,
          },
        },
      },
      {
        id: "g2",
        pubkey: owner.pubkey,
        createdAt: 1020,
        payload: {
          action: "member.set_roles",
          spaceId,
          targetPubkey: admin1.pubkey,
          roleIds: ["admin"],
        },
      },
      {
        id: "g3",
        pubkey: owner.pubkey,
        createdAt: 1025,
        payload: {
          action: "member.set_roles",
          spaceId,
          targetPubkey: admin2.pubkey,
          roleIds: ["admin"],
        },
      },
      // Partition side A: Owner revokes admin2 at t=2000
      {
        id: "g4",
        pubkey: owner.pubkey,
        createdAt: 2000,
        payload: {
          action: "member.set_roles",
          spaceId,
          targetPubkey: admin2.pubkey,
          roleIds: [],
        },
      },
      // Partition side B: Admin2 attempts to ban Admin1 at t=2050
      {
        id: "g5",
        pubkey: admin2.pubkey,
        createdAt: 2050,
        payload: {
          action: "member.ban",
          spaceId,
          targetPubkey: admin1.pubkey,
        },
      },
    ];

    // Reduce in both forward and reversed packet arrival order -> exact same convergence!
    const stateA = reduceSpaceGovernance(events)!;
    const stateB = reduceSpaceGovernance([...events].reverse())!;

    expect(stateA.bannedPubkeys.has(admin1.pubkey)).toBe(false);
    expect(stateB.bannedPubkeys.has(admin1.pubkey)).toBe(false);
    expect(stateA.members[admin2.pubkey]!.roleIds).toEqual([]);
    expect(stateB.members[admin2.pubkey]!.roleIds).toEqual([]);
  });

  test("P3-I2: Channel overrides (ATTACH_FILES, READ_MESSAGE_HISTORY, SPEAK/Audience) & Slow Mode omission enforcement", () => {
    const owner = generateIdentity();
    const newbie = generateIdentity();
    const mod = generateIdentity();
    const spaceId = "space-perms";

    const events: GovernanceEventInput[] = [
      {
        id: "c0",
        pubkey: owner.pubkey,
        createdAt: 1000,
        payload: {
          action: "space.create",
          spaceId,
          name: "Strict Server",
          visibility: "public",
          // Everyone CANNOT attach images or read pre-join history by default
          defaultEveryonePermissions:
            Permissions.VIEW_CHANNEL |
            Permissions.SEND_MESSAGES |
            Permissions.CONNECT_VOICE,
        },
      },
      {
        id: "c1",
        pubkey: owner.pubkey,
        createdAt: 1010,
        payload: {
          action: "role.upsert",
          spaceId,
          role: {
            id: "mod",
            name: "Moderator",
            color: "#38bdf8",
            rank: 10,
            permissions:
              Permissions.MANAGE_MESSAGES |
              Permissions.ATTACH_FILES |
              Permissions.READ_MESSAGE_HISTORY |
              Permissions.STAGE_MODERATOR |
              Permissions.SPEAK,
          },
        },
      },
      {
        id: "c2",
        pubkey: owner.pubkey,
        createdAt: 1020,
        payload: {
          action: "member.set_roles",
          spaceId,
          targetPubkey: mod.pubkey,
          roleIds: ["mod"],
        },
      },
      {
        id: "c3",
        pubkey: owner.pubkey,
        createdAt: 1030,
        payload: {
          action: "channel.upsert",
          spaceId,
          channel: {
            id: "roadmap",
            name: "roadmap",
            kind: "text",
            defaultView: "kanban",
            slowModeSeconds: 30,
            allowAudience: false,
            overrides: {},
          },
        },
      },
      // Newbie joins at t=5000
      {
        id: "c4",
        pubkey: newbie.pubkey,
        createdAt: 5000,
        payload: {
          action: "member.join",
          spaceId,
        },
      },
    ];

    const state = reduceSpaceGovernance(events)!;

    // Multimodal channel config preserved
    expect(state.channels.roadmap!.defaultView).toBe("kanban");
    expect(state.channels.roadmap!.slowModeSeconds).toBe(30);

    // READ_MESSAGE_HISTORY gating: newbie cannot read message from t=2000, CAN read t=5500
    expect(canReadMessageAtTimestamp(state, newbie.pubkey, "roadmap", 2000)).toBe(false);
    expect(canReadMessageAtTimestamp(state, newbie.pubkey, "roadmap", 5500)).toBe(true);
    expect(canReadMessageAtTimestamp(state, mod.pubkey, "roadmap", 2000)).toBe(true);

    // ATTACH_FILES gating: newbie cannot attach image; mod can
    expect(
      validateChannelMessage(state, "roadmap", {
        entityId: "m-img",
        authorPubkey: newbie.pubkey,
        createdAt: 6000,
        hasAttachments: true,
      }).ok,
    ).toBe(false);
    expect(
      validateChannelMessage(state, "roadmap", {
        entityId: "m-img-mod",
        authorPubkey: mod.pubkey,
        createdAt: 6000,
        hasAttachments: true,
      }).ok,
    ).toBe(true);

    // Slow-mode omission: newbie sends 3 messages at t=6000, t=6010 (10s -> omitted!), t=36000 (30s -> ok!)
    const filtered = filterChannelMessages(
      state,
      "roadmap",
      [
        { entityId: "m1", pubkey: newbie.pubkey, createdAt: 6_000 },
        { entityId: "m2", pubkey: newbie.pubkey, createdAt: 16_000 }, // only 10s later -> dropped
        { entityId: "m3", pubkey: newbie.pubkey, createdAt: 36_000 }, // 30s after m1 -> accepted!
        // Mod bypasses slow mode completely
        { entityId: "m4", pubkey: mod.pubkey, createdAt: 6_000 },
        { entityId: "m5", pubkey: mod.pubkey, createdAt: 6_500 },
      ],
      mod.pubkey,
    );
    expect(filtered.map((m) => m.entityId)).toEqual(["m1", "m4", "m5", "m3"]);

    // Stage moderator can dynamically promote newbie to Speaker on voice-stage
    expect(
      hasPermission(
        resolveMemberPermissions(state, newbie.pubkey, "lounge"),
        Permissions.SPEAK,
      ),
    ).toBe(false);
    const promotedState = reduceSpaceGovernance([
      ...events,
      {
        id: "c5",
        pubkey: mod.pubkey,
        createdAt: 7000,
        payload: {
          action: "stage.set_speaker",
          spaceId,
          channelId: "lounge",
          targetPubkey: newbie.pubkey,
          canSpeak: true,
        },
      },
    ])!;
    expect(
      hasPermission(
        resolveMemberPermissions(promotedState, newbie.pubkey, "lounge"),
        Permissions.SPEAK,
      ),
    ).toBe(true);
  });

  test("Tier1-S2: Backdated space.create cannot hijack ownership of a self-certifying Space ID", () => {
    const owner = generateIdentity();
    const attacker = generateIdentity();
    const spaceId = makeSpaceId(owner.pubkey, "taii-hq");

    const state = reduceSpaceGovernance([
      {
        id: "e-legit",
        pubkey: owner.pubkey,
        createdAt: 5000,
        payload: {
          action: "space.create",
          spaceId,
          name: "Taii HQ",
          visibility: "public",
        },
      },
      {
        id: "e-backdated-hijack",
        pubkey: attacker.pubkey,
        createdAt: 1,
        payload: {
          action: "space.create",
          spaceId,
          name: "Hijacked HQ",
          visibility: "public",
        },
      },
    ])!;

    expect(state).not.toBeNull();
    expect(state.ownerPubkey).toBe(owner.pubkey);
    expect(state.name).toBe("Taii HQ");
  });
});
