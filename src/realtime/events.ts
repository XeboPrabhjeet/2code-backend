/* Mirrored by the frontend in src/lib/events.ts — keep both sides in sync. */
export const CLIENT_EVENTS = {
  codeChange: 'code:change',
  stdinChange: 'stdin:change',
  editRequest: 'edit:request',
  editRespond: 'edit:respond',
  editRelease: 'edit:release',
  mediaState: 'media:state',
  rtcReady: 'rtc:ready',
  rtcSignal: 'rtc:signal',
  roomLeave: 'room:leave',
  roomKick: 'room:kick',
  /* Owner answers someone waiting in the lobby: { participantId, admit }. */
  joinRespond: 'join:respond',
} as const;

export const SERVER_EVENTS = {
  roomState: 'room:state',
  participantJoined: 'participant:joined',
  participantLeft: 'participant:left',
  /* Someone is out of the room for good (left, kicked or timed out); their slot is free. */
  participantRemoved: 'participant:removed',
  /* Sent to everyone when the owner ends the room. */
  roomClosed: 'room:closed',
  /* Sent to one person who is no longer a member (kicked or timed out). */
  roomRemoved: 'room:removed',
  notice: 'room:notice',
  /* Room details changed outside a socket action (e.g. someone saved it). */
  roomUpdated: 'room:updated',
  /* Sent to a guest waiting in the lobby. */
  lobbyState: 'lobby:state',
  joinAdmitted: 'join:admitted',
  joinRejected: 'join:rejected',
  codeUpdate: 'code:update',
  stdinUpdate: 'stdin:update',
  editRequested: 'edit:requested',
  editChanged: 'edit:changed',
  editDenied: 'edit:denied',
  runStarted: 'run:started',
  runResult: 'run:result',
  mediaState: 'media:state',
  rtcPeerReady: 'rtc:peer-ready',
  rtcSignal: 'rtc:signal',
  errorMessage: 'error:message',
} as const;
