/**
 * Public API surface for the frozen REST/WS contract.
 * P1 core (auth/conversations/messages + ws) and P2 (friends/pending/presence +
 * friends query hooks). The ws/socket reconnect client lands in a follow-up PR.
 */
export * from './client';
export * from './endpoints';
export * from './schemas/common';
export * from './schemas/auth';
export * from './schemas/conversations';
export * from './schemas/messages';
export * from './schemas/friends';
export * from './schemas/profile';
export * from './ws/events';
export * from './ws/outbound';
export * from './hooks/useFriends';
export * from './hooks/useSecretRoom';
export * from './hooks/useProfile';
