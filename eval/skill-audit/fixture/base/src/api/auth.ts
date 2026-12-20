export interface User { id: string }

const tokens = new Map<string, User>([['dev-token', { id: 'u1' }]]);

export function userFromToken(header?: string): User | undefined {
  if (!header?.startsWith('Bearer ')) return undefined;
  return tokens.get(header.slice(7));
}
