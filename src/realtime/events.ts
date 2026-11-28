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
} as const;

export const SERVER_EVENTS = {
  roomState: 'room:state',
  participantJoined: 'participant:joined',
  participantLeft: 'participant:left',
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
