import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    /* scrypt hash; null for people who only ever used Google. */
    passwordHash: { type: String, default: null },
    googleId: { type: String, default: null, index: true, sparse: true },
    avatarUrl: { type: String, default: null },
  },
  { timestamps: true },
);

export type User = InferSchemaType<typeof userSchema>;
export type UserDoc = HydratedDocument<User>;

export const UserModel = model('User', userSchema);

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  hasPassword: boolean;
}

export function toPublicUser(user: UserDoc): PublicUser {
  return {
    id: user.id as string,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl ?? null,
    hasPassword: Boolean(user.passwordHash),
  };
}
