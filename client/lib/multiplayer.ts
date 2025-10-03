// Lightweight WebSocket client for multiplayer-server
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || import.meta.env.VITE_MULTIPLAYER_URL || '';
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { params: { events: ['realtime'] } } });

let currentRoom: string | null = null;
let playerName: string | null = null;
let clientToken: string | null = null;
let subscription: any = null;
let lastState: any = null;

const TOKEN_KEY = 'skate_reconnect_token';
function getOrCreateClientToken() {
  try {
    let t = localStorage.getItem(TOKEN_KEY);
    if (!t) {
      if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') t = (crypto as any).randomUUID();
      else t = 't-' + Math.random().toString(36).slice(2);
      localStorage.setItem(TOKEN_KEY, t);
    }
    return t;
  } catch (e) {
    return 't-' + Math.random().toString(36).slice(2);
  }
}

const stateHandlers: Array<(s:any)=>void> = [];
const actionHandlers: Array<(a:any)=>void> = [];
const eventHandlers: Array<(ev:{type:string, payload:any})=>void> = [];

function emitEvent(type:string, payload:any) {
  eventHandlers.forEach(h => { try { h({ type, payload }); } catch(e){} });
}

async function subscribeToRoom(roomId:string) {
  try {
    if (subscription) {
      try { await supabase.removeChannel(subscription); } catch (e) {}
      subscription = null;
    }
    const chan = supabase.channel(`room-${roomId}`);
    chan.on('postgres_changes', { event: '*', schema: 'public', table: 'games', filter: `room_id=eq.${roomId}` }, (payload) => {
      try {
        const newState = payload.record?.state ?? null;
        handleIncomingState(newState);
      } catch (e) { console.warn('handle room update error', e); }
    });
    subscription = chan.subscribe();
  } catch (e) { console.warn('subscribeToRoom error', e); }
}

function handleIncomingState(state:any) {
  try {
    if (!state) return;
    // notify state handlers
    stateHandlers.forEach(h => { try { h(state); } catch(e){} });

    // detect events by comparing with lastState
    try {
      const prevPlayers = (lastState && lastState.__mpLobby && Array.isArray(lastState.__mpLobby.players)) ? lastState.__mpLobby.players : [];
      const nextPlayers = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players : [];

      // player_joined / player_left based on token presence
      for (let i = 0; i < Math.max(prevPlayers.length, nextPlayers.length, 2); i++) {
        const prev = prevPlayers[i];
        const next = nextPlayers[i];
        if ((!prev || !prev.token) && next && next.token) {
          emitEvent('player_joined', { seat: i, player: next });
        }
        if (prev && prev.token && (!next || !next.token)) {
          emitEvent('player_left', { seat: i, player: prev });
        }
      }

      // host transfer: if seat 0 token changed
      const prevHostToken = prevPlayers[0]?.token;
      const nextHostToken = nextPlayers[0]?.token;
      if (prevHostToken !== nextHostToken) {
        emitEvent('host_transferred', { newHostSeat: 0, newHostToken: nextHostToken });
      }

      // last_action handling
      const lastActionPrev = lastState ? lastState.__last_action : undefined;
      const lastActionNext = state ? state.__last_action : undefined;
      if (JSON.stringify(lastActionPrev) !== JSON.stringify(lastActionNext) && lastActionNext) {
        actionHandlers.forEach(h => { try { h(lastActionNext); } catch(e){} });
      }
    } catch (e) { console.warn('state diff error', e); }

    lastState = state;
  } catch (e) { console.warn('handleIncomingState error', e); }
}

