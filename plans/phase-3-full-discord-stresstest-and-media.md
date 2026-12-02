# Phase 3 Plan: Full-Featured Discord Clone & Final Stress Test (`v0.3` / `v1.0`)

## 1. Objective

Put TaiiNet through the **ultimate real-world stress test** by upgrading `apps/discord` into a **full-featured decentralized Discord clone** with every hard distributed-systems and media challenge turned on:
1. **Hardened Private Servers & Group DMs** (epoch key rotation / kick revocation / per-channel secret isolation)
2. **Server Permissions & Roles** (deterministic causal RBAC without a central authority)
3. **Forum Channels** (structured threads, tag filtering, and lazy/partial Negentropy sync at scale)
4. **Voice & Video Calling** (1:1 and small-group P2P WebRTC calls signaled over the TaiiNet mesh)
5. **Stages & Group Streaming** (uplink-aware, E2EE daisy-chained P2P media distribution tree — fulfilling TaiiNet's original "decentralized Twitch" vision)
6. **Automated Scale, Chaos & Adversarial Red-Team Stress Suite**

If TaiiNet passes Phase 3's criteria cleanly, it is battle-tested and ready for a `v1.0` public release.

---

## 2. Scope & Architecture

### 2.1 Hardened Private Servers & Group DMs (`packages/mls` / `packages/crypto`)

Phase 2 proved static-key blind seeding. Phase 3 adds **dynamic group cryptography** so membership changes are cryptographically enforced:
- **Epoch Key Rotation (Forward Secrecy & Post-Compromise Security):**
  - Integrate a vetted RFC 9420 **MLS (Messaging Layer Security)** implementation (e.g., `ts-mls` or OpenMLS compiled to WASM) — **never** hand-roll unverified tree-ratchet crypto.
  - Every private server, restricted channel, and Group DM maps to an MLS group (or per-channel MLS sub-group) whose **epoch key rotates** whenever a member is added, kicked, or leaves.
  - **Kick Revocation:** Removing Bob triggers an MLS `Remove` + `Commit` advancing `epoch -> epoch + 1`; Bob cannot decrypt any message sent in `epoch + 1` or later, even if Bob still runs a blind persistence node storing the opaque topic blobs!
  - **Opaque Rotating Topics (or Epoch-Tagged Blobs):** Blind seeders store opaque `(topicId, epoch, ciphertext)` entries without knowing who is in the group or which member was removed.
- **Private Servers & Restricted Channels:**
  - Server-wide private membership (invite-only / approval-required / expiring single-use invites).
  - **Channel-level cryptographic isolation:** A private `#mods-only` channel has its own MLS group; regular server members do not hold its key and cannot decrypt it even if they inspect raw mesh packets.
- **Group DMs:**
  - Ad-hoc encrypted multi-party groups (2–25+ members) outside any server, supporting rename, icon, add member, leave, and creator kick — each triggering clean epoch rotation.

### 2.2 Causal Server Permissions & Roles (`packages/rbac`)

Enforcing Discord-style permissions without a central server requires a **deterministic causal RBAC engine**:
- **Permission Bitmask & Scopes:**
  - Server-level & channel-override permissions: `ADMINISTRATOR`, `MANAGE_SERVER`, `MANAGE_ROLES`, `MANAGE_CHANNELS`, `CREATE_INVITES`, `KICK_MEMBERS`, `BAN_MEMBERS`, `MANAGE_MESSAGES`, `VIEW_CHANNEL`, `SEND_MESSAGES`, `ATTACH_FILES`, `ADD_REACTIONS`, `CREATE_THREADS`, `MANAGE_THREADS`, `CONNECT_VOICE`, `SPEAK`, `VIDEO_STREAM`, `MUTE_MEMBERS`, `STAGE_MODERATOR`.
- **Causal Permission DAG:**
  - Every role creation, rank change, permission edit, role assignment, channel override, kick, and ban is a signed state event referencing its causal parent state hash(es) (`prev: string[]`).
  - **Deterministic Conflict Resolution (Split-Brain Admin Defense):**
    - Founder/Owner is immutable root of trust.
    - Role hierarchy rank strictly governs who can edit/assign lower roles or kick/ban lower-ranked users.
    - Concurrent conflicting edits from equal-rank admins resolve deterministically by `(causalDepth, HLC, eventId)` — **and** if Admin A revokes Admin B's role concurrently with Admin B trying to ban Admin A or escalate roles, higher-rank / deterministic tie-break cleanly invalidates the revoked admin's unauthorized branch across all peers!
- **Omission + Crypto Dual Enforcement:**
  - *Write authorization* is enforced via omission (honest peers & materialized views ignore messages from users lacking `SEND_MESSAGES` or banned at that causal point).
  - *Read authorization* in private channels is enforced cryptographically via MLS epoch rotation (revoking `VIEW_CHANNEL` triggers an MLS `Remove` commit).

### 2.3 Forum Channels & Lazy Partial Sync (`packages/core`, `apps/discord`)

Forum channels stress-test TaiiNet's **indexing, complex queries, pagination, and selective bandwidth use**:
- **Two-Tier Index Architecture:**
  - **Thread Index Topic (`idx:space:<id>:forum:<channelId>:threads`):** Lightweight thread headers (`threadId`, `title`, `author`, `tags[]`, `pinned`, `locked`, `solved`, `replyCount`, `lastActivityAt`, `preview`).
  - **Thread Body Topic (`idx:space:<id>:thread:<threadId>`):** Full thread messages & attachments — **lazily subscribed and Negentropy-synced only when a user opens (or pins) that thread!**
- **Rich Forum Queries:**
  - Multi-tag filtering (`{ tags: { $in: ["bug", "urgent"] } }` / `$and`), status filters (`solved`, `open`, `locked`), sort by `lastActivityAt` / `createdAt` / `reactions`, and cursor pagination across 1,000+ threads without downloading all thread bodies.

### 2.4 Voice & Video Calling (`packages/media`)

- **Mesh-Signaled WebRTC Calls:**
  - Uses TaiiNet's encrypted ephemeral mesh (no separate call-signaling server) to negotiate WebRTC `MediaStream` audio/video tracks for 1:1 DM calls, Group DM calls, and Server Voice Channels.
  - **Small-Group Full Mesh (up to ~8–12 active video/audio participants):** Direct WebRTC peer connections with adaptive bitrate/simulcast, Voice Activity Detection (VAD) speaking rings, mute/deafen, push-to-talk, camera toggle, and screen sharing.
  - **E2EE Media (Insertable Streams / WebRTC Encoded Transform + SFrame):** Media frames are end-to-end encrypted with keys derived from the channel/DM's current MLS epoch so even TURN relays cannot inspect voice or video!
  - **NAT Resilience:** Automatic ICE restart on network change + configurable TURN relay fallback for strict symmetric NATs.

### 2.5 Stages & Group Streaming — Daisy-Chained P2P Media Tree (`packages/media`)

Brings TaiiNet's original README vision ("decentralized Twitch" / scalable live distribution) to life:
- **Stage Channels:**
  - Explicit `Speaker` / `Stage Moderator` vs. `Audience` roles backed by signed RBAC stage-state events.
  - Audience members click "Raise Hand" (ephemeral/signed request); moderators approve/invite to speak or move back to audience; unauthorized audio packets are dropped by receivers.
- **Uplink-Aware Daisy-Chain Distribution Tree (Group Streaming & Large Stages):**
  - When a broadcaster streams video/screen/stage audio to `N` viewers (tested up to 50–100+ simulated viewers), instead of the broadcaster uploading `N` streams (which dies around `N = 6–10`), TaiiNet builds a **self-healing P2P fan-out tree**:
    - Each peer runs lightweight uplink probing (and tracks packet loss / RTT / forwarding health) to advertise an uplink capacity score (`maxChildren`, e.g., 0–4).
    - **Broadcaster (Root)** forwards the SFrame-encrypted media stream (via WebRTC `MediaStream` track relaying or WebCodecs/chunked `RTCDataChannel` relay) to top-uplink Tier-1 peers.
    - **Tier-1 peers** forward to Tier-2 peers, recommending high-uplink children upward when rebalancing.
    - **Freeloader / DoS Protection:** Peers with `0` uplink (mobile/strict NAT) are placed at **leaf slots**; intermediate nodes that drop frames, stall, or refuse to forward are detected by children via heartbeat/frame-gap monitors and automatically evicted/replaced.
    - **Sub-Second Tree Healing:** If a Tier-1/Tier-2 relay peer closes their tab, orphaned downstream peers immediately request a new parent from the tree coordinator/backup parent list and resume playback with minimal glitching.

### 2.6 Flagship Stress-Test App (`apps/discord` v2 — Full-Featured Discord Clone)

Upgrades Phase 2's Discord clone with:
- Private servers (invite approval, expiring/limited-use invites, hidden private channels)
- Group DMs (create, add/remove members, leave, group calls)
- Complete Server Settings -> **Roles & Permissions** matrix + per-channel permission overrides + Audit Log view (directly rendered from the signed causal governance log!)
- **Forum Channels** (card/list views, tag filters, pin/lock/mark-solved, lazy thread loading)
- **Voice Channels & 1:1 / Group Calls** (speaking indicators, screen share, camera, audio device selector, connection quality & E2EE verification badge)
- **Stage Channels & Live Group Streaming** (broadcaster screen/cam stream, live P2P tree topology visualizer showing tier depth, uplink fan-out, latency per hop, and real-time failover when tabs close!)

---

## 3. Implementation Milestones

1. **M3.1 — MLS Group Crypto & Private Spaces (`packages/mls`):** Integrate vetted MLS library, epoch key rotation on add/kick/leave, per-channel sub-groups, Group DMs, and encrypted blind-seeder epoch storage.
2. **M3.2 — Causal RBAC Engine (`packages/rbac`):** Permission bitmasks, role hierarchy, channel overrides, causal DAG conflict resolution, and audit-log materialized view.
3. **M3.3 — Forum Channels & Lazy Sync (`packages/core`, `apps/discord`):** Two-tier thread header/body indexing, multi-tag query filtering, pagination, and on-demand thread syncing.
4. **M3.4 — Voice & Video Calling (`packages/media`, `apps/discord`):** Mesh-signaled WebRTC calls, VAD, screen share, SFrame E2EE media transforms, TURN fallback.
5. **M3.5 — Stages & Daisy-Chained Streaming (`packages/media`, `apps/discord`):** Stage moderation state machine, uplink-aware fan-out tree builder, live parent failover, and tree topology visualizer.
6. **M3.6 — Chaos, Scale & Red-Team Stress Harness (`tests/stress`):** Automated 100+ peer simulation, packet-loss/NAT/partition chaos injection, and adversarial security suite.

---

## 4. Success Criteria

Phase 3 — and **TaiiNet v1.0** — is **complete** only when every criterion below passes:

1. **Cryptographic Kick Revocation:** Kicking a member from a Private Server, private `#mods-only` channel, or Group DM advances the MLS epoch; the kicked user **cannot** decrypt any subsequent message even when given raw direct access to the blind seeder's SQLite file.
2. **Private Channel Isolation:** A non-mod member inside a private server receives zero decryptable bytes from `#mods-only` even when sniffing all mesh traffic on the server's relays.
3. **Deterministic Split-Brain RBAC:** Under a network partition where two admins issue conflicting role/ban mutations, 100% of peers converge to the **exact same** permission state upon partition heal with zero manual intervention; revoked admins cannot retroactively or subsequently escalate privileges.
4. **Forum Lazy-Sync Efficiency:** Opening a Forum channel containing **1,000 threads (20,000 total replies)** syncs only the thread headers (`< 5%` of total forum bytes) and renders the filtered/paginated list in `< 500 ms`; opening 1 thread syncs only that thread's replies.
5. **Voice & Video Call Quality:** A 6-participant voice/video call negotiates via TaiiNet mesh signaling in `< 3s`, maintains E2EE SFrame encryption end-to-end, survives ICE restart, and falls back to TURN cleanly for symmetric-NAT peers.
6. **Daisy-Chain Streaming Scalability & Healing:** A live broadcaster streaming to **50+ concurrent viewers** maintains constant broadcaster upload fan-out (`<= 4` direct children); killing **30% of intermediate relay peers simultaneously** heals the tree and restores playback for affected downstream viewers within `< 3 seconds`.
7. **Stage Access Enforcement:** Audience members cannot inject audio into a Stage channel until granted `Speaker` by a `Stage Moderator`; revoking `Speaker` immediately cuts off their stream at all receivers.
8. **100-Peer Chaos Resilience:** A 100-peer stress test with 20% strict-NAT nodes, 5% packet loss, 30% rolling peer churn, and periodic seeder restarts achieves **100% eventual consistency** across all surviving nodes and **0 security/RBAC violations**.
9. **Zero Memory / Descriptor Leaks:** Running a 30-minute continuous soak test (active chat + presence + voice/stage churn) shows bounded memory usage and zero leaked `RTCPeerConnection` / DataChannel / IndexedDB handles.

---

## 5. Test Cases

### 5.1 Security, Crypto & Adversarial Red-Team Tests

| ID | Test Case | Expected Result |
|---|---|---|
| `P3-S1` | **Kick revocation attack:** Bob is kicked from Private Server & Group DM; Bob keeps a rogue blind seeder capturing all subsequent ciphertexts and tries every previously held key | Bob decrypts 0 post-kick messages; all ciphertexts fail AEAD auth under Bob's old epoch keys |
| `P3-S2` | **Channel isolation attack:** Regular member Mallory subscribes to all blind-seeder topics on the server trying to read `#mods-only` | Mallory cannot link `#mods-only` `topicId` or decrypt any payload |
| `P3-S3` | **Blind-seeder metadata audit:** Run full Private Server + Group DM session through an instrumented hostile seeder | Seeder observes 0 plaintext messages, 0 channel names, 0 author pubkeys, and cannot determine which member was kicked |
| `P3-S4` | **Privilege escalation attack:** Regular user forges signed `role.grant(ADMINISTRATOR)` and `channel.delete` events and floods them to mesh | 100% of honest peers reject both events via causal RBAC validation; peer is penalized/rate-limited |
| `P3-S5` | **Split-brain admin war:** Partition network into Side A (Owner + Admin1) and Side B (Admin2). On Side A, Owner revokes Admin2. On Side B, Admin2 bans Admin1 and posts messages. Heal partition. | All peers converge deterministically: Admin2 is revoked, Admin2's ban of Admin1 is invalidated, and Admin1 remains active |
| `P3-S6` | **SFrame media eavesdrop:** Inspect raw RTP/TURN packets during an active voice/video call and stage stream | Payloads are ciphertext; stripping/replaying packets without current epoch media key yields zero decodable audio/video |
| `P3-S7` | **Sybil & stream-freeloader attack:** 20 malicious peers join a Stage stream advertising high uplink then silently drop 100% of forwarded frames | Downstream peers detect frame starvation within `< 2s`, switch parents, and tree manager demotes/blacklists malicious peers |

### 5.2 Functional Integration & Scale Tests

| ID | Test Case | Expected Result |
|---|---|---|
| `P3-I1` | **Forum lazy sync benchmark:** Seed 1,000 forum threads x 20 replies each (20,000 events). Fresh client opens forum, filters by `tags: ["bug"]`, then opens 1 thread. | Initial sync transfers only thread headers (`< 5%` of total bytes); opening 1 thread syncs only that thread's 20 replies |
| `P3-I2` | **Complex RBAC matrix:** Test all 19 permissions + role rank ordering + per-channel deny/allow overrides across 5 roles and 10 users | Every allow/deny combination matches Discord permission resolution rules identically across all peers |
| `P3-I3` | **Group DM lifecycle:** Create 5-person Group DM -> send messages -> add 6th person -> remove 2nd person -> 3rd person leaves | Each membership change cleanly advances MLS epoch; remaining 4 continue seamlessly; removed/left users cannot read new messages |
| `P3-I4` | **Daisy-chain tree at 50+ viewers:** 1 broadcaster + 50 headless/WebRTC viewers (mixed uplink capacities: 20% high, 50% medium, 30% zero-uplink leaf-only) | Broadcaster direct upload stays `<= 4` streams; all 50 viewers receive stream; 0 zero-uplink peers assigned as relay parents |
| `P3-I5` | **Mid-stream relay assassination:** During `P3-I4`, kill 30% of Tier-1/Tier-2 relay nodes simultaneously | Orphaned viewers re-parent and resume receiving frames within `< 3s`; broadcaster remains unaffected |
| `P3-I6` | **100-peer chaos & soak test:** 100 peers (20% symmetric NAT/WS-fallback, 5% packet loss, 30% rolling churn, 2 blind seeders with 1 restarted mid-run) running chat + forums + RBAC updates for 30 minutes | 100% eventual convergence on all topics; zero unhandled crashes; flat/bounded memory profile |

### 5.3 End-to-End Browser Tests (Playwright on `apps/discord` v2)

| ID | Test Case | Expected Result |
|---|---|---|
| `P3-E1` | **Private server & hidden channel UX:** Alice creates Private Server with `#general` and `#mods-only`; invites Bob (member) and Carol (mod) | Bob sees only `#general`; Carol sees both; Alice promotes Bob -> Bob gains access to new `#mods-only` messages; Alice kicks Bob -> Bob immediately loses access |
| `P3-E2` | **Group DM UX:** Alice starts Group DM with Bob & Carol, sends text + image, removes Bob, sends secret message | Carol receives secret message; Bob's client receives nothing decryptable |
| `P3-E3` | **Forum channel UX:** Create forum with tags (`help`, `feature`, `bug`), post 3 threads, filter by tag, reply inside thread, pin and mark solved | All filters, reply counts, badges, and lazy thread loads update live across peers |
| `P3-E4` | **Voice & video call UX (synthetic Playwright media streams):** Alice, Bob, and Carol join Voice Channel with fake mic/cam + screen share; Alice mutes/deafens | All 3 establish WebRTC audio/video, speaking indicators illuminate on audio activity, E2EE badge shows verified |
| `P3-E5` | **Stage & group streaming UX:** Alice starts Stage + streams video; 4 tabs join as Audience; Bob raises hand -> Alice invites Bob to speak -> Alice moves Bob back to Audience; kill 1 intermediate viewer tab | Video/audio reaches all audience tabs via daisy-chain tree; Bob's audio is heard only while Speaker; tree visualizer shows live self-healing on tab close |
| `P3-E6` | **Audit log verification:** Perform role creation, channel override, kick, ban, and message deletion | Server Audit Log renders exact causal sequence of signed governance actions identically on every member's screen |
