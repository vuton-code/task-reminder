import type { SupabaseClient } from '@supabase/supabase-js';
import { callbackURL, oauthResult, safeRoute, saveReturn, takeReturn } from './routes';
export type Profile = { id: string; display_name: string; timezone: string };
export type AuthState = { phase: 'loading' | 'signed-out' | 'ready' | 'error' | 'closed'; profile: Profile | null; email?: string; message: string };
export class AuthController {
  state: AuthState = { phase: 'loading', profile: null, message: '' };
  private listeners = new Set<() => void>();
  private startPromise?: Promise<void>;
  private generation = 0;
  private busy = false;
  private unsubscribe?: () => void;
  constructor(private client: SupabaseClient, private browser: Window, private base: string, private backendOrigin: string) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(state: AuthState) { this.state = state; this.listeners.forEach(fn => fn()); }
  start() { return this.startPromise ??= this.initialize(); }
  private async initialize() {
    try {
      const result = oauthResult(this.browser.location.href);
      if (result.isCallback) {
        const route = takeReturn(this.browser.sessionStorage);
        this.browser.history.replaceState(null, '', result.clean + '#' + route);
        if (result.registrationClosed) return this.showRegistrationClosed();
        if (result.failed || !result.code) throw new Error('callback');
        const { error } = await this.client.auth.exchangeCodeForSession(result.code);
        if (error?.code === 'signup_disabled') return this.showRegistrationClosed();
        if (error) throw error;
      }
      const { data } = this.client.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_OUT') {
          this.generation++;
          this.set({ phase: 'signed-out', profile: null, message: '' });
        } else if (!this.busy) queueMicrotask(() => { void this.refresh(); });
      });
      this.unsubscribe = () => data.subscription.unsubscribe();
      await this.refresh();
    } catch {
      this.set({ phase: 'error', profile: null, message: 'Sign-in could not be completed. Please try again.' });
    }
  }
  private showRegistrationClosed() {
    this.generation++;
    this.set({ phase: 'closed', profile: null,
      message: 'This pilot is open to existing testers only. Sign in with the Google account you used to join.' });
  }
  async refresh() {
    if (this.busy || this.state.phase === 'closed') return;
    const generation = ++this.generation;
    try {
      const { data, error } = await this.client.auth.getSession();
      if (error) throw error;
      if (!data.session) {
        if (generation === this.generation) this.set({ phase: 'signed-out', profile: null, message: '' });
        return;
      }
      // Cached identity never authorizes app access: the server verifies it on every RPC/read.
      const result = await this.client.rpc('bootstrap_profile');
      if (result.error || !result.data) throw result.error ?? new Error('Missing profile');
      const profile = result.data as Profile;
      if (typeof profile.id !== 'string' || typeof profile.display_name !== 'string' || typeof profile.timezone !== 'string') throw new Error('Invalid profile');
      const { user } = data.session;
      if (user.id !== profile.id || !user.email) throw new Error('Account mismatch');
      if (generation === this.generation) this.set({ phase: 'ready', profile, email: user.email, message: '' });
    } catch {
      if (generation === this.generation) this.set({ phase: 'error', profile: null,
        message: 'We could not verify your access. Check your connection and try again, or sign out.' });
    }
  }
  async signIn() {
    if (this.busy) return;
    this.busy = true; this.generation++;
    this.set({ phase: 'loading', profile: null, message: '' });
    try {
      saveReturn(this.browser.sessionStorage, safeRoute(this.browser.location.hash.slice(1)));
      const { data, error } = await this.client.auth.signInWithOAuth({ provider: 'google', options: {
        redirectTo: callbackURL(this.browser.location.origin, this.base), skipBrowserRedirect: true,
      } });
      if (error || !data.url) throw error ?? new Error('Missing redirect');
      const target = new URL(data.url);
      if (target.origin !== this.backendOrigin || target.pathname !== '/auth/v1/authorize' || target.searchParams.get('provider') !== 'google') throw new Error('Invalid redirect');
      this.browser.location.assign(target.href);
    } catch {
      this.set({ phase: 'error', profile: null, message: 'Google sign-in is unavailable. Please try again after setup is complete.' });
    } finally { this.busy = false; }
  }
  async signOut() {
    if (this.busy) return;
    this.busy = true; this.generation++;
    this.set({ phase: 'loading', profile: null, message: '' });
    try {
      const { data, error } = await this.client.auth.getSession();
      if (error) throw error;
      if (data.session) {
        // Revoke app access before SDK local sign-out, which can remove local tokens even on network failure.
        const revoked = await this.client.rpc('end_current_session');
        if (revoked.error) throw revoked.error;
      }
      const result = await this.client.auth.signOut({ scope: 'local' });
      this.browser.sessionStorage.removeItem('pilot.oauth.return');
      this.browser.history.replaceState(null, '', callbackURL(this.browser.location.origin, this.base));
      this.set({ phase: 'signed-out', profile: null, message: result.error ?
        'Application access has ended. Sign-out cleanup could not be confirmed.' : 'You have signed out.' });
    } catch {
      this.set({ phase: 'error', profile: null, message: 'Sign-out could not be confirmed. Reconnect and try signing out again.' });
    } finally { this.busy = false; }
  }
  dispose() { this.generation++; this.unsubscribe?.(); this.listeners.clear(); }
}
