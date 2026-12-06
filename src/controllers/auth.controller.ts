import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../config/env';
import { toPublicUser } from '../models/user.model';
import { getUserOrThrow, logIn, signInWithGoogle, signUp } from '../services/auth.service';
import { badRequest } from '../utils/httpError';

const signUpSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(40),
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

const logInSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password').max(200),
});

const googleSchema = z.object({ credential: z.string().min(10) });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);

  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid request');

  return parsed.data;
}

export async function postSignUp(req: Request, res: Response): Promise<void> {
  const { name, email, password } = parse(signUpSchema, req.body);

  res.status(201).json(await signUp(name, email, password));
}

export async function postLogIn(req: Request, res: Response): Promise<void> {
  const { email, password } = parse(logInSchema, req.body);

  res.status(200).json(await logIn(email, password));
}

export async function postGoogle(req: Request, res: Response): Promise<void> {
  const { credential } = parse(googleSchema, req.body);

  res.status(200).json(await signInWithGoogle(credential));
}

export async function getMe(req: Request, res: Response): Promise<void> {
  const user = await getUserOrThrow(req.userId!);

  res.status(200).json({ user: toPublicUser(user) });
}

/* Lets the frontend hide the Google button when the server isn't set up for it. */
export function getAuthConfig(_req: Request, res: Response): void {
  res.status(200).json({ google: Boolean(env.googleClientId) });
}
