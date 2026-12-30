import { createContext, useContext } from 'react';

export const LinkToken = createContext<string | null>(null);

export function useLinkToken() {
  return useContext(LinkToken);
}

// Older emails used a query parameter. New links never send tokens to the server.
export function readLinkToken(hash: string, search: string) {
  return new URLSearchParams(hash.slice(1)).get('token') ?? new URLSearchParams(search).get('token');
}
