export interface AuthSession {
  id: string;
  tokenHash: string;
  username: string;
  expiresAt: Date;
  createdAt: Date;
  lastSeenAt: Date;
}

export interface AuthenticatedUser {
  username: string;
  sessionId: string;
}
