// Skriver den lokale Supabase-adresse og den offentlige nøgle (til at bygge appen mod testdatabasen).
// Kør: node e2e/env.mjs >> $GITHUB_ENV
import { execSync } from 'node:child_process';
const raw = execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const env = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
console.log(`EXPO_PUBLIC_SUPABASE_URL=${env.API_URL}`);
console.log(`EXPO_PUBLIC_SUPABASE_KEY=${env.ANON_KEY}`);
