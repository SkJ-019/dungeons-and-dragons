/** Accounts use names, not real email addresses; Supabase just needs something email-shaped. */
export const emailFor = (username: string) => `${username.trim().toLowerCase()}@players.example.com`;
