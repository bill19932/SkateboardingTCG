const { WebSocketServer } = require('ws');
const { createClient } = require('@supabase/supabase-js');
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 3001;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY env vars');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

// In-memory rooms map for active websockets (roomId -> Set(ws))
const rooms = new Map();

const server = http.createServer();
const wss = new WebSocketServer({ server });

function broadcastToRoom(roomId, data, except) {
  const set = rooms.get(roomId);
  if (!set) return;
  const json = JSON.stringify(data);
  for (const c of set) {
    if (c.readyState === c.OPEN && c !== except) c.send(json);
  }
}

wss.on('connection', (ws) => {
  ws.id = crypto.randomUUID();
  ws.isHost = false;
  ws.room = null;
  ws.seat = null;
  ws.token = null;

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      await handleMessage(ws, msg);
    } catch (err) {
      console.warn('ws parse error', err);
    }
  });

  ws.on('close', async () => {
    try {
      if (!ws.room) return;
      const set = rooms.get(ws.room);
      if (!set) return;
      set.delete(ws);

      const remaining = Array.from(set).filter(c => c && c.readyState === c.OPEN);
      broadcastToRoom(ws.room, { type: 'player_left', clientId: ws.id, seat: ws.seat ?? null });

      if (remaining.length === 0) {
        rooms.delete(ws.room);
        return;
      }

      if (ws.isHost) {
        const newHost = remaining[0];
        newHost.isHost = true;
        // swap seats and persist via Supabase
        try {
          const { data } = await supabase.from('games').select('state').eq('room_id', ws.room).single();
          const state = data?.state || {};
          const players = (state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];
          while (players.length < 2) players.push(null);
          const oldHostSeat = ws.seat ?? 0;
          const newHostSeat = newHost.seat ?? 1;
          try {
            const tmp = players[oldHostSeat];
            players[oldHostSeat] = players[newHostSeat] || null;
            players[newHostSeat] = tmp || null;
          } catch (e) { /* ignore */ }
          for (let i=0;i<players.length;i++) if (players[i] && typeof players[i] === 'object') players[i].seat = i;

          let persistedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };
          // if game already started, swap perspectives so host remains 'player'
          try {
            if (persistedState.__mpGameStarted) {
              const inc = { ...persistedState };
              const swapped = {
                playerDeck: inc.opponentDeck,
                playerHand: inc.opponentHand,
                playerDiscard: inc.opponentDiscard,
                playerSkaters: inc.opponentSkaters,
                playerObstacles: inc.opponentObstacles,
                playerProSkaters: inc.opponentProSkaters,
                opponentDeck: inc.playerDeck,
                opponentHand: inc.playerHand,
                opponentDiscard: inc.playerDiscard,
                opponentSkaters: inc.playerSkaters,
                opponentObstacles: inc.playerObstacles,
                opponentProSkaters: inc.playerProSkaters,
                trickLine: inc.trickLine || [],
                currentPlayer: inc.currentPlayer === 'player' ? 'opponent' : 'player',
                landedTricks: inc.landedTricks || [],
                usedObstaclesThisTurn: inc.usedObstaclesThisTurn || [],
                usedCardNamesThisTurn: inc.usedCardNamesThisTurn || [],
                usedCardNameCounts: inc.usedCardNameCounts || {},
              };
              swapped.__mpLobby = persistedState.__mpLobby;
              swapped.__mpGameStarted = persistedState.__mpGameStarted;
              persistedState = swapped;
            }
          } catch (e) { console.warn('swap perspective error', e); }

          await supabase.from('games').upsert({ room_id: ws.room, host_id: newHost.id, state: persistedState }, { onConflict: 'room_id' });

          newHost.seat = 0;
          for (const c of remaining) if (c !== newHost) c.seat = 1;

          broadcastToRoom(ws.room, { type: 'host_transferred', newHostClientId: newHost.id, newHostSeat: 0 });
          broadcastToRoom(ws.room, { type: 'state_update', state: persistedState });
        } catch (e) { console.warn('host transfer error', e); }
      }

      if (set.size === 0) rooms.delete(ws.room);
    } catch (err) { console.warn('ws close handler error', err); }
  });
});