async function createRoom(initialState:any, name?:string) {
  try {
    clientToken = getOrCreateClientToken();
    const roomId = (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') ? (crypto as any).randomUUID().replace(/-/g, '').slice(0,12) : ('r-' + Math.random().toString(36).slice(2,10));
    currentRoom = roomId;
    playerName = name || null;

    const state = initialState || {};
    state.__mpLobby = state.__mpLobby || { players: [] };
    state.__mpLobby.players[0] = { ...(state.__mpLobby.players[0] || {}), seat: 0, name: playerName || null, token: clientToken, ready: false };

    await supabase.from('games').upsert({ room_id: roomId, host_id: clientToken, state }, { onConflict: 'room_id' });

    await subscribeToRoom(roomId);
    emitEvent('room_created', { roomId });
    emitEvent('joined', { roomId });
  } catch (e) { console.warn('createRoom error', e); emitEvent('error', { message: String(e) }); }
}

async function joinRoom(roomId:string, name?:string) {
  try {
    clientToken = getOrCreateClientToken();
    currentRoom = roomId;
    playerName = name || null;

    const { data, error } = await supabase.from('games').select('state, host_id').eq('room_id', roomId).maybeSingle();
    const state = data?.state || {};
    const hostId = data?.host_id || null;
    const players = (state && state.__mpLobby && Array.isArray(state.__mpLobby.players)) ? state.__mpLobby.players.slice() : [];

    // If room already has two occupied seats and this client token does not match an existing player, reject join
    const occupied = players.filter((p:any) => p && p.token).length;
    const matchesToken = clientToken && players.some((p:any) => p && p.token === clientToken);
    if (occupied >= 2 && !matchesToken) {
      emitEvent('error', { message: 'room_full', roomId });
      return;
    }

    // If game already started, only allow rejoin by matching token
    if (state && state.__mpGameStarted && !matchesToken) {
      emitEvent('error', { message: 'game_in_progress', roomId });
      return;
    }

    let assignedSeat: number | null = null;
    if (clientToken) {
      for (let i = 0; i < 2; i++) {
        const p = players[i];
        if (p && p.token && p.token === clientToken) { assignedSeat = i; break; }
      }
    }
    if (assignedSeat === null) {
      for (let i = 0; i < 2; i++) {
        const p = players[i];
        if (!p || !p.token) { assignedSeat = i; break; }
      }
    }
    if (assignedSeat === null) assignedSeat = 0;

    players[assignedSeat] = { ...(players[assignedSeat] || {}), seat: assignedSeat, name: playerName || players[assignedSeat]?.name || null, token: clientToken || players[assignedSeat]?.token || null, ready: players[assignedSeat]?.ready || false };
    const updatedState = { ...(state || {}), __mpLobby: { ...(state.__mpLobby || {}), players } };

    await supabase.from('games').upsert({ room_id: roomId, host_id: hostId || clientToken, state: updatedState }, { onConflict: 'room_id' });

    await subscribeToRoom(roomId);
    emitEvent('joined', { roomId });
  } catch (e) { console.warn('joinRoom error', e); emitEvent('error', { message: String(e) }); }
}

async function leaveRoom() {
  try {
    if (!currentRoom) return;
    // do not remove token so reconnect can reclaim
    if (subscription) { try { await supabase.removeChannel(subscription); } catch (e) {} subscription = null; }
    emitEvent('left', { roomId: currentRoom });
    currentRoom = null;
  } catch (e) { console.warn('leaveRoom error', e); }
}

async function emitAction(action:{ kind:string; data?:any }) {
  try {
    if (!currentRoom) return false;
    // attach actor token and timestamp
    const lastAction = { kind: action.kind, data: action.data, actorToken: clientToken, ts: Date.now() };
    // fetch current state
    const { data } = await supabase.from('games').select('state').eq('room_id', currentRoom).maybeSingle();
    const state = data?.state || {};
    const next = { ...(state || {}), __last_action: lastAction };
    await supabase.from('games').upsert({ room_id: currentRoom, state: next }, { onConflict: 'room_id' });
    return true;
  } catch (e) { console.warn('emitAction error', e); return false; }
}

async function emitLocalState(state:any) {
  try {
    if (!currentRoom) return false;
    await supabase.from('games').upsert({ room_id: currentRoom, state }, { onConflict: 'room_id' });
    return true;
  } catch (e) { console.warn('emitLocalState error', e); return false; }
}

function onStateUpdate(cb:(s:any)=>void) { stateHandlers.push(cb); }
function onRemoteAction(cb:(a:any)=>void) { actionHandlers.push(cb); }
function onEvent(cb:(ev:{type:string,payload:any})=>void) { eventHandlers.push(cb); }

function getSocketId() { return clientToken; }

// Compatibility helpers for older code that expects connect/disconnect
function connectMultiplayer() {
  // ensure token exists and supabase client ready
  try { clientToken = clientToken || getOrCreateClientToken(); emitEvent('connected', { token: clientToken }); } catch (e) { console.warn('connectMultiplayer error', e); }
}

async function disconnectMultiplayer() {
  try {
    if (subscription) { await supabase.removeChannel(subscription); subscription = null; }
    currentRoom = null;
    emitEvent('closed', null);
  } catch (e) { console.warn('disconnectMultiplayer error', e); }
}

export { connectMultiplayer, disconnectMultiplayer, createRoom, joinRoom, leaveRoom, emitAction, emitLocalState, onStateUpdate, onRemoteAction, onEvent, getSocketId };
export default { connectMultiplayer, disconnectMultiplayer, createRoom, joinRoom, leaveRoom, emitAction, emitLocalState, onStateUpdate, onRemoteAction, onEvent, getSocketId };
