import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

import { env } from '../config/env';

export const DEFAULT_CPP_SOURCE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    cout << "Hello from 2code!" << endl;
    return 0;
}
`;

const participantSchema = new Schema(
  {
    participantId: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    role: { type: String, enum: ['owner', 'guest'], required: true },
    connected: { type: Boolean, default: false },
    /* False while a guest waits in the lobby for the owner to let them in. */
    admitted: { type: Boolean, default: true },
    /* When they last went offline; drives the 2-minute presence rules. */
    disconnectedAt: { type: Date, default: null },
    joinedAt: { type: Date, default: () => new Date() },
    /* Account behind this seat; null for a guest without an account. */
    userId: { type: String, default: null },
  },
  { _id: false },
);

const roomSchema = new Schema(
  {
    roomId: { type: String, required: true, unique: true, index: true },
    ownerId: { type: String, required: true },

    /* Whoever currently holds the write lock. Defaults to the owner. */
    editorId: { type: String, required: true },
    /* Set when a guest has asked for write access and the owner hasn't answered. */
    pendingEditRequestBy: { type: String, default: null },

    language: { type: String, enum: ['cpp'], default: 'cpp' },
    source: { type: String, default: DEFAULT_CPP_SOURCE },
    stdin: { type: String, default: '' },

    participants: { type: [participantSchema], default: [] },

    lastActiveAt: { type: Date, default: () => new Date() },

    /* --- Sessions (accounts) --- */
    /* active: people can be in it. ended: the owner left; code and history kept. */
    status: { type: String, enum: ['active', 'ended'], default: 'active' },
    endedAt: { type: Date, default: null },
    /* Account that created it. null = a guest room, deleted when the owner leaves. */
    ownerUserId: { type: String, default: null },
    /* Every account that has been in this room; drives "my sessions". */
    memberUserIds: { type: [String], default: [], index: true },
    /* Everyone who has been in it, by name, for the sessions list. */
    memberNames: { type: [String], default: [] },
    /* Accounts that saved (archived) it. Saved sessions are never auto-deleted. */
    savedByUserIds: { type: [String], default: [] },
    /* Guest rooms disappear after a day idle (TTL index below). */
    ephemeral: { type: Boolean, default: true },
    /* Set on an ended, unsaved session: Mongo deletes it after this date. */
    expiresAt: { type: Date, default: null },

    stats: {
      linesAdded: { type: Number, default: 0 },
      linesRemoved: { type: Number, default: 0 },
      runs: { type: Number, default: 0 },
      failedRuns: { type: Number, default: 0 },
    },
  },
  { timestamps: true },
);

/* Guest rooms: Mongo reaps them after a day idle, no cleanup cron needed. */
roomSchema.index(
  { lastActiveAt: 1 },
  {
    name: 'guest_room_ttl',
    expireAfterSeconds: env.roomTtlSeconds,
    partialFilterExpression: { ephemeral: true },
  },
);
/* Ended account sessions nobody saved. */
roomSchema.index({ expiresAt: 1 }, { name: 'ended_session_ttl', expireAfterSeconds: 0 });

/* Before accounts, every room had a plain TTL on lastActiveAt that would also
   delete saved sessions. Drop it and mark pre-existing rooms as guest rooms. */
export async function migrateRoomIndexes(): Promise<void> {
  await RoomModel.collection.dropIndex('lastActiveAt_1').catch(() => undefined);
  await RoomModel.updateMany({ ephemeral: { $exists: false } }, { $set: { ephemeral: true } });
  await RoomModel.syncIndexes();
}

export type Room = InferSchemaType<typeof roomSchema>;
export type RoomDoc = HydratedDocument<Room>;
export type Participant = Room['participants'][number];

export const RoomModel = model('Room', roomSchema);
