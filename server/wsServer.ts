import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { prisma } from './prisma';
import crypto from 'crypto';

type Client = WebSocket & { id?: string; room?: string; isHost?: boolean; token?: string; seat?: number };

export function attachWSServer(server: http.Server, path: string = '/ws') {
  const wss = new WebSocketServer({ noServer: true });
  // rooms: roomId -> Set<Client>
  const rooms = new Map<string, Set<Client>>();

  function broadcastToRoom(roomId: string, data: any, except?: Client) {
    const set = rooms.get(roomId);
    if (!set) return;
    const json = JSON.stringify(data);
    for (const c of set) {
      if (c.readyState === WebSocket.OPEN && c !== except) c.send(json);
    }
  }

  wss.on('connection', (ws: Client) => {
    ws.id = crypto.randomUUID();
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
        // remove from room
        set.delete(ws);

        // prepare remaining clients
        const remaining = Array.from(set).filter((c) => c && c.readyState === WebSocket.OPEN) as Client[];

        // notify others someone left
        broadcastToRoom(ws.room, { type: 'player_left', clientId: ws.id, seat: ws.seat ?? null });

        // if room empty, cleanup
        if (remaining.length === 0) {
          rooms.delete(ws.room);
          return;
        }

        // If this client was host, transfer host to another client (pick first remaining)
        if (ws.isHost) {
          const newHost = remaining[0];
          try {
            // update newHost properties
            newHost.isHost = true;
            // swap seats so new host becomes seat 0
            const oldHostSeat = ws.seat ?? 0;
            const newHostSeat = newHost.seat ?? 1;

            // load persisted game state and swap players in __mpLobby if present
            const game = await prisma.game.findUnique({ where: { roomId: ws.room } });
            const state = (game && game.state) ? JSON.parse(JSON.stringify(game.state)) : {};
            const players = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];

            // ensure array length 2
            while (players.length < 2) players.push(null);

            // swap entries at indices oldHostSeat and newHostSeat
            try {
              const tmp = players[oldHostSeat];
              players[oldHostSeat] = players[newHostSeat] || null;
              players[newHostSeat] = tmp || null;
            } catch (e) {}

            // normalize seat indices inside player objects
            for (let i = 0; i < players.length; i++) {
              const p = players[i];
              if (p && typeof p === 'object') p.seat = i;
            }

            // If the game has already started, swap perspective so stored state remains oriented to the current host as 'player'
            let persistedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };
            try {
              if (persistedState && persistedState.__mpGameStarted) {
                const incoming = { ...persistedState };
                // perform perspective swap similar to client-side
                const swapped: any = {
                  playerDeck: incoming.opponentDeck,
                  playerHand: incoming.opponentHand,
                  playerDiscard: incoming.opponentDiscard,
                  playerSkaters: incoming.opponentSkaters,
                  playerObstacles: incoming.opponentObstacles,
                  playerProSkaters: incoming.opponentProSkaters,
                  opponentDeck: incoming.playerDeck,
                  opponentHand: incoming.playerHand,
                  opponentDiscard: incoming.playerDiscard,
                  opponentSkaters: incoming.playerSkaters,
                  opponentObstacles: incoming.playerObstacles,
                  opponentProSkaters: incoming.playerProSkaters,
                  trickLine: incoming.trickLine || [],
                  currentPlayer: incoming.currentPlayer === 'player' ? 'opponent' : 'player',
                  landedTricks: incoming.landedTricks || [],
                  usedObstaclesThisTurn: incoming.usedObstaclesThisTurn || [],
                  usedCardNamesThisTurn: incoming.usedCardNamesThisTurn || [],
                  usedCardNameCounts: incoming.usedCardNameCounts || {},
                };
                // preserve meta keys like __mpLobby and __mpGameStarted
                swapped.__mpLobby = persistedState.__mpLobby;
                swapped.__mpGameStarted = persistedState.__mpGameStarted;
                persistedState = swapped;
              }
            } catch (e) { console.warn('swap perspective error', e); }

            // persist updated state and update hostId
            await prisma.game.upsert({ where: { roomId: ws.room }, update: { state: persistedState, hostId: newHost.id, updatedAt: new Date() }, create: { roomId: ws.room, hostId: newHost.id, state: persistedState } });

            // update ws seat assignments in-memory for remaining clients
            newHost.seat = 0;
            // any other remaining client should have seat 1
            for (const c of remaining) {
              if (c !== newHost) c.seat = 1;
            }

            // notify room of new host and send updated state
            broadcastToRoom(ws.room, { type: 'host_transferred', newHostClientId: newHost.id, newHostSeat: 0 });
            broadcastToRoom(ws.room, { type: 'state_update', state: persistedState });
          } catch (e) {
            console.warn('host transfer error', e);
          }
        }

        // if no clients left after deletion, remove room
        if (set.size === 0) rooms.delete(ws.room);
      } catch (err) {
        console.warn('ws close handler error', err);
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    if (!request.url) return socket.destroy();
    if (!request.url.startsWith(path)) return socket.destroy();
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  async function handleMessage(ws: Client, msg: any) {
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

      // prepare initial state including mp lobby with host token
      const initialState = msg.state || {};
      initialState.__mpLobby = initialState.__mpLobby || { players: [] };
      initialState.__mpLobby.players[0] = { ...(initialState.__mpLobby.players[0] || {}), seat: 0, name: msg.name || null, token: msg.token || null, ready: false };

      // create DB record
      await prisma.game.create({ data: { roomId, hostId: ws.id, state: initialState, status: 'open' } });

      ws.send(JSON.stringify({ type: 'room_created', roomId }));
    } else if (type === 'join_room') {
      const { roomId } = msg;
      if (!roomId) { ws.send(JSON.stringify({ type: 'error', message: 'missing roomId' })); return; }
      let set = rooms.get(roomId);
      if (!set) { set = new Set(); rooms.set(roomId, set); }
      set.add(ws);
      ws.room = roomId;

      // fetch existing game state if any
      const game = await prisma.game.findUnique({ where: { roomId } });
      const state = game?.state || {};
      const players = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];

      // try to match by reconnect token if provided
      let assignedSeat: number | null = null;
      if (msg.token) {
        for (let i = 0; i < 2; i++) {
          const p = players[i];
          if (p && p.token && p.token === msg.token) { assignedSeat = i; break; }
        }
      }

      // if no match, find an empty seat (no token)
      if (assignedSeat === null) {
        for (let i = 0; i < 2; i++) {
          const p = players[i];
          if (!p || !p.token) { assignedSeat = i; break; }
        }
      }

      // default to seat 0 if nothing else
      if (assignedSeat === null) assignedSeat = 0;

      ws.seat = assignedSeat;
      ws.isHost = assignedSeat === 0;
      ws.token = msg.token || null;

      // ensure players array reflects assignment
      players[assignedSeat] = { ...(players[assignedSeat] || {}), seat: assignedSeat, name: msg.name || players[assignedSeat]?.name || null, token: msg.token || players[assignedSeat]?.token || null, ready: players[assignedSeat]?.ready || false };
      const updatedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };

      // persist updated state
      await prisma.game.upsert({ where: { roomId }, update: { state: updatedState, updatedAt: new Date() }, create: { roomId, hostId: game?.hostId || ws.id, state: updatedState } });

      ws.send(JSON.stringify({ type: 'joined', roomId, state: updatedState }));
      broadcastToRoom(roomId, { type: 'player_joined', clientId: ws.id, seat: assignedSeat }, ws);
    } else if (type === 'update_state') {
      const { roomId, state } = msg;
      if (!roomId || !state) return;
      // persist state
      await prisma.game.upsert({ where: { roomId }, update: { state, updatedAt: new Date() }, create: { roomId, state } });
      broadcastToRoom(roomId, { type: 'state_update', state }, ws);
    } else if (type === 'play_move') {
      const { roomId, payload } = msg;
      if (!roomId || !payload) return;
      // store move
      await prisma.move.create({ data: { gameId: roomId, actorId: ws.id, payload } });
      broadcastToRoom(roomId, { type: 'move', payload, actorId: ws.id }, ws);
    } else if (type === 'get_state') {
      const { roomId } = msg;
      if (!roomId) return;
      const game = await prisma.game.findUnique({ where: { roomId } });
      ws.send(JSON.stringify({ type: 'state', state: game?.state ?? null }));
    } else if (type === 'leave') {
      try {
        if (!ws.room) return;
        const set = rooms.get(ws.room);
        if (!set) return;
        set.delete(ws);
        const remaining = Array.from(set).filter((c) => c && c.readyState === WebSocket.OPEN) as Client[];
        broadcastToRoom(ws.room, { type: 'player_left', clientId: ws.id, seat: ws.seat ?? null });
        // if no one remains, cleanup
        if (remaining.length === 0) { rooms.delete(ws.room); ws.room = undefined; return; }
        // if leaving client was host, transfer host
        if (ws.isHost) {
          const newHost = remaining[0];
          try {
            newHost.isHost = true;
            const oldHostSeat = ws.seat ?? 0;
            const newHostSeat = newHost.seat ?? 1;

            const game = await prisma.game.findUnique({ where: { roomId: ws.room } });
            const state = (game && game.state) ? JSON.parse(JSON.stringify(game.state)) : {};
            const players = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];
            while (players.length < 2) players.push(null);
            try {
              const tmp = players[oldHostSeat];
              players[oldHostSeat] = players[newHostSeat] || null;
              players[newHostSeat] = tmp || null;
            } catch (e) {}
            for (let i = 0; i < players.length; i++) { const p = players[i]; if (p && typeof p === 'object') p.seat = i; }

            let persistedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };
            try {
              if (persistedState && persistedState.__mpGameStarted) {
                const incoming = { ...persistedState };
                const swapped: any = {
                  playerDeck: incoming.opponentDeck,
                  playerHand: incoming.opponentHand,
                  playerDiscard: incoming.opponentDiscard,
                  playerSkaters: incoming.opponentSkaters,
                  playerObstacles: incoming.opponentObstacles,
                  playerProSkaters: incoming.playerProSkaters,
                  opponentDeck: incoming.playerDeck,
                  opponentHand: incoming.playerHand,
                  opponentDiscard: incoming.playerDiscard,
                  opponentSkaters: incoming.playerSkaters,
                  opponentObstacles: incoming.playerObstacles,
                  opponentProSkaters: incoming.playerProSkaters,
                  trickLine: incoming.trickLine || [],
                  currentPlayer: incoming.currentPlayer === 'player' ? 'opponent' : 'player',
                  landedTricks: incoming.landedTricks || [],
                  usedObstaclesThisTurn: incoming.usedObstaclesThisTurn || [],
                  usedCardNamesThisTurn: incoming.usedCardNamesThisTurn || [],
                  usedCardNameCounts: incoming.usedCardNameCounts || {},
                };
                swapped.__mpLobby = persistedState.__mpLobby;
                swapped.__mpGameStarted = persistedState.__mpGameStarted;
                persistedState = swapped;
              }
            } catch (e) { console.warn('swap perspective error', e); }

            await prisma.game.upsert({ where: { roomId: ws.room }, update: { state: persistedState, hostId: newHost.id, updatedAt: new Date() }, create: { roomId: ws.room, hostId: newHost.id, state: persistedState } });

            newHost.seat = 0;
            for (const c of remaining) { if (c !== newHost) c.seat = 1; }

            broadcastToRoom(ws.room, { type: 'host_transferred', newHostClientId: newHost.id, newHostSeat: 0 });
            broadcastToRoom(ws.room, { type: 'state_update', state: persistedState });
          } catch (e) { console.warn('host transfer error', e); }
        }

        ws.room = undefined;
      } catch (err) { console.warn('leave handler error', err); }
    }
  }

  console.log('WSS attached on path', path);
}

export default attachWSServer;