async function handleMessage(ws, msg) {
  const type = msg.type;
  if (type === 'create_room') {
    const roomId = crypto.randomBytes(8).toString('hex');
    ws.room = roomId;
    ws.isHost = true;
    ws.seat = 0;
    ws.token = msg.token || null;

    let set = rooms.get(roomId);
    if (!set) { set = new Set(); rooms.set(roomId, set); }
    set.add(ws);

    const initialState = msg.state || {};
    initialState.__mpLobby = initialState.__mpLobby || { players: [] };
    initialState.__mpLobby.players[0] = { ...(initialState.__mpLobby.players[0]||{}), seat: 0, name: msg.name || null, token: msg.token || null, ready: false };

    await supabase.from('games').upsert({ room_id: roomId, host_id: ws.id, state: initialState }, { onConflict: 'room_id' });

    ws.send(JSON.stringify({ type: 'room_created', roomId }));
  } else if (type === 'join_room') {
    const { roomId } = msg;
    if (!roomId) { ws.send(JSON.stringify({ type: 'error', message: 'missing roomId' })); return; }

    let set = rooms.get(roomId);
    if (!set) { set = new Set(); rooms.set(roomId, set); }
    set.add(ws);
    ws.room = roomId;

    const { data } = await supabase.from('games').select('state').eq('room_id', roomId).single();
    const state = data?.state || {};
    const players = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];

    let assignedSeat = null;
    if (msg.token) {
      for (let i = 0; i < 2; i++) {
        const p = players[i];
        if (p && p.token && p.token === msg.token) { assignedSeat = i; break; }
      }
    }

    if (assignedSeat === null) {
      for (let i = 0; i < 2; i++) {
        const p = players[i];
        if (!p || !p.token) { assignedSeat = i; break; }
      }
    }
    if (assignedSeat === null) assignedSeat = 0;

    ws.seat = assignedSeat;
    ws.isHost = assignedSeat === 0;
    ws.token = msg.token || null;

    players[assignedSeat] = { ...(players[assignedSeat] || {}), seat: assignedSeat, name: msg.name || players[assignedSeat]?.name || null, token: msg.token || players[assignedSeat]?.token || null, ready: players[assignedSeat]?.ready || false };
    const updatedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };

    await supabase.from('games').upsert({ room_id: roomId, host_id: data?.host_id || ws.id, state: updatedState }, { onConflict: 'room_id' });

    ws.send(JSON.stringify({ type: 'joined', roomId, state: updatedState }));
    broadcastToRoom(roomId, { type: 'player_joined', clientId: ws.id, seat: assignedSeat }, ws);
  } else if (type === 'update_state') {
    const { roomId, state } = msg;
    if (!roomId || !state) return;
    await supabase.from('games').upsert({ room_id: roomId, state }, { onConflict: 'room_id' });
    broadcastToRoom(roomId, { type: 'state_update', state }, ws);
  } else if (type === 'play_move') {
    const { roomId, payload } = msg;
    if (!roomId || !payload) return;
    // Optionally persist moves to a moves table if desired
    broadcastToRoom(roomId, { type: 'move', payload, actorId: ws.id }, ws);
  } else if (type === 'get_state') {
    const { roomId } = msg;
    if (!roomId) return;
    const { data } = await supabase.from('games').select('state').eq('room_id', roomId).single();
    ws.send(JSON.stringify({ type: 'state', state: data?.state ?? null }));
  } else if (type === 'leave') {
    if (ws.room) {
      const set = rooms.get(ws.room);
      if (set) set.delete(ws);
      broadcastToRoom(ws.room, { type: 'player_left', clientId: ws.id, seat: ws.seat ?? null });
      ws.room = undefined;
    }
  }
}

server.on('request', (req, res) => { res.writeHead(200); res.end('OK'); });
server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)) );

server.listen(PORT, () => console.log('Supabase WS server listening on', PORT));
