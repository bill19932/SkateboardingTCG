Netlify Deployment (Frontend)

1. Create a Netlify account and connect it to your GitHub repository.
2. In Netlify, choose "New site from Git" and select your repository and branch (main).
3. Build settings:
   - Build command: npm run build:client
   - Publish directory: dist/spa
4. Environment variables (set in Site > Build & deploy > Environment):
   - VITE_SUPABASE_URL = <your supabase url>
   - VITE_SUPABASE_ANON_KEY = <your anon key>
   - VITE_MULTIPLAYER_URL = <your supabase url>  # used by client/lib/multiplayer.ts
5. Deploy. Netlify will provide a permanent URL (e.g., https://your-site.netlify.app).

Supabase notes:
- Ensure your Supabase games table exists (run multiplayer-server/supabase_schema.sql).
- Configure RLS/policies if you wish to require authentication for writes.

After deploy, open the Netlify URL in two different browsers to test create/join, ready, coin flip, reconnect, and host transfer.
