Overview

This document explains how to deploy the multiplayer WebSocket server to Render and configure Supabase to persist lobby/game state. It also shows the minimal frontend changes required to point the client at the hosted server.

What I added

- Dockerfile (multiplayer-server/Dockerfile)
- Render manifest (multiplayer-server/render.yaml)
- Example Node WebSocket server using Supabase for persistence (multiplayer-server/supabase-ws-server.js)
- Supabase SQL schema (multiplayer-server/supabase_schema.sql)

Prerequisites

- A Supabase project (you will need the SUPABASE_URL and SERVICE_ROLE_KEY)
- A Render account (https://render.com)
- Your repository hosted on GitHub (connected to Render) or you can deploy via Docker image

Supabase setup

1. Create a new Supabase project and note the Project URL (SUPABASE_URL) and the Service Role Key (SERVICE_ROLE_KEY) from Settings -> API.
2. Open the SQL editor and run multiplayer-server/supabase_schema.sql to create the games table.
3. (Optional) Create a moves table if you want to persist individual moves.

Render setup (deploy WebSocket server)

1. In Render, create a new Web Service.
2. Connect your GitHub repo and point to the branch (e.g., main). Use the path that contains this repo's multiplayer-server folder. The render.yaml I included automates this if you add it to the repo root; Render will read it.
3. Set Environment Variables for the service:
   - SUPABASE_URL = <your supabase url> (e.g. https://xxxx.supabase.co)
   - SUPABASE_SERVICE_KEY = <service_role_key>
   - PORT = 3001 (optional, server defaults to 3001)
4. Build & Deploy. The server uses Node (installing dependencies under code/multiplayer-server). The default start command runs supabase-ws-server.js.

If you prefer Docker deployment, use the provided Dockerfile at multiplayer-server/Dockerfile. Build an image and push to a registry, then deploy that image on Render.

Frontend changes

1. Point the client to the Render WebSocket server by setting VITE_MULTIPLAYER_URL in your frontend environment variables to the service URL, e.g.:
   VITE_MULTIPLAYER_URL="https://skate-multiplayer-ws.onrender.com"

2. The client WebSocket client (client/lib/multiplayer.ts) already uses VITE_MULTIPLAYER_URL when present. Ensure your frontend uses that env var during build.

3. Ensure your existing Supabase keys (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) remain set for client-side operations that require public realtime reads (if any). The server persists authoritative state in Supabase using the service role key.

Notes about behavior

- The server maintains an in-memory set of connected clients per room for real-time messages and uses Supabase games table for persistence and recovery.
- Reconnect tokens are supported: the client includes a token when creating/joining; the server matches existing players by token and reassigns seats.
- Host transfer: when the host disconnects or leaves, the server promotes the first remaining connected client to host, swaps seat entries in __mpLobby, and if a game has started, swaps perspective so the host is always the 'player' in the persisted state.
- Coin flip: expected to be performed by the host which updates __mpLobby.first in the persisted state, and server broadcasts state_update to all clients.

Testing locally before deploy

1. Create a .env file for your frontend with VITE_MULTIPLAYER_URL pointing to http://localhost:3001 and run your frontend dev server.
2. Start the server locally (cd code/multiplayer-server && npm ci && node supabase-ws-server.js) with SUPABASE_URL and SUPABASE_SERVICE_KEY set in your environment.
3. Open two browser windows, connect both to the same room code and exercise the flow: join, select decks, ready, host coin flip, start, refresh to test reconnect tokens, disconnect host to test host transfer.

Next steps I can do for you (optional)

- Add CI-friendly Render manifest to root if required.
- Replace the current prisma-based server/server/wsServer.ts with the Supabase implementation in this branch (if you want me to update code directly I can do that).
- Add automated integration tests that run two headless browser clients and exercise reconnect + host transfer.
