import { env } from '../config/env';
import { UserModel, toPublicUser, type PublicUser, type UserDoc } from '../models/user.model';
import { badRequest, conflict, notFound, unauthorized } from '../utils/httpError';
import { childLogger } from '../utils/logger';
import { hashPassword, verifyPassword } from '../utils/password';
import { signAccountToken } from '../utils/token';

const log = childLogger('auth');

export interface AuthResult {
  token: string;
  user: PublicUser;
}

const issue = (user: UserDoc): AuthResult => ({
  token: signAccountToken(user.id as string),
  user: toPublicUser(user),
});

export async function signUp(name: string, email: string, password: string): Promise<AuthResult> {
  const existing = await UserModel.findOne({ email: email.toLowerCase() });

  if (existing) {
    throw conflict(
      existing.passwordHash
        ? 'An account with this email already exists. Log in instead.'
        : 'This email signs in with Google. Use "Continue with Google".',
    );
  }

  const user = await UserModel.create({ name, email, passwordHash: await hashPassword(password) });

  return issue(user);
}

export async function logIn(email: string, password: string): Promise<AuthResult> {
  const user = await UserModel.findOne({ email: email.toLowerCase() });

  /* Same message for "no such email" and "wrong password", so emails can't be probed. */
  if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    if (user && !user.passwordHash) {
      throw unauthorized('This account uses Google. Use "Continue with Google".');
    }

    throw unauthorized('Wrong email or password');
  }

  return issue(user);
}

interface GoogleTokenInfo {
  aud?: string;
  iss?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
  exp?: string;
}

/* Verifies the ID token the Google button hands the browser. Google's
   tokeninfo endpoint checks the signature and expiry for us. */
async function verifyGoogleCredential(credential: string): Promise<GoogleTokenInfo> {
  if (!env.googleClientId) throw badRequest('Google sign-in is not set up on this server');

  let info: GoogleTokenInfo;

  try {
    const response = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
    );

    if (!response.ok) throw unauthorized('Google could not verify that sign-in');

    info = (await response.json()) as GoogleTokenInfo;
  } catch (err) {
    log.warn({ err }, 'google token check failed');
    throw unauthorized('Google could not verify that sign-in');
  }

  const issuerOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  const verified = info.email_verified === true || info.email_verified === 'true';

  if (info.aud !== env.googleClientId || !issuerOk || !info.sub || !info.email || !verified) {
    throw unauthorized('Google could not verify that sign-in');
  }

  return info;
}

export async function signInWithGoogle(credential: string): Promise<AuthResult> {
  const info = await verifyGoogleCredential(credential);

  let user = await UserModel.findOne({ googleId: info.sub });

  if (!user) {
    /* Google has verified the email, so it's safe to attach to an email/password account. */
    user = await UserModel.findOne({ email: info.email!.toLowerCase() });

    if (user) {
      user.googleId = info.sub!;
      user.avatarUrl ??= info.picture ?? null;
      await user.save();
    } else {
      user = await UserModel.create({
        email: info.email,
        name: (info.name ?? info.email!.split('@')[0]).slice(0, 40),
        googleId: info.sub,
        avatarUrl: info.picture ?? null,
      });
    }
  }

  return issue(user);
}

export async function getUserOrThrow(userId: string): Promise<UserDoc> {
  const user = await UserModel.findById(userId).catch(() => null);

  if (!user) throw notFound('Account not found');

  return user;
}
