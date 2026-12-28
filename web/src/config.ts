export function readConfig(values: Record<string, unknown>) {
  const url = String(values.VITE_SUPABASE_URL ?? '');
  const key = String(values.VITE_SUPABASE_PUBLISHABLE_KEY ?? '');
  const parsed = new URL(url);
  const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if ((!local && parsed.protocol !== 'https:') || !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
    throw new Error('Invalid public Supabase URL');
  if (!/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key)) throw new Error('Use a Supabase publishable key');
  return { url: parsed.origin, key };
}
