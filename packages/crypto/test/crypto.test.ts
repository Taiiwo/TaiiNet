import { describe, expect, test } from "bun:test";
import { createEvent, generateIdentity, makeEntityId } from "@taiinet/core";
import {
  createInviteToken,
  decryptBlobBytes,
  deriveDmChannel,
  deriveOpaqueTopicId,
  encryptBlobBytes,
  EpochKeyRing,
  generateSymmetricKey,
  openFromSender,
  openSignedEvent,
  sealForRecipient,
  sealSignedEvent,
  verifyInviteToken,
} from "../src/index.ts";

describe("packages/crypto (Phase 2 E2EE & Blind Seeding)", () => {
  test("P2-U1: XChaCha20-Poly1305 encrypt/decrypt inner signed event; rejects tampered ciphertext, nonce, or topicId AAD", () => {
    const alice = generateIdentity();
    const key = generateSymmetricKey();
    const topicId = deriveOpaqueTopicId(key);

    const inner = createEvent(alice, {
      collection: "messages",
      kind: "put",
      entityId: makeEntityId(alice.pubkey, "msg-1"),
      indexes: ["idx:messages:*"],
      payload: { text: "Top secret guild message", channelId: "mods-only" },
    });

    const envelope = sealSignedEvent(inner, key, topicId, 0);

    // Blind seeder inspection: ciphertext contains zero plaintext
    const wireStr = JSON.stringify(envelope);
    expect(wireStr).not.toContain("Top secret guild message");
    expect(wireStr).not.toContain("mods-only");
    expect(wireStr).not.toContain(alice.pubkey);

    // Valid open recovers and verifies inner Ed25519 event
    const opened = openSignedEvent(envelope, (ep) => (ep === 0 ? key : undefined));
    expect(opened.id).toBe(inner.id);
    expect(opened.pubkey).toBe(alice.pubkey);
    expect((opened.payload as { text: string }).text).toBe(
      "Top secret guild message",
    );

    // Tamper with topicId AAD -> AEAD auth failure
    expect(() =>
      openSignedEvent(
        { ...envelope, topicId: "enc:00000000000000000000000000000000" },
        () => key,
      ),
    ).toThrow();

    // Tamper with epoch AAD -> AEAD auth failure
    expect(() =>
      openSignedEvent({ ...envelope, epoch: 1 }, () => key),
    ).toThrow();

    // Tamper with 1 character of ciphertext -> AEAD auth failure
    const flipped =
      (envelope.ciphertext[0] === "A" ? "B" : "A") +
      envelope.ciphertext.slice(1);
    expect(() =>
      openSignedEvent({ ...envelope, ciphertext: flipped }, () => key),
    ).toThrow();
  });

  test("P2-U2: Opaque topicId derivation produces unlinkable IDs per channel", () => {
    const k1 = generateSymmetricKey();
    const k2 = generateSymmetricKey();
    const t1 = deriveOpaqueTopicId(k1);
    const t2 = deriveOpaqueTopicId(k2);

    expect(t1.startsWith("enc:")).toBe(true);
    expect(t2.startsWith("enc:")).toBe(true);
    expect(t1).not.toBe(t2);
    expect(t1).toBe(deriveOpaqueTopicId(k1));
  });

  test("P2-U3: X25519 1:1 DM shared secret & opaque topic derivation is symmetric between Alice and Bob", () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const carol = generateIdentity();

    const ab = deriveDmChannel(alice, bob.pubkey);
    const ba = deriveDmChannel(bob, alice.pubkey);
    const ac = deriveDmChannel(alice, carol.pubkey);

    expect(ab.topicId).toBe(ba.topicId);
    expect(ab.keyHex).toBe(ba.keyHex);
    expect(ab.pairHash).toBe(ba.pairHash);
    expect(ab.topicId).not.toBe(ac.topicId);

    // Alice seals an inbox notification to Bob -> Bob opens & verifies sender
    const box = sealForRecipient(alice, bob.pubkey, {
      kind: "dm_invite",
      dmTopic: ab.topicId,
    });
    expect(JSON.stringify(box)).not.toContain(alice.pubkey);
    expect(JSON.stringify(box)).not.toContain(ab.topicId);

    const opened = openFromSender<{ kind: string; dmTopic: string }>(bob, box);
    expect(opened.senderPubkey).toBe(alice.pubkey);
    expect(opened.payload.dmTopic).toBe(ab.topicId);

    // Carol cannot open Bob's sealed box
    expect(() => openFromSender(carol, box)).toThrow();
  });

  test("P2-U4: Per-file blob encryption round-trip and tamper detection", () => {
    const plain = new TextEncoder().encode(
      "Encrypted photo/video payload bytes ".repeat(200),
    );
    const enc = encryptBlobBytes(plain);
    expect(enc.ciphertext.byteLength).toBeGreaterThan(plain.byteLength);

    const dec = decryptBlobBytes(enc.ciphertext, enc.keyB64, enc.nonceB64);
    expect(dec).toEqual(plain);

    // Mutate 1 byte -> AEAD throws
    const tampered = new Uint8Array(enc.ciphertext);
    tampered[5] = (tampered[5]! ^ 0xff) & 0xff;
    expect(() => decryptBlobBytes(tampered, enc.keyB64, enc.nonceB64)).toThrow();
  });

  test("P3-S1: EpochKeyRing kick revocation & READ_MESSAGE_HISTORY cryptographic gating + invite tokens", () => {
    const owner = generateIdentity();
    const alice = generateIdentity();
    const bob = generateIdentity();

    const ownerRing = EpochKeyRing.create("server-secret-1");

    // Epoch 0 message before Bob joins
    const msgBeforeJoin = createEvent(owner, {
      collection: "channel_messages",
      kind: "put",
      entityId: makeEntityId(owner.pubkey, "m0"),
      indexes: [ownerRing.topicId],
      payload: { text: "Ancient history before Bob joined" },
    });
    const env0 = sealSignedEvent(
      msgBeforeJoin,
      ownerRing.getCurrentKey(),
      ownerRing.topicId,
      ownerRing.getCurrentEpoch(),
    );

    // Owner rotates to Epoch 1 when onboarding Bob WITHOUT history permission
    ownerRing.rotate();
    const bobInvite = createInviteToken(owner, {
      kind: "space",
      targetId: "server-secret-1",
      name: "Secret Ops",
      keyring: ownerRing.exportForMember(false), // READ_MESSAGE_HISTORY = false!
    });

    const verifiedInvite = verifyInviteToken(bobInvite);
    expect(verifiedInvite.name).toBe("Secret Ops");
    const bobRing = EpochKeyRing.fromJSON(verifiedInvite.keyring!);

    // Bob CANNOT decrypt Epoch 0 history!
    expect(() => openSignedEvent(env0, (ep) => bobRing.getKey(ep))).toThrow();

    // Bob CAN decrypt Epoch 1 messages while a member
    const msgDuringMembership = createEvent(owner, {
      collection: "channel_messages",
      kind: "put",
      entityId: makeEntityId(owner.pubkey, "m1"),
      indexes: [ownerRing.topicId],
      payload: { text: "Welcome Bob!" },
    });
    const env1 = sealSignedEvent(
      msgDuringMembership,
      ownerRing.getCurrentKey(),
      ownerRing.topicId,
      ownerRing.getCurrentEpoch(),
    );
    expect(
      (openSignedEvent(env1, (ep) => bobRing.getKey(ep)).payload as { text: string })
        .text,
    ).toBe("Welcome Bob!");

    // Owner KICKS Bob -> rotates to Epoch 2 and distributes ONLY to Alice
    ownerRing.rotate();
    const aliceRing = EpochKeyRing.fromJSON(ownerRing.exportForMember(true));

    const postKickMsg = createEvent(alice, {
      collection: "channel_messages",
      kind: "put",
      entityId: makeEntityId(alice.pubkey, "m2"),
      indexes: [ownerRing.topicId],
      payload: { text: "Secret after Bob was kicked" },
    });
    const env2 = sealSignedEvent(
      postKickMsg,
      aliceRing.getCurrentKey(),
      aliceRing.topicId,
      aliceRing.getCurrentEpoch(),
    );

    // Owner & Alice decrypt Epoch 2 cleanly; kicked Bob decrypts ZERO post-kick messages!
    expect(
      (openSignedEvent(env2, (ep) => ownerRing.getKey(ep)).payload as { text: string })
        .text,
    ).toBe("Secret after Bob was kicked");
    expect(() => openSignedEvent(env2, (ep) => bobRing.getKey(ep))).toThrow();
  });
});
