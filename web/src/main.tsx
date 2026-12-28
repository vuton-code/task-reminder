import { createRoot } from 'react-dom/client';
import { createClient } from '@supabase/supabase-js';
import { readConfig } from './config';
import { AuthController } from './auth';
import { App } from './App';
import './styles.css';
const root = createRoot(document.getElementById('root')!);
try {
  const config = readConfig(import.meta.env);
  const client = createClient(config.url, config.key, { auth: {
    flowType: 'pkce', detectSessionInUrl: false, persistSession: true, autoRefreshToken: true,
  } });
  const auth = new AuthController(client, window, import.meta.env.BASE_URL, config.url);
  root.render(<App auth={auth} client={client} />);
} catch {
  root.render(<main><h1>Projects Management Hub</h1><p role="alert">The pilot connection is not configured yet. Please contact the site administrator.</p></main>);
}
