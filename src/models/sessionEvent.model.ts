import { Schema, model, type InferSchemaType } from 'mongoose';

/* One line in a session's history ("Asha joined", "Code run failed", …).
   Never shown inside the room; only in the sessions list. */
const sessionEventSchema = new Schema({
  roomId: { type: String, required: true, index: true },
  at: { type: Date, default: () => new Date() },
  /* Dotted category, e.g. participant.joined, code.edit, run.failed, media.camera. */
  type: { type: String, required: true },
  /* Display name of whoever did it; null for system events (e.g. a timeout). */
  actorName: { type: String, default: null },
  /* Ready-to-show sentence, so old events read the same after code changes. */
  message: { type: String, required: true },
  data: { type: Schema.Types.Mixed, default: null },
  /* History lives as long as its session; Mongo deletes it after this date. */
  expiresAt: { type: Date, default: null },
});

sessionEventSchema.index({ roomId: 1, at: 1 });
sessionEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type SessionEvent = InferSchemaType<typeof sessionEventSchema>;

export const SessionEventModel = model('SessionEvent', sessionEventSchema);
