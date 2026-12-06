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
  },
  { timestamps: true },
);

/* Mongo reaps idle rooms so we never need a cleanup cron. */
roomSchema.index({ lastActiveAt: 1 }, { expireAfterSeconds: env.roomTtlSeconds });

export type Room = InferSchemaType<typeof roomSchema>;
export type RoomDoc = HydratedDocument<Room>;
export type Participant = Room['participants'][number];

export const RoomModel = model('Room', roomSchema);
