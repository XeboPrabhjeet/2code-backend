import { customAlphabet, nanoid } from 'nanoid';

/* No 0/O/1/I — room codes get read aloud and typed by hand. */
const roomAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const generateRoomCode = customAlphabet(roomAlphabet, 6);

export function newRoomId(): string {
  return generateRoomCode();
}

export function newParticipantId(): string {
  return nanoid(16);
}
