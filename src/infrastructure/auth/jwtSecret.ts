/** The key that signs login tokens. There is no default, because a key in public code lets anyone forge a login. */
export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.trim() === '') {
    throw new Error('FATAL ERROR: JWT_SECRET environment variable is not set.');
  }
  return secret;
}
