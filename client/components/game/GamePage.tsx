import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ALL_CARDS, AnyCard, RuntimeCard, TrickCard, createCard, shuffle, SKATER_IMAGE_MAP, buildPresetAnyByStyle } from "@/lib/skate/cards";
import { CardView } from "./Card";
import { DeckBuilder, makeRuntime } from "./DeckBuilder";
import Rules from "./Rules";
import { motion } from 'framer-motion';
import { emitAction, createRoom, joinRoom, leaveRoom, connectMultiplayer, disconnectMultiplayer, emitLocalState, onStateUpdate, onRemoteAction, onEvent } from '@/lib/multiplayer';
import { useIsMobile } from '@/hooks/use-mobile';
import { isGrindText, isGrindableText } from '@/lib/skate/grind';
import { sanitizeText } from '@/lib/utils';

// Helper: treat explicit grindable property as authoritative, falling back to effect/name text matching
function cardIsGrindable(c: any) {
  try { if (c && (c as any).grindable === true) return true; } catch (e) {}
  try { return isGrindableText(String((c && (c.name || '') + ' ' + (c && c.effect || '')).toUpperCase())); } catch (e) { return false; }
}

const STORAGE_KEY = "skate_custom_deck_ids";
const SLOTS_KEY = "skate_saved_decks_slots"; // mirrors DeckBuilder slots

type GameState = {
  playerDeck: RuntimeCard[];
  playerHand: RuntimeCard[];
  playerDiscard: RuntimeCard[];
  playerSkaters: RuntimeCard[]; // only skaters
  playerObstacles: RuntimeCard[]; // only obstacles
  playerProSkaters: RuntimeCard[];
  opponentSkaters: RuntimeCard[];
  opponentObstacles: RuntimeCard[];
  opponentProSkaters: RuntimeCard[];
  opponentHand: RuntimeCard[];
  opponentDeck: RuntimeCard[];
  opponentDiscard: RuntimeCard[];
  trickLine: RuntimeCard[]; // tricks in sequence
  currentPlayer: "player" | "opponent";
  playedSkater: boolean;
  playedObstacle: boolean;
  opponentPlayedSkater?: boolean;
  opponentPlayedObstacle?: boolean;
  landedTricks: RuntimeCard[]; // tricks that landed this sequence
  skatersUsedThisTurn: string[]; // uniqueIds of skaters that performed a line this turn
  usedObstaclesThisTurn: string[]; // uniqueIds of obstacles activated this turn
  usedCardNamesThisTurn: string[]; // card NAMES used/fetched from discard or played this turn
  usedCardNameCounts: { [name: string]: number }; // how many times a name was fetched from deck this turn
  playerHadSkater: boolean;
  opponentHadSkater: boolean;
  __shinnerUsedThisTurn?: boolean;
};

function loadSavedDeck(): AnyCard[] | null {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved) return null;
  try {
    const ids: number[] = JSON.parse(saved);
    const uniqueIds = Array.from(new Set(ids || []));
    const out = uniqueIds.map((id) => ALL_CARDS.find((c) => c.id === id)).filter(Boolean) as AnyCard[];
    // Validate saved deck does not contain skaters/obstacles outside the strict default allowed lists
    const allowedSkaters = [
      'TONY HAWK',
      'RODNEY MULLEN',
      'JAKE BROWN',
      'ISAMU YAMAMOTO',
      'JONNY GEIGER',
      'STEVE CABALLERO',
      'PER WELINDER',
    ];
    const allowedObstacles = [
      'FLATGROUND',
      'VERT',
      'FLATGROUND ON A VERT RAMP',
      'DIY WOODEN RAMP',
      'JENKY STREET SPOT',
      'FLATBAR',
      'MINI RAMP',
      'KICKER',
    ];
    const hasInvalid = out.some((c) => {
      if (c.type === 'skater') return !allowedSkaters.includes(String(c.name).toUpperCase());
      if (c.type === 'obstacle') return !allowedObstacles.includes(String(c.name).toUpperCase());
      return false;
    });
    if (hasInvalid) {
      try { localStorage.removeItem(STORAGE_KEY); } catch {}
      return null;
    }

    if (out.length >= 40 && out.length <= 60) return out;
    return null;
  } catch {
    return null;
  }
}

function Section({ title, className, children, style }: { title: string; className?: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div className={"rounded-xl border-2 p-3 ring-1 ring-black/80 " + (className ?? "")} style={style}>
      <h2 className="text-center text-lg font-semibold mb-2">{title}</h2>
      {children}
    </div>
  );
}

// Build a stronger, more consistent opponent deck (used on new games)
function finalizeOpponentChosen(chosen: AnyCard[]): AnyCard[] {
  // Ensure only one copy per base card id exists in the chosen pool.
  const seen = new Set<number>();
  const unique: AnyCard[] = [];
  for (const c of chosen) {
    if (!seen.has(c.id)) { seen.add(c.id); unique.push(c); }
  }
  // If we have fewer than 60 unique cards, fill from ALL_CARDS with cards not yet included
  if (unique.length < 60) {
    for (const c of ALL_CARDS) {
      if (unique.length >= 60) break;
      if (!seen.has(c.id)) { seen.add(c.id); unique.push(c); }
    }
  }
  return unique.slice(0,60);
}

function buildFlatVertOpponentDeck(): RuntimeCard[] {
  // Build a competitive Flat/Vert focused 60-card deck
  const chosen: AnyCard[] = [];
  const skatersAll = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style||'').includes('F') || (c.style||'').includes('V')));
  const skaters = skatersAll.slice(0, 6);
  chosen.push(...skaters);

  const obsPool = ALL_CARDS.filter((c) => c.type === 'obstacle' && ((c.style||'').includes('F') || (c.style||'').includes('V')));
  obsPool.sort((a:any,b:any) => {
    const va = String(a.effect||'').includes('X3') || String(a.effect||'').includes('X4') ? 10 : 0;
    const vb = String(b.effect||'').includes('X3') || String(b.effect||'').includes('X4') ? 10 : 0;
    const ga = cardIsGrindable(a);
    const gb = cardIsGrindable(b);
    return (vb + (gb?1:0)) - (va + (ga?1:0));
  });
  chosen.push(...obsPool.slice(0, 8));

  const bailsAll = ALL_CARDS.filter((c) => c.type === 'bail');
  chosen.push(...bailsAll.slice(0, 8));

  const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
  chosen.push(...searchesAll.slice(0, 6));

  const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');
  const tricksSorted = tricksAll.slice().sort((a:any,b:any) => (b.points ?? 0) - (a.points ?? 0) || (a.flips ?? 0) - (b.flips ?? 0));
  while (chosen.length < 60) {
    const t = tricksSorted[(chosen.length - (6+8+8+6)) % tricksSorted.length] || tricksSorted[Math.floor(Math.random()*tricksSorted.length)];
    chosen.push(t);
  }
  const final = finalizeOpponentChosen(chosen);
  const runtime = final.map(createCard);
  return shuffle(runtime);
}

function buildStreetParkOpponentDeck(): RuntimeCard[] {
  // Build a competitive Street/Park focused 60-card deck
  const chosen: AnyCard[] = [];
  const skatersAll = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style||'').includes('S') || (c.style||'').includes('P')));
  const skaters = skatersAll.slice(0, 6);
  chosen.push(...skaters);

  const obsPool = ALL_CARDS.filter((c) => c.type === 'obstacle' && ((c.style||'').includes('S') || (c.style||'').includes('P')));
  obsPool.sort((a:any,b:any) => {
    const va = String(a.effect||'').includes('X3') || String(a.effect||'').includes('X4') ? 10 : 0;
    const vb = String(b.effect||'').includes('X3') || String(b.effect||'').includes('X4') ? 10 : 0;
    const ga = cardIsGrindable(a);
    const gb = cardIsGrindable(b);
    return (vb + (gb?1:0)) - (va + (ga?1:0));
  });
  chosen.push(...obsPool.slice(0, 8));

  const bailsAll = ALL_CARDS.filter((c) => c.type === 'bail');
  chosen.push(...bailsAll.slice(0, 8));

  const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
  chosen.push(...searchesAll.slice(0, 6));

  const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');
  const tricksSorted = tricksAll.slice().sort((a:any,b:any) => (b.points ?? 0) - (a.points ?? 0) || (a.flips ?? 0) - (b.flips ?? 0));
  while (chosen.length < 60) {
    const t = tricksSorted[(chosen.length - (6+8+8+6)) % tricksSorted.length] || tricksSorted[Math.floor(Math.random()*tricksSorted.length)];
    chosen.push(t);
  }
  const final = finalizeOpponentChosen(chosen);
  const runtime = final.map(createCard);
  return shuffle(runtime);
}

// New AI deck builders: Freestyle, Street, Park, Vert
function buildAIDeckByStyle(styleChar: 'F'|'S'|'P'|'V'): RuntimeCard[] {
  const chosen: AnyCard[] = [];
  // Skaters: prioritize those matching the style
  const skatersAll = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style||'').includes(styleChar)));
  chosen.push(...skatersAll.slice(0,6));

  // Obstacles: pick 9 matching style, prefer high multiplier/grindable
  const obsPool = ALL_CARDS.filter((c) => c.type === 'obstacle' && ((c.style||'').includes(styleChar)));
  obsPool.sort((a:any,b:any) => {
    const va = String(a.effect||'').includes('X3') || String(a.effect||'').includes('X4') ? 10 : 0;
    const vb = String(b.effect||'').includes('X3') || String(b.effect||'').includes('X4') ? 10 : 0;
    const ga = cardIsGrindable(a);
    const gb = cardIsGrindable(b);
    return (vb + (gb?1:0)) - (va + (ga?1:0));
  });
  chosen.push(...obsPool.slice(0,9));

  // Tricks: pick top ~15 tricks by points/flips
  const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');
  const tricksSorted = tricksAll.slice().sort((a:any,b:any) => (b.points ?? 0) - (a.points ?? 0) || (a.flips ?? 0) - (b.flips ?? 0));
  chosen.push(...tricksSorted.slice(0,15));

  // Fill remaining with bails and searches (prioritize bails)
  const bailsAll = ALL_CARDS.filter((c) => c.type === 'bail');
  const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
  const rest = [...bailsAll.slice(0, 30), ...searchesAll.slice(0, 30)];
  let idx = 0;
  while (chosen.length < 60) {
    chosen.push(rest[idx++ % rest.length]);
  }
  const final = finalizeOpponentChosen(chosen);
  return shuffle(final.map(createCard));
}

function buildFlatgroundAIDeck(): RuntimeCard[] { return buildAIDeckByStyle('F'); }
function buildStreetAIDeck(): RuntimeCard[] { return buildAIDeckByStyle('S'); }
function buildParkAIDeck(): RuntimeCard[] { return buildAIDeckByStyle('P'); }
function buildVertAIDeck(): RuntimeCard[] { return buildAIDeckByStyle('V'); }

function buildStrongOpponentDeck(): RuntimeCard[] {
  // Desired structure: ~6 skaters, ~8 obstacles, ~8 bail, ~8 search, rest tricks up to 60
  const chosen: AnyCard[] = [];

  // 1) Skaters: choose up to 6 varied skaters (prefer aggressive street/park types)
  const skatersAll = ALL_CARDS.filter((c) => c.type === 'skater');
  const skatersPrefer = skatersAll.filter((s) => /NYJAH|TONY|ANDREW|RILEY|JIMMY|JONNY|ISAMU|GEO/i.test(String(s.name))); // try to prioritize known strong skaters if present
  const skatersPool = skatersPrefer.length ? skatersPrefer.concat(skatersAll) : skatersAll;
  const pickSkaters = Array.from(new Set(skatersPool)).slice(0, 6);
  chosen.push(...pickSkaters);

  // 2) Obstacles: choose 8 obstacles favoring Street/Park/Vert and good multipliers
  const obsPool = ALL_CARDS.filter((c) => c.type === 'obstacle' && /S|P|V|F/.test(String(c.style || '')));
  // prefer grindable and higher multiplier obstacles first
  obsPool.sort((a:any,b:any) => {
    const va = String(a.effect||'').includes('X3') || String(a.effect||'').includes('X4') ? 10 : 0;
    const vb = String(b.effect||'').includes('X3') || String(b.effect||'').includes('X4') ? 10 : 0;
    const ga = cardIsGrindable(a);
    const gb = cardIsGrindable(b);
    return (vb + (gb?1:0)) - (va + (ga?1:0));
  });
  const pickObs = obsPool.slice(0, 8);
  chosen.push(...pickObs);

  // 3) Bails: pick 8 reliable bails (instants prioritized)
  const bailsAll = ALL_CARDS.filter((c) => c.type === 'bail');
  const bailPref = bailsAll.slice(0, 8);
  chosen.push(...bailPref);

  // 4) Searches: pick 8 search cards
  const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
  chosen.push(...searchesAll.slice(0, 8));

  // 5) Tricks: fill remaining slots up to 60 using a curated trick pool (high points, useful effects)
  const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');
  const tricksSorted = tricksAll.slice().sort((a:any,b:any) => (b.points ?? 0) - (a.points ?? 0) || (a.flips ?? 0) - (b.flips ?? 0));
  // include a diverse set of reliable tricks first
  const preferredTricks = tricksSorted.slice(0, 30);
  while (chosen.length < 60) {
    // cycle through preferred tricks and then fill with rest
    const t = preferredTricks[chosen.length % preferredTricks.length] || tricksSorted[Math.floor(Math.random()*tricksSorted.length)];
    chosen.push(t);
  }

  // Replace one trick with Sledge Hammer and Massive Toe Drag for interaction if present
  const sledge = ALL_CARDS.find((c) => c.id === 100);
  if (sledge) {
    const idx = chosen.findIndex((c) => c.type === 'trick');
    if (idx !== -1) chosen[idx] = sledge;
  }
  const massive = ALL_CARDS.find((c) => c.id === 101);
  if (massive) {
    const idx2 = chosen.findIndex((c) => c.type === 'trick' && (c.id !== 100));
    if (idx2 !== -1) chosen[idx2] = massive;
  }

  // Create runtime cards and shuffle
  const final = finalizeOpponentChosen(chosen);
  const runtime = final.map(createCard);
  return shuffle(runtime);
}

function createEmptyGameState(): GameState {
  return {
    playerDeck: [],
    playerHand: [],
    playerDiscard: [],
    playerSkaters: [],
    playerObstacles: [],
    playerProSkaters: [],
    opponentSkaters: [],
    opponentObstacles: [],
    opponentProSkaters: [],
    opponentHand: [],
    opponentDeck: [],
    opponentDiscard: [],
    trickLine: [],
    currentPlayer: "player",
    playedSkater: false,
    playedObstacle: false,
    opponentPlayedSkater: false,
    opponentPlayedObstacle: false,
    landedTricks: [],
    skatersUsedThisTurn: [],
    usedObstaclesThisTurn: [],
    usedCardNamesThisTurn: [],
    usedCardNameCounts: {},
    playerHadSkater: false,
    opponentHadSkater: false,
  } as GameState;
}

export function GamePage() {
  const [tab, setTab] = useState<"game" | "deck" | "rules" | "bot" | "multiplayer">("game");

  // Multiplayer lobby state
  const [mpName, setMpName] = useState<string>('');
  const [mpRoomInput, setMpRoomInput] = useState<string>('');
  const [mpRoomCode, setMpRoomCode] = useState<string | null>(null);
  const [mpStatus, setMpStatus] = useState<'idle'|'creating'|'waiting'|'joined'|'error'>('idle');
  const mpIsHostRef = useRef<boolean>(false);
  const clientTokenRef = useRef<string>(() => {
    try {
      const K = 'skate_reconnect_token';
      let t = localStorage.getItem(K);
      if (!t) {
        if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') t = (crypto as any).randomUUID();
        else t = 't-' + Math.random().toString(36).slice(2);
        localStorage.setItem(K, t);
      }
      return t;
    } catch (e) {
      return 't-' + Math.random().toString(36).slice(2);
    }
  });
  const mpStateEmitTimerRef = useRef<number | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [state, setState] = useState<GameState>(() => createEmptyGameState());
  const [multiplayerActive, setMultiplayerActive] = useState(false);
  // Deck selection: four style presets (ai_flat, ai_street, ai_park, ai_vert)
  const [selectedDeck, setSelectedDeck] = useState<'ai_flat'|'ai_street'|'ai_park'|'ai_vert'>(() => 'ai_vert');
  const [showDeckDropdown, setShowDeckDropdown] = useState(false);
  const [showOppDeckDropdown, setShowOppDeckDropdown] = useState(false);
  const resolvingObstaclesRef = useRef<Set<string>>(new Set());

  function deckLabel(opt: string) {
    if (opt === 'slot1' || opt === 'slot2' || opt === 'slot3') {
      try {
        const raw = localStorage.getItem(SLOTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        const idx = opt === 'slot1' ? 0 : opt === 'slot2' ? 1 : 2;
        if (Array.isArray(parsed) && parsed[idx] && parsed[idx].name) return parsed[idx].name;
      } catch (e) { /* ignore */ }
      if (opt === 'slot1') return 'Deck 1';
      if (opt === 'slot2') return 'Deck 2';
      return 'Deck 3';
    }
    if (opt === 'ai_flat') return 'Freestyle';
    if (opt === 'ai_street') return 'Street';
    if (opt === 'ai_park') return 'Park';
    if (opt === 'ai_vert') return 'Vert';
    return String(opt);
  }

  // Undo/Redo history: store previous states so player can step back and forward
  const historyRef = useRef<GameState[]>([]);
  const redoRef = useRef<GameState[]>([]);
  const lastStateRef = useRef<GameState>(state);
  const isUndoingRef = useRef(false);
  const mountedRef = useRef(false);
  const initialAutoLoadedRef = useRef<boolean>(false);

  // Clear any player-saved custom decks and slots on mount (user requested removing saved player decks)
  useEffect(() => {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(SLOTS_KEY);
      // notify other components
      try { window.dispatchEvent(new CustomEvent('skate_slots_changed', { detail: [] })); } catch(e) {}
      try { window.dispatchEvent(new CustomEvent('skate_deck_changed', { detail: [] })); } catch(e) {}
    } catch (err) {}
  }, []);

  // Multiplayer lobby state (players join, select decks, ready)
  const [mpLobby, setMpLobby] = useState<{ players: Array<{ name?:string; deckOption?: string; ready?: boolean }>; started?: boolean; first?: string | null } | null>(null);

  // Register multiplayer callbacks once
  useEffect(() => {
    try {
      onStateUpdate((s) => {
        try {
          // If server sent a multiplayer lobby object, adopt it
          if (s && typeof s === 'object' && (s.__mpLobby || s.__mpGameStarted)) {
            if (s.__mpLobby) {
              try { setMpLobby(s.__mpLobby || null);
                // If we don't have a localSeat yet, attempt to reclaim by token or claim an empty seat (guest/late-join)
                try {
                  const remoteLobby = s.__mpLobby || { players: [] };
                  const playersArr = remoteLobby.players || [];
                  const clientToken = clientTokenRef.current;
                  // try to find matching token first
                  let matchedSeat: number | null = null;
                  for (let si = 0; si < 2; si++) {
                    const p = playersArr[si];
                    if (p && p.token && clientToken && p.token === clientToken) { matchedSeat = si; break; }
                  }
                  if (matchedSeat != null) {
                    setLocalSeat(matchedSeat);
                    mpIsHostRef.current = (matchedSeat === 0);
                  } else if (localSeat == null && !mpIsHostRef.current) {
                    // find empty seat (player entry missing or no token)
                    let emptySeat: number | null = null;
                    for (let si = 0; si < 2; si++) {
                      const p = playersArr[si];
                      if (!p || !p.token) { emptySeat = si; break; }
                    }
                    if (emptySeat != null) {
                      setLocalSeat(emptySeat);
                      // claim seat by emitting lobby update and include our reconnect token
                      const claimPlayers = (playersArr || []).slice();
                      claimPlayers[emptySeat] = { seat: emptySeat, name: mpName || `Player ${emptySeat+1}`, deckOption: selectedDeck, ready: false, token: clientToken };
                      try { updateMpLobby({ players: claimPlayers }); } catch(e) { console.warn('claim seat emit failed', e); }
                    }
                  }
                  // If server provided a first/winner seat for the lobby, show coin modal
                  try {
                    const fs = (s.__mpLobby && typeof s.__mpLobby.first !== 'undefined') ? s.__mpLobby.first : null;
                    if (fs !== null && typeof fs === 'number') {
                      setMpCoinModal({ open: true, winnerSeat: fs });
                    }
                  } catch(e) {}
                } catch(e) {}
              } catch (e) {}
            }
            // If server sent a started game state, adopt or swap perspective
            if (s.__mpGameStarted) {
              // full game state may be included; detect whether this client is host (mpIsHostRef.current)
              const incomingGame: any = { ...s };
              // remove meta keys
              delete incomingGame.__mpLobby;
              delete incomingGame.__mpGameStarted;
              // If this client is NOT host, swap player/opponent perspectives
              if (!mpIsHostRef.current) {
                try {
                  const swapped: any = {
                    playerDeck: incomingGame.opponentDeck,
                    playerHand: incomingGame.opponentHand,
                    playerDiscard: incomingGame.opponentDiscard,
                    playerSkaters: incomingGame.opponentSkaters,
                    playerObstacles: incomingGame.opponentObstacles,
                    playerProSkaters: incomingGame.opponentProSkaters,
                    opponentDeck: incomingGame.playerDeck,
                    opponentHand: incomingGame.playerHand,
                    opponentDiscard: incomingGame.playerDiscard,
                    opponentSkaters: incomingGame.playerSkaters,
                    opponentObstacles: incomingGame.playerObstacles,
                    opponentProSkaters: incomingGame.playerProSkaters,
                    trickLine: incomingGame.trickLine || [],
                    currentPlayer: incomingGame.currentPlayer === 'player' ? 'opponent' : 'player',
                    landedTricks: incomingGame.landedTricks || [],
                    usedObstaclesThisTurn: incomingGame.usedObstaclesThisTurn || [],
                    usedCardNamesThisTurn: incomingGame.usedCardNamesThisTurn || [],
                    usedCardNameCounts: incomingGame.usedCardNameCounts || {},
                  } as GameState;
                  setState(swapped);
                  setTab('game');
                  setMultiplayerActive(true);
                  appendLog('Multiplayer game started (you are Guest)');
                } catch (e) { console.warn('Error applying swapped game state', e); }
              } else {
                try {
                  setState(incomingGame as GameState);
                  setTab('game');
                  setMultiplayerActive(true);
                  appendLog('Multiplayer game started (you are Host)');
                } catch (e) { console.warn('Error applying host game state', e); }
              }
            }
          } else if (s && typeof s === 'object') {
            // fallback: adopt remote authoritative simple state merge
            setState((prev) => ({ ...prev, ...(s || {}) } as GameState));
            setMultiplayerActive(true);
          }
        } catch (e) { console.warn('onStateUpdate handler error', e); }
      });
      onRemoteAction((a) => {
        try {
          if (a && a.payload && a.payload.kind) {
            appendLog(`Remote action: ${a.payload.kind}`);
          }
        } catch (e) { console.warn('onRemoteAction handler error', e); }
      });
      onEvent((ev) => {
        try {
          if (ev.type === 'room_created') {
            setMpRoomCode(ev.payload.roomId);
            setMpStatus('waiting');
            setMultiplayerActive(true);
          }
          if (ev.type === 'joined') {
            setMpRoomCode(ev.payload.roomId);
            setMpStatus('joined');
            setMultiplayerActive(true);
            // when joining, request current lobby state from server
            try { emitLocalState({}); } catch (e) {}
          }
          if (ev.type === 'player_joined') {
            setMpStatus('joined');
            setMultiplayerActive(true);
            // request lobby state
            try { emitLocalState({}); } catch (e) {}
            appendLog('Player joined the room');
          }
          // If server indicates lobby updated with a first/winner seat, show coin modal so client sees result
          if (ev.type === 'state_update' && ev.payload && ev.payload.__mpLobby && typeof ev.payload.__mpLobby.first !== 'undefined') {
            try {
              const fs = ev.payload.__mpLobby.first;
              if (typeof fs === 'number') setMpCoinModal({ open: true, winnerSeat: fs });
            } catch (e) {}
          }
          if (ev.type === 'player_left') {
            appendLog('Player left the room');
            // Inform user but do not tear down the session; host transfer will be handled server-side when needed
            try { showCenterAlert('Opponent disconnected. Waiting for reconnection...', 'Disconnected'); } catch (e) {}
          }
          if (ev.type === 'host_transferred') {
            try {
              const payload = ev.payload || {} as any;
              const newHostSeat = (payload && (payload.newHostSeat !== undefined)) ? payload.newHostSeat : (payload && payload.newHostSeat);
              appendLog('Host transferred');
              if (typeof newHostSeat === 'number') {
                mpIsHostRef.current = (localSeat === newHostSeat);
                try { showCenterAlert(newHostSeat === localSeat ? 'You are now the Host' : 'Host has changed', 'Host Transferred'); } catch (e) {}
              } else {
                try { showCenterAlert('Host has changed', 'Host Transferred'); } catch (e) {}
              }
            } catch (e) { console.warn('host_transferred handler error', e); }
          }
        } catch (e) { console.warn('multiplayer event error', e); }
      });
    } catch (e) { console.warn('multiplayer setup failed', e); }
    // no cleanup: handlers are global lightweight in this client
  }, []);

  // Sweep ALL_CARDS for replacement characters (U+FFFD) and sanitize names/effects at runtime.
  useEffect(() => {
    try {
      let fixes = 0;
      for (const c of ALL_CARDS) {
        if (typeof (c as any).name === 'string' && (c as any).name.includes('\uFFFD')) {
          (c as any).name = sanitizeText((c as any).name);
          fixes++;
        }
        if (typeof (c as any).effect === 'string' && (c as any).effect.includes('\uFFFD')) {
          (c as any).effect = sanitizeText((c as any).effect);
          fixes++;
        }
      }
      if (fixes > 0) console.warn(`Sanitized ${fixes} replacement characters in ALL_CARDS`);
    } catch (e) { }
  }, []);

  // Local seat id for this client (0 = host slot, 1 = guest slot)
  const [localSeat, setLocalSeat] = useState<number | null>(null);
  // Coin flip modal for multiplayer start
  const [mpCoinModal, setMpCoinModal] = useState<{ open: boolean; winnerSeat?: number | null }>({ open: false, winnerSeat: null });
  const [coinAnim, setCoinAnim] = useState<{ spinning: boolean; revealed: boolean }>({ spinning: false, revealed: false });

  // inject coin flip styles once
  useEffect(() => {
    try {
      if (document.getElementById('coin-flip-styles')) return;
      const style = document.createElement('style');
      style.id = 'coin-flip-styles';
      style.innerHTML = `
        @keyframes coin-spin { 0% { transform: rotateY(0deg); } 100% { transform: rotateY(720deg); } }
        .coin-3d { width: 120px; height: 120px; border-radius: 50%; perspective: 800px; display: inline-block; }
        .coin-face { width: 100%; height: 100%; border-radius: 50%; position: absolute; left: 0; top: 0; backface-visibility: hidden; display:flex; align-items:center; justify-content:center; font-weight:700; }
        .coin-front { background: radial-gradient(circle at 30% 30%, #ffd966, #f5a623); color: #222; }
        .coin-back { background: radial-gradient(circle at 70% 70%, #eee, #bdbdbd); color: #222; transform: rotateY(180deg); }
        .coin-spin { animation: coin-spin 1.4s cubic-bezier(.2,.9,.2,1); }
        .coin-reveal-text { transition: transform 300ms ease, opacity 300ms ease; transform-origin: center; }
        .coin-reveal-text.hidden { opacity: 0; transform: translateY(6px) scale(0.98); }
        .coin-reveal-text.visible { opacity: 1; transform: translateY(0) scale(1); }
      `;
      document.head.appendChild(style);
    } catch (e) {}
  }, []);

  // Start/stop coin animation when modal opens/closes or winnerSeat changes
  useEffect(() => {
    try {
      if (mpCoinModal.open) {
        // start spin, reveal after duration
        setCoinAnim({ spinning: true, revealed: false });
        const t = window.setTimeout(() => {
          setCoinAnim({ spinning: false, revealed: true });
        }, 1400) as unknown as number;
        return () => { try { clearTimeout(t); } catch (e) {} };
      } else {
        setCoinAnim({ spinning: false, revealed: false });
      }
    } catch (e) { console.warn('coinAnim effect error', e); }
  }, [mpCoinModal.open, mpCoinModal.winnerSeat]);

  // Helper: update and emit mpLobby (merge by seat index)
  function updateMpLobby(patch: Partial<any>) {
    try {
      const base = mpLobby || { players: [] } as any;
      const players: any[] = (base.players || []).slice();
      if (patch.players && Array.isArray(patch.players)) {
        // replace players array entirely
        for (const p of patch.players) {
          if (typeof p.seat === 'number') {
            players[p.seat] = { ...(players[p.seat] || {}), ...p };
          }
        }
      }
      // shallow copy of other fields
      const next = { ...base, ...patch, players };
      setMpLobby(next);
      try { emitLocalState({ __mpLobby: next }); } catch (e) { console.warn('emitLocalState lobby failed', e); }
    } catch (e) { console.warn('updateMpLobby error', e); }
  }

  // Emit multiplayer state when local state changes (debounced) -- host is authoritative
  useEffect(() => {
    try {
      if (!multiplayerActive) return;
      if (!mpIsHostRef.current) return;
      if (mpStateEmitTimerRef.current) { try { window.clearTimeout(mpStateEmitTimerRef.current); } catch(e){} mpStateEmitTimerRef.current = null; }
      mpStateEmitTimerRef.current = window.setTimeout(() => {
        try { emitLocalState(state); } catch(e) { console.warn('emitLocalState failed', e); }
      }, 300) as unknown as number;
    } catch (e) { console.warn('multiplayer state emit effect error', e); }
    return () => { try { if (mpStateEmitTimerRef.current) { window.clearTimeout(mpStateEmitTimerRef.current); mpStateEmitTimerRef.current = null; } } catch(e){} };
  }, [state, multiplayerActive]);

  // When mpLobby changes and both players are ready, host will start the game (coin flip & build game state)
  useEffect(() => {
    try {
      if (!mpLobby) return;
      const pls = mpLobby.players || [];
      if (pls.length < 2) return;
      const allReady = pls.every((p:any)=> !!p.ready);
      if (allReady && mpIsHostRef.current && !mpLobby.started) {
        // host decides starter (seat index)
        const randSeat = Math.random() < 0.5 ? 0 : 1;
        const starter = pls.find((p:any)=>p.seat === randSeat) || pls[0];
        const hostOption = (pls.find((p:any)=>p.seat===0) || {}).deckOption || 'ai_vert';
        const guestOption = (pls.find((p:any)=>p.seat===1) || {}).deckOption || 'ai_vert';
        // build runtime decks from chosen options
        const gHost = buildGameStateForOption(hostOption);
        const gGuest = buildGameStateForOption(guestOption);
        const deckHost = gHost.playerDeck;
        const deckGuest = gGuest.playerDeck;
        // assemble combined game state with host as player
        const game = buildGameStateFromRuntimes(deckHost, deckGuest);
        game.currentPlayer = (randSeat === 0) ? 'player' : 'opponent';
        // emit final game state (mark started)
        const payload = { ...game, __mpGameStarted: true } as any;
        try { emitLocalState(payload); } catch (e) { console.warn('emit start game failed', e); }
        // update lobby started marker with seat index for first
        updateMpLobby({ started: true, first: randSeat });
        // also trigger coin modal locally (host) and emit lobby update
        setMpCoinModal({ open: true, winnerSeat: randSeat });
      }
    } catch (e) { console.warn('mpLobby start effect error', e); }
  }, [mpLobby]);

  // On first load, auto-start a new game using the Vert deck (do this once)
  useEffect(() => {
    try {
      if (initialAutoLoadedRef.current) return;
      initialAutoLoadedRef.current = true;
      try { setSelectedDeck('ai_vert'); } catch (e) {}
      // request a larger/slower initial flip animation
      initialFlipLargeRef.current = true;
      try { resetGame('ai_vert'); } catch (e) { console.warn('initial resetGame failed', e); }
    } catch (e) { console.warn('initial auto-load failed', e); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Draw animation state
  const [drawAnim, setDrawAnim] = useState<{ open: boolean; card?: RuntimeCard | null }>({ open: false, card: null });
  const [drawAnimActive, setDrawAnimActive] = useState(false);
  const suppressDrawOnInitRef = useRef(true);

  // Global UI zoom percentage (applied to main container and modals like pick modal)
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  // Sequential turn number counter (player starts at 1)
  const [turnNumber, setTurnNumber] = useState<number>(1);

  // Picker activator (the card that triggered a search) - shown in pick modal
  const pickActivatorRef = useRef<RuntimeCard | null>(null);
  const [pickActivator, setPickActivator] = useState<RuntimeCard | null>(null);

  // Expose per-turn used card name globals so CardView can render blocked badges without prop drilling
  useEffect(() => {
    try {
      (window as any).__usedCardNamesThisTurn = state.usedCardNamesThisTurn || [];
      (window as any).__usedCardNameCounts = state.usedCardNameCounts || {};
    } catch (e) {}
  }, [state.usedCardNamesThisTurn, state.usedCardNameCounts]);

  // Listen for saved slots changes so deck dropdown labels update immediately when user saves in DeckBuilder
  const [slotsVersion, setSlotsVersion] = useState(0);
  useEffect(() => {
    const handler = (ev: any) => { try { setSlotsVersion((v) => v + 1); } catch(e) {} };
    try { window.addEventListener('skate_slots_changed', handler as EventListener); } catch(e) {}
    return () => { try { window.removeEventListener('skate_slots_changed', handler as EventListener); } catch(e) {} };
  }, []);
  const [openObstacleAttempts, setOpenObstacleAttempts] = useState<string | null>(null);
  // Queue to ensure bail damage applications are processed sequentially (one at a time)
  const bailQueueRef = useRef<Promise<void>>(Promise.resolve());
  // Current bail context: set when a bail application is resolving so interrupt instants (Quick Bandage, Board!, Reinforced Helmet) can be played
  const bailContextRef = useRef<{ owner: 'player'|'opponent'; index: number; amount: number; targetName: string; uniqueId: string; cardName?: string | null } | null>(null);
  // Flag indicating that the bail-interrupt window is actively open (set when applyBailToSkater begins and cleared when finished)
  const bailInterruptActiveRef = useRef<boolean>(false);
  // pebble window ref: used to synchronously indicate start-of-line instant window for Pebble (state updates are async)
  const pebbleWindowRef = useRef<boolean>(false);
  // Queue for instant plays to ensure instants fully resolve one-at-a-time
  const instantQueueRef = useRef<Promise<any>>(Promise.resolve());
  // small flag for whether an instant is currently being processed
  const instantPlayingRef = useRef<boolean>(false);
  // Track opponent sequences that have been scheduled but not yet completed so we don't transition turns prematurely
  const pendingOpponentSequencesRef = useRef<number>(0);

  function isTurnTransitionBlocked() {
    try {
      return (
        resolving ||
        flipModal.open ||
        coinModal.open ||
        instantModal.open ||
        pickModal.open ||
        lineScoreModal.open ||
        diceModal.open ||
        (resolvingObstaclesRef.current && resolvingObstaclesRef.current.size > 0) ||
        instantProcessingRef.current ||
        (bailContextRef.current != null) ||
        (chooserResolveRef.current != null) ||
        (pendingOpponentSequencesRef.current && pendingOpponentSequencesRef.current > 0) ||
        centerAlertModal.open ||
        confirmModal.open ||
        handPickModal.open ||
        drivePickModal.open ||
        opponentHandPickModal.open ||
        cardRevealModal.open ||
        chooserModal.open ||
        fdrModal.open ||
        skaterTargetModal.open ||
        obstacleTargetModal.open ||
        (typeof (boardModal) !== 'undefined' && boardModal.open) ||
        !!pickActivatorRef.current ||
        !!pickerResolveRef.current ||
        !!chooserResolveRef.current ||
        !!fdrResolveRef.current ||
        !!handPickerResolveRef.current ||
        !!drivePickerResolveRef.current ||
        !!opponentHandPickerResolveRef.current ||
        !!cardRevealResolveRef.current ||
        !!confirmResolveRef.current ||
        !!centerAlertResolveRef.current ||
        !!coinResolveRef.current ||
        !!diceResolveRef.current ||
        !!instantResolveRef.current
      );
    } catch (e) {
      return false;
    }
  }

  async function waitForTurnUnblock(start: number, timeoutMs: number = 15000) {
    try {
      const deadline = start + timeoutMs;
      while (Date.now() < deadline && isTurnTransitionBlocked()) {
        await delay(100);
      }
      if (isTurnTransitionBlocked()) console.warn('waitForTurnUnblock: timeout waiting for blocking UI to clear');
    } catch (e) {
      console.warn('waitForTurnUnblock error', e);
    }
  }

  // Mobile pick tap/double-tap helpers
  const pickTouchRef = useRef<{ startX: number; startY: number; moved: boolean }>({ startX: 0, startY: 0, moved: false });
  const pickLastTapRef = useRef<{ time: number; timer: number | null }>({ time: 0, timer: null });

  function handlePickTouchStart(e: any) {
    try {
      if (!isMobile) return;
      const t = (e && e.touches && e.touches[0]) || null;
      if (t) {
        pickTouchRef.current.startX = t.clientX;
        pickTouchRef.current.startY = t.clientY;
        pickTouchRef.current.moved = false;
      }
    } catch (err) {}
  }
  function handlePickTouchMove(e: any) {
    try {
      if (!isMobile) return;
      const t = (e && e.touches && e.touches[0]) || null;
      if (t) {
        if (Math.abs(t.clientX - pickTouchRef.current.startX) > 10 || Math.abs(t.clientY - pickTouchRef.current.startY) > 10) {
          pickTouchRef.current.moved = true;
          if (pickLastTapRef.current.timer) { window.clearTimeout(pickLastTapRef.current.timer); pickLastTapRef.current.timer = null; pickLastTapRef.current.time = 0; }
        }
      }
    } catch (err) {}
  }
  function handlePickTouchCancel() {
    try {
      pickTouchRef.current.moved = true;
      if (pickLastTapRef.current.timer) { window.clearTimeout(pickLastTapRef.current.timer); pickLastTapRef.current.timer = null; pickLastTapRef.current.time = 0; }
    } catch (err) {}
  }
  function handlePickTouchEnd(c: RuntimeCard) {
    try {
      if (!isMobile) return;
      if (pickTouchRef.current.moved) return;
      if (botRunning) return;
      const source: 'deck' | 'discard' = pickModal.which === 'deck' ? 'deck' : pickModal.which === 'discard' ? 'discard' : 'deck';
      try { handleSelectPickCard(c, source); } catch (e) {}
    } catch (err) {}
  }

  // AI hint modal
  const [hintModal, setHintModal] = useState<{ open: boolean; hints?: string[] }>({ open: false, hints: [] });

  // Pause / resume game animations and audio
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef<boolean>(false);
  const pausedByInstantRef = useRef<boolean>(false);
  const [awaitingInstantInput, setAwaitingInstantInput] = useState(false);
  // Central effect queue to serialize async game effects without pausing the whole UI
  const effectQueueRef = useRef<Promise<any>>(Promise.resolve());
  function enqueueEffect<T>(fn: () => Promise<T> | T, options?: { bypassInstantPause?: boolean }) {
    effectQueueRef.current = effectQueueRef.current.then(async () => {
      try {
        // If an instant/bail interrupt is active, block non-instant effects until resolved.
        while (!options?.bypassInstantPause && (pausedByInstantRef.current || bailInterruptActiveRef.current)) {
          await new Promise((r) => setTimeout(r, 100));
        }
      } catch (e) {}
      return Promise.resolve().then(fn);
    }).catch((e) => { console.warn('effectQueue error', e); });
    return effectQueueRef.current as Promise<T>;
  }

  // When the app pauses, show a simple prompt so users notice and can unpause. This keeps the game from
  // silently pausing (non-intuitive). After the user acknowledges, resume the game.
  useEffect(() => {
    let cancelled = false as boolean;
    (async () => {
      if (paused) {
        try {
          await showCenterAlert('The game is paused. Click OK to resume.', 'Game Paused');
        } catch (e) {}
        if (!cancelled) try { setPaused(false); } catch (e) {}
      }
    })();
    return () => { cancelled = true; };
  }, [paused]);
  const pauseListenersRef = useRef<Array<() => void>>([]);

  // wait for unpause helper
  const waitForUnpause = useCallback(() => {
    return new Promise<void>((resolve) => {
      if (!pausedRef.current) return resolve();
      pauseListenersRef.current.push(() => resolve());
    });
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    try {
      const STYLE_ID = 'game-paused-style';
      if (paused) {
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.innerHTML = `
          * { animation-play-state: paused !important; transition-duration: 0s !important; }
          .animate-bounce { animation-play-state: paused !important; }
        `;
        document.head.appendChild(style);
        // fade out music and sfx gently, then suspend audio context to avoid abrupt cutoff
        try {
          const fadeOut = 0.15; // quick fade to avoid clicks
          if (musicGainRef.current && musicCtxRef.current) {
            const now = musicCtxRef.current.currentTime;
            try { musicGainRef.current.gain.cancelScheduledValues(now); } catch (e) {}
            try { musicGainRef.current.gain.linearRampToValueAtTime(0, now + fadeOut); } catch (e) {}
          }
          if (sfxGainRef.current && musicCtxRef.current) {
            const now2 = musicCtxRef.current.currentTime;
            try { sfxGainRef.current.gain.cancelScheduledValues(now2); } catch (e) {}
            try { sfxGainRef.current.gain.linearRampToValueAtTime(0, now2 + fadeOut); } catch (e) {}
          }
          // suspend after small delay so ramp completes
          setTimeout(() => { try { if (musicCtxRef.current && typeof musicCtxRef.current.suspend === 'function') musicCtxRef.current.suspend(); } catch (e) {} }, Math.ceil(fadeOut * 1000) + 10);
        } catch (e) { try { if (musicCtxRef.current && typeof musicCtxRef.current.suspend === 'function') musicCtxRef.current.suspend(); } catch (er) {} }
      } else {
        const ex = document.getElementById(STYLE_ID);
        if (ex) ex.remove();
        // trigger any listeners waiting for unpause
        try { pauseListenersRef.current.forEach((cb) => { try { cb(); } catch {} }); pauseListenersRef.current = []; } catch (e) {}
        // resume audio context and fade in music/sfx to their target volumes to avoid loud bursts
        try {
          const fadeIn = 0.6; // smooth fade-in duration
          if (musicCtxRef.current && typeof musicCtxRef.current.resume === 'function') {
            const resumed = musicCtxRef.current.resume();
            const doRamp = () => {
              try {
                const now = musicCtxRef.current!.currentTime;
                const scale = musicTrack === 2 ? 0.35 : 0.495;
                const target = Math.max(0, Math.min(1, musicVol)) * scale;
                try { if (musicGainRef.current) { musicGainRef.current.gain.cancelScheduledValues(now); musicGainRef.current.gain.setValueAtTime(0.0, now); musicGainRef.current.gain.linearRampToValueAtTime(target, now + fadeIn); } } catch (e) {}
                try { if (sfxGainRef.current) { sfxGainRef.current.gain.cancelScheduledValues(now); sfxGainRef.current.gain.setValueAtTime(0.0, now); sfxGainRef.current.gain.linearRampToValueAtTime(Math.max(0, Math.min(1, sfxVol)), now + fadeIn); } } catch (e) {}
              } catch (e) {}
            };
            if (resumed && typeof (resumed as any).then === 'function') (resumed as any).then(doRamp).catch(doRamp);
            else doRamp();
          } else {
            // no context to resume, but still attempt to set gains safely
            try {
              const now = (musicCtxRef.current ? musicCtxRef.current.currentTime : 0) as number;
              const scale = musicTrack === 2 ? 0.35 : 0.495;
              const target = Math.max(0, Math.min(1, musicVol)) * scale;
              try { if (musicGainRef.current) { musicGainRef.current.gain.cancelScheduledValues(now); musicGainRef.current.gain.setValueAtTime(0.0, now); musicGainRef.current.gain.linearRampToValueAtTime(target, now + fadeIn); } } catch (e) {}
              try { if (sfxGainRef.current) { sfxGainRef.current.gain.cancelScheduledValues(now); sfxGainRef.current.gain.setValueAtTime(0.0, now); sfxGainRef.current.gain.linearRampToValueAtTime(Math.max(0, Math.min(1, sfxVol)), now + fadeIn); } } catch (e) {}
            } catch (e) {}
          }
        } catch (e) { console.warn('unpause audio resume error', e); }
      }
    } catch (e) {}
  }, [paused, waitForUnpause]);

  // Override global setTimeout while mounted so scheduled callbacks will wait if paused when they fire
  useEffect(() => {
    const origSet = window.setTimeout.bind(window);
    const origClear = window.clearTimeout.bind(window);
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    (window as any).__orig_setTimeout = origSet;
    (window as any).__orig_clearTimeout = origClear;
    (window as any).__orig_setInterval = origSetInterval;
    (window as any).__orig_clearInterval = origClearInterval;

    window.setTimeout = (cb: TimerHandler, ms?: number, ...args: any[]) => {
      const wrapped = async () => {
        try {
          if (pausedRef.current) await waitForUnpause();
        } catch (e) {}
        try { (cb as any)(...args); } catch (e) {}
      };
      return origSet(wrapped, ms);
    };

    window.setInterval = (cb: TimerHandler, ms?: number, ...args: any[]) => {
      const wrapped = async () => {
        try {
          if (pausedRef.current) await waitForUnpause();
        } catch (e) {}
        try { (cb as any)(...args); } catch (e) {}
      };
      // schedule wrapped repeatedly
      return origSetInterval(wrapped, ms);
    };

    window.clearTimeout = (id: any) => { try { return origClear(id); } catch (e) { return null; } };
    window.clearInterval = (id: any) => { try { return origClearInterval(id); } catch (e) { return null; } };

    return () => {
      try {
        window.setTimeout = origSet; window.clearTimeout = origClear;
        window.setInterval = origSetInterval; window.clearInterval = origClearInterval;
      } catch (e) {}
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // View Field: allow temporarily making fullscreen popups transparent to view the field
  const [viewFieldMode, setViewFieldMode] = useState(false);
  useEffect(() => {
    const STYLE_ID = 'game-view-field-style';
    try {
      if (viewFieldMode) {
        // inject temporary style to make modal boxes translucent
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.innerHTML = `
          .fixed.inset-0 { background-color: rgba(0,0,0,0.25) !important; }
          .fixed.inset-0 > div { background-color: rgba(255,255,255,0.25) !important; color: rgba(0,0,0,0.6) !important; }
          /* Make all modal children slightly transparent so borders/cards also show behind */
          .fixed.inset-0 > div, .fixed.inset-0 > div * { opacity: 0.25 !important; }
        `;
        document.head.appendChild(style);
        // clicking inside modal content should return to popup
        const handler = (ev: MouseEvent) => {
          try {
            const el = ev.target as HTMLElement | null;
            if (!el) return;
            // if click occurred inside a modal content block, exit viewFieldMode
            const modalContent = el.closest('.fixed.inset-0 > div');
            if (modalContent) setViewFieldMode(false);
          } catch (e) {}
        };
        document.addEventListener('pointerdown', handler);
        return () => { try { document.removeEventListener('pointerdown', handler); const ex = document.getElementById(STYLE_ID); if (ex) ex.remove(); } catch (e) {} };
      } else {
        const ex = document.getElementById(STYLE_ID);
        if (ex) ex.remove();
      }
    } catch (e) {}
    return () => { try { const ex = document.getElementById(STYLE_ID); if (ex) ex.remove(); } catch (e) {} };
  }, [viewFieldMode]);

  // Bot test mode state
  const [botUnlocked, setBotUnlocked] = useState(false);
  const [botPasswordInput, setBotPasswordInput] = useState('');
  const [botDeckA, setBotDeckA] = useState<RuntimeCard[] | null>(() => buildStrongOpponentDeck());
  const [botDeckB, setBotDeckB] = useState<RuntimeCard[] | null>(() => buildStrongOpponentDeck());
  const [botRunning, setBotRunning] = useState(false);
  const [botVsBot, setBotVsBot] = useState(false);
  const botProcessingRef = useRef(false);
  // incrementing token that changes on reset — long-running async tasks check this to abort immediately
  const gameResetVersionRef = useRef(0);
  // Which bot deck editor is currently visible in the Bot tab ('a' or 'b')
  const [botDeckEditorStage, setBotDeckEditorStage] = useState<'a' | 'b'>('a');

  // Push previous state onto history whenever state changes (but not during undo)
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; lastStateRef.current = state; return; }
    try {
      if (!isUndoingRef.current) {
        // push a shallow copy of previous state to avoid accidental mutation
        const prev = JSON.parse(JSON.stringify(lastStateRef.current)) as GameState;
        historyRef.current.push(prev);
        // any new action invalidates the redo stack
        redoRef.current = [];
        // cap history to a reasonable limit to avoid memory blowup (e.g., 200 moves)
        if (historyRef.current.length > 200) historyRef.current.shift();
      }
    } catch (e) {
      // if clone fails, push reference (fallback)
      if (!isUndoingRef.current) historyRef.current.push(lastStateRef.current);
    }
    lastStateRef.current = state;
  }, [state]);

  function canUndo() {
    return historyRef.current.length > 0;
  }

  function undoMove() {
    if (!canUndo()) return;

    // First: cancel/resolve any pending UI promises so awaiting code doesn't hang
    try {
      if (coinResolveRef.current) { try { coinResolveRef.current(null); } catch {} coinResolveRef.current = null; }
      if (diceResolveRef.current) { try { diceResolveRef.current(null); } catch {} diceResolveRef.current = null; }
      if (instantResolveRef.current) { try { instantResolveRef.current(false); } catch {} instantResolveRef.current = null; }
      if (pickerResolveRef.current) { try { pickerResolveRef.current(null); } catch {} pickerResolveRef.current = null; }
      if (chooserResolveRef.current) { try { chooserResolveRef.current(null); } catch {} chooserResolveRef.current = null; }
      if (fdrResolveRef.current) { try { fdrResolveRef.current(null); } catch {} fdrResolveRef.current = null; }
      if (obstacleTargetResolveRef.current) { try { obstacleTargetResolveRef.current(null); } catch {} obstacleTargetResolveRef.current = null; }
      if (skaterTargetResolveRef.current) { try { skaterTargetResolveRef.current(null); } catch {} skaterTargetResolveRef.current = null; }
      if (handPickerResolveRef.current) { try { handPickerResolveRef.current(null); } catch {} handPickerResolveRef.current = null; }
      if (drivePickerResolveRef.current) { try { drivePickerResolveRef.current(null); } catch {} drivePickerResolveRef.current = null; }
      if (opponentHandPickerResolveRef.current) { try { opponentHandPickerResolveRef.current(null); } catch {} opponentHandPickerResolveRef.current = null; }
      if (cardRevealResolveRef.current) { try { cardRevealResolveRef.current(null); } catch {} cardRevealResolveRef.current = null; }
      if (confirmResolveRef.current) { try { confirmResolveRef.current(false); } catch {} confirmResolveRef.current = null; }
      if (centerAlertResolveRef.current) { try { centerAlertResolveRef.current(); } catch {} centerAlertResolveRef.current = null; }
      if (pickerTimeoutRef.current) { try { window.clearTimeout(pickerTimeoutRef.current); } catch {} pickerTimeoutRef.current = null; }
      if (flipSafetyTimerRef.current) { try { clearTimeout(flipSafetyTimerRef.current); } catch {} flipSafetyTimerRef.current = null; }
    } catch (e) {
      // ignore any errors while trying to cancel resolves
    }

    // Close/hide any visible animations or UI so undo visually rewinds everything
    try {
      setFlipModal({ open: false });
      setCoinModal({ open: false, result: undefined });
      setDiceModal({ open: false, result: undefined });
      setBailAnim({ open: false });
      setDrawAnim({ open: false, card: null });
      setDrawAnimActive(false);
      setPickModal({ open: false, which: null });
      setPickActivator(null);
      setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined });
      setCenterAlertModal({ open: false, title: undefined, message: undefined });
      setConfirmModal({ open: false, title: undefined, message: undefined, optionA: undefined, optionB: undefined });
      setHandPickModal({ open: false, count: 0 });
      setDrivePickModal({ open: false, count: 0 });
      setOpponentHandPickModal({ open: false, title: undefined, order: [] });
      setCardRevealModal({ open: false, card: null, title: undefined });
      setChooserModal({ open: false, title: undefined });
      setFdrModal({ open: false, title: undefined });
      setSkaterTargetModal({ open: false, owner: undefined, title: undefined, exclude: [] });
      setObstacleTargetModal({ open: false, owner: undefined, title: undefined });
      setOpponentHandPickOrder([]);
      setPickSelection(null);
      setBailAnim({ open: false });
    } catch (e) {}

    // save current state into redo stack so we can redo this undo later
    try {
      const curr = JSON.parse(JSON.stringify(lastStateRef.current)) as GameState;
      redoRef.current.push(curr);
      if (redoRef.current.length > 200) redoRef.current.shift();
    } catch {
      redoRef.current.push(lastStateRef.current);
    }

    const prev = historyRef.current.pop();
    if (!prev) return;
    // mark as undoing to prevent history capture of this revert
    isUndoingRef.current = true;
    setState(prev);
    lastStateRef.current = prev;
    // clear the flag on next tick
    setTimeout(() => { isUndoingRef.current = false; }, 0);
    try {
      appendLog('Undo');
    } catch (e) { appendLog('Undo'); }
  }

  function canRedo() {
    return redoRef.current.length > 0;
  }

  function redoMove() {
    if (!canRedo()) return;
    const next = redoRef.current.pop();
    if (!next) return;
    // prevent this state change from being autosaved into history
    isUndoingRef.current = true;
    // push current state onto history so undo after redo is possible
    try {
      const curr = JSON.parse(JSON.stringify(lastStateRef.current)) as GameState;
      historyRef.current.push(curr);
      if (historyRef.current.length > 200) historyRef.current.shift();
    } catch {
      historyRef.current.push(lastStateRef.current);
    }
    setState(next);
    lastStateRef.current = next;
    setTimeout(() => { isUndoingRef.current = false; }, 0);
    try {
      appendLog('Redo');
    } catch (e) { appendLog('Redo'); }
  }


  // Handle incoming remote actions from opponent
  function handleIncomingAction(action: any) {
    try {
      if (!action || typeof action !== 'object') return;
      const kind = action.kind || action.type;
      const data = action.data || action.payload || {};
      if (kind === 'end_turn') {
        // opponent ended their turn -> show transition then it's our turn
        appendLog('Opponent ended turn');
        showTurnTransition('player');
        return;
      }
      if (kind === 'play_card' || kind === 'play') {
        const card = data.card;
        if (!card) return;
        if (card.type === 'skater') {
          setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => c.uniqueId !== card.uniqueId), opponentSkaters: [...s.opponentSkaters, card], opponentHadSkater: true } as GameState));
          appendLog(`Opponent played ${card.name}`);
          return;
        }
        if (card.type === 'obstacle') {
          setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c)=>c.uniqueId !== card.uniqueId), opponentObstacles: [...s.opponentObstacles, card] } as GameState));
          appendLog(`Opponent played obstacle ${card.name}`);
          return;
        }
        if (card.type === 'trick') {
          // Add trick to opponent's trick line (represented in our state as trickLine when opponent is active)
          if (state.trickLine.length >= 5) {
            appendLog('Trick line is full!');
          } else {
            setState((s) => ({ ...s, trickLine: [...s.trickLine, card] } as GameState));
            appendLog(`Opponent added trick ${card.name}`);
          }
          return;
        }
        // fallback: log
        appendLog('Received opponent action');
        return;
      }

      // generic state sync
      if (kind === 'sync_state' && data.state) {
        try { /* merge minimal fields */ setState((s) => ({ ...s, opponentHand: data.state.playerHand || s.opponentHand, opponentDeck: data.state.playerDeck || s.opponentDeck, opponentDiscard: data.state.playerDiscard || s.opponentDiscard } as GameState)); } catch(e){}
      }
    } catch (e) { console.warn('handleIncomingAction error', e); }
  }

  // Hand fitting / overlap logic
  const playerHandRef = useRef<HTMLDivElement | null>(null);
  const opponentHandRef = useRef<HTMLDivElement | null>(null);
  const [playerOverlap, setPlayerOverlap] = useState<number>(0);
  const [playerCardWidth, setPlayerCardWidth] = useState<number>(120);
  const [opponentOverlap, setOpponentOverlap] = useState<number>(24);

  useEffect(() => {

    function computeOverlap(numCards: number, container: HTMLDivElement | null, cardWidth: number, minGap = 8) {
      if (!container) return 0;
      const cw = container.clientWidth;
      if (numCards <= 1) return 0;
      // attempt to measure an actual card width from the DOM so responsive CSS is respected
      try {
        const firstChild = container.querySelector<HTMLElement>('*');
        if (firstChild) {
          const rect = firstChild.getBoundingClientRect();
          if (rect && rect.width > 0) {
            cardWidth = Math.round(rect.width);
            try { setPlayerCardWidth(cardWidth); } catch(e){}
          }
        }
      } catch {}

      // Do not overlap until the hand is large (9+ cards)
      if (numCards < 9) return 0;

      const total = numCards * cardWidth;

      // Reserve a small margin so the hand doesn't butt up against deck/discard areas
      const RESERVED_SPACE = 48; // pixels
      const available = Math.max(0, cw - RESERVED_SPACE);

      if (total <= available) return 0;
      const extra = total - available;
      const overlapPerGap = Math.ceil(extra / (numCards - 1));
      // cap overlap to a reasonable fraction of card width on narrow screens to avoid unreadable stacks
      const maxOverlap = Math.floor(Math.max(8, cardWidth * 0.55));
      return Math.min(cardWidth - minGap, Math.min(overlapPerGap, maxOverlap));
    }

    function recompute() {
      // Player overlap: on mobile only start overlapping after 4 cards (i.e. when count >=5). On desktop keep previous behavior (start at 9+).
      let pOverlap = computeOverlap(state.playerHand.length, playerHandRef.current, 120, 12);
      try {
        if (isMobile) {
          // start overlapping only when 7+ cards (i.e. overlap when length >= 8)
          if (state.playerHand.length < 8) pOverlap = 0;
          else {
            // recompute a tighter overlap for mobile when many cards
            const cw = playerHandRef.current?.clientWidth || 0;
            const cardW = playerCardWidth || 120;
            const total = state.playerHand.length * cardW;
            const reserved = 48;
            const available = Math.max(0, cw - reserved);
            if (total > available) {
              const extra = total - available;
              const overlapPerGap = Math.ceil(extra / Math.max(1, state.playerHand.length - 1));
              const maxOverlap = Math.floor(Math.max(8, cardW * 0.55));
              pOverlap = Math.min(cardW - 12, Math.min(overlapPerGap, maxOverlap));
            } else pOverlap = 0;
          }
        }
      } catch (e) {}
      setPlayerOverlap(pOverlap);
      setOpponentOverlap(computeOverlap(state.opponentHand.length, opponentHandRef.current, 88, 8));
    }

    recompute();
    const ro = new ResizeObserver(() => recompute());
    if (playerHandRef.current) ro.observe(playerHandRef.current);
    if (opponentHandRef.current) ro.observe(opponentHandRef.current);
    window.addEventListener('resize', recompute);
    return () => { try { ro.disconnect(); } catch {} window.removeEventListener('resize', recompute); };
  }, [state.playerHand.length, state.opponentHand.length]);

  const [flipModal, setFlipModal] = useState<{ open: boolean; trick?: TrickCard; results?: boolean[]; pointsAwarded?: number; subtotal?: number; projected?: number; performer?: RuntimeCard | null }>({ open: false });
  const [resolving, setResolving] = useState(false);
  const flipSafetyTimerRef = useRef<number | null>(null);
  const flipForceCloseTimerRef = useRef<number | null>(null);
  // reference to the current performing tricks snapshot so immediate effects can append to it
  const performingTricksRef = useRef<RuntimeCard[] | null>(null);

  function closeFlipModal() {
    try {
      if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; }
    } catch {}
    try {
      if (flipForceCloseTimerRef.current) { clearTimeout(flipForceCloseTimerRef.current); flipForceCloseTimerRef.current = null; }
    } catch {}
    try { setFlipModal({ open: false }); } catch {}
  }
  // AI move speed (ms) - increase to slow AI down
  // default AI pacing: keep relatively snappy for singleplayer but allow slower demo pacing when bot-vs-bot is enabled
  const [aiMoveDelay, setAiMoveDelay] = useState<number>(600);
  const aiMoveDelayRef = useRef<number>(aiMoveDelay);
  useEffect(() => { aiMoveDelayRef.current = aiMoveDelay; }, [aiMoveDelay]);
  // AI difficulty: 'standard' or 'very-hard'
  const [aiDifficulty, setAiDifficulty] = useState<'standard' | 'very-hard'>('standard');
  // Simple AI memory for 'very-hard' mode to track player's most-played tricks
  const aiMemoryRef = useRef<{ playerTrickCounts: Record<string, number> }>({ playerTrickCounts: {} });

  // When difficulty changes, adjust AI pacing so effects are noticeable immediately
  useEffect(() => {
    try {
      if (aiDifficulty === 'very-hard') setAiMoveDelay(420);
      else setAiMoveDelay(600);
    } catch (e) { console.warn('set aiMoveDelay on difficulty change failed', e); }
  }, [aiDifficulty]);

  // Line scoring modal to display breakdown after a sequence
  const [lineScoreModal, setLineScoreModal] = useState<{ open: boolean; entries?: { name: string; base: number; after: number }[]; multiplier?: number; totalBefore?: number; totalAfter?: number; performer?: { name?: string; imageUrl?: string }; actions?: string[] }>({ open: false });
  const lineSummaryRef = useRef<any>(null);

  // Bail summary modal state
  const [bailSummary, setBailSummary] = useState<{ open: boolean; cardName?: string | null; owner?: 'player'|'opponent' | null; target?: string | null; amount?: number | null; instant?: boolean; actions?: string[] }>({ open: false, cardName: null, owner: null, target: null, amount: null, instant: false, actions: [] });

  // Turn timer: starts when player draws their first card of the turn
  const [turnTimerRunning, setTurnTimerRunning] = useState(false);
  const [turnTimerSeconds, setTurnTimerSeconds] = useState(0);
  const turnTimerRef = useRef<number | null>(null);

  function formatTimer(sec:number) {
    const s = Math.max(0, Math.floor(sec));
    const mm = Math.floor(s/60).toString().padStart(2,'0');
    const ss = (s%60).toString().padStart(2,'0');
    return `${mm}:${ss}`;
  }

  function startTurnTimer() {
    try {
      if (turnTimerRef.current) return; // already running
      setTurnTimerRunning(true);
      setTurnTimerSeconds(0);
      turnTimerRef.current = window.setInterval(() => {
        setTurnTimerSeconds((s) => s + 1);
      }, 1000) as unknown as number;
    } catch(e) { console.warn('startTurnTimer failed', e); }
  }

  function stopTurnTimer(reset:boolean = true) {
    try {
      if (turnTimerRef.current) { clearInterval(turnTimerRef.current); turnTimerRef.current = null; }
      setTurnTimerRunning(false);
      if (reset) setTurnTimerSeconds(0);
    } catch(e) { console.warn('stopTurnTimer failed', e); }
  }

  // ensure cleanup on unmount
  useEffect(() => {
    return () => { try { if (turnTimerRef.current) clearInterval(turnTimerRef.current); } catch(e){} };
  }, []);
  // When bails happen during an ongoing trick sequence, aggregate them so they appear in the line summary instead
  const pendingLineBailActionsRef = useRef<Array<{ owner: 'player'|'opponent'; actions: string[]; amount?: number | null; cardName?: string | null; target?: string | null; instant?: boolean }>>([]);


  // Auto-close flip modal after a maximum duration to avoid stuck overlays
  useEffect(() => {
    // Intentionally do NOT auto-close the flip modal. User must dismiss or game logic resolves it.
    return () => { try { if (flipForceCloseTimerRef.current) { clearTimeout(flipForceCloseTimerRef.current); flipForceCloseTimerRef.current = null; } } catch (e) {} };
  }, [flipModal.open]);

  // running total for the current trick line (points from already landed tricks)
  const lineTotal = useMemo(() => {
    try {
      return (state.landedTricks ?? []).reduce((acc, t) => acc + ((t as any).points ?? 0), 0);
    } catch (err) { return 0; }
  }, [state.landedTricks]);
  const [pileModal, setPileModal] = useState<{ open: boolean; which: 'playerDeck' | 'playerDiscard' | 'opponentDeck' | 'opponentDiscard' | null }>({ open: false, which: null });
  const [pickModal, setPickModal] = useState<{ open: boolean; which: 'deck' | 'discard' | 'both' | null; filterType?: 'trick' | 'bail' | 'search' | 'obstacle' | 'skater' | 'any'; title?: string; allowUnsearchable?: boolean; requireUnsearchable?: boolean; grindOnly?: boolean; requireSelection?: boolean }>({ open: false, which: null });
  // New Game chooser modal
  const [newGameModal, setNewGameModal] = useState<{ open: boolean }>({ open: false });
  const [confirmNewGameModal, setConfirmNewGameModal] = useState<{ open: boolean }>({ open: false });


  // Helper to render skater cards with bail overlay when bailAnim matches
  function SkaterCardWrapper({ card, owner, size, showRuntimeStats, countBadge } : { card: RuntimeCard; owner: 'player' | 'opponent'; size?: 'sm'|'md'|'lg'; showRuntimeStats?: boolean; countBadge?: number | null }) {
    const isTargeted = bailAnim.open && bailAnim.owner === owner && bailAnim.uniqueId === card.uniqueId;
    return (
      <div className="relative">
        <CardView card={card} size={size ?? 'md'} showRuntimeStats={showRuntimeStats} countBadge={countBadge} />
        {isTargeted && (
          <div className="absolute inset-0 flex items-start justify-end p-2 pointer-events-none z-40">
            <div className="text-2xl sm:text-3xl animate-bounce drop-shadow-lg">🤕</div>
          </div>
        )}
      </div>
    );
  }
  const pickerResolveRef = useRef<((card: RuntimeCard | null) => void) | null>(null);
  const pickerTimeoutRef = useRef<number | null>(null);
  const [pickSelection, setPickSelection] = useState<string | null>(null);
  // history stack for sequential picks so user can go back to previous search state
  const pickHistoryRef = useRef<any[]>([]);
  const pickChosenStackRef = useRef<Array<{ card: RuntimeCard; source: 'deck' | 'discard' | 'both' }>>([]);

  function handlePickBack() {
    try {
      const last = pickHistoryRef.current.pop();
      if (!last) return;
      try { setPickSearchText(last.searchText || ''); } catch (e) {}
      try { setPickSelectedTypes(Array.isArray(last.selectedTypes) ? last.selectedTypes : []); } catch (e) {}
      try { setPickSelectedFlips(Array.isArray(last.selectedFlips) ? last.selectedFlips : []); } catch (e) {}
      try { setPickSelectedPoints(Array.isArray(last.selectedPoints) ? last.selectedPoints : []); } catch (e) {}
      try { setPickEffectFilter(last.effectFilter || 'any'); } catch (e) {}
      try { setPickShowGrindOnly(!!last.showGrindOnly); } catch (e) {}
      try { setPickShowNonGrind(!!last.showNonGrind); } catch (e) {}
      try { setPickShowUnsearchable(!!last.showUnsearchable); } catch (e) {}

      // If there is a previously chosen card for this pick step, restore it back to deck/discard and remove from hand
      try {
        const chosen = (pickChosenStackRef.current && pickChosenStackRef.current.length) ? pickChosenStackRef.current.pop() : null;
        if (chosen && chosen.card) {
          const c = chosen.card;
          const src = chosen.source;
          // remove from player hand if present
          setState((s) => ({ ...s, playerHand: s.playerHand.filter((pc) => pc.uniqueId !== c.uniqueId) } as GameState));
          // restore to appropriate pile
          if (src === 'deck') {
            setState((s) => ({ ...s, playerDeck: [c, ...s.playerDeck] } as GameState));
          } else if (src === 'discard') {
            setState((s) => ({ ...s, playerDiscard: [c, ...s.playerDiscard] } as GameState));
          } else {
            // both: prefer to restore to deck first
            setState((s) => ({ ...s, playerDeck: [c, ...s.playerDeck] } as GameState));
          }
        }
      } catch (e) { console.warn('handlePickBack restore chosen card error', e); }

    } catch (e) { console.warn('handlePickBack error', e); }
  }

  // Pick modal UI filters (mirror DeckBuilder filters)
  const [pickSearchText, setPickSearchText] = useState('');
  const [pickSelectedTypes, setPickSelectedTypes] = useState<string[]>([]);
  const [pickSelectedSkaterStyles, setPickSelectedSkaterStyles] = useState<string[]>([]);
  const [pickShowUnsearchable, setPickShowUnsearchable] = useState(false);
  const [pickShowGrindOnly, setPickShowGrindOnly] = useState(false);
  const [pickShowNonGrind, setPickShowNonGrind] = useState(false);
  // trick filters: flips and points (1/2/3)
  const [pickSelectedFlips, setPickSelectedFlips] = useState<number[]>([]);
  const [pickSelectedPoints, setPickSelectedPoints] = useState<number[]>([]);
  // effect filter: 'any' | 'with' (has effect text) | 'without' (vanilla text/no effect)
  const [pickEffectFilter, setPickEffectFilter] = useState<'any' | 'with' | 'without'>('any');
  // Ensure flips/points imply trick-only filtering and non-grind enforces trick-only
  function togglePickFlip(n:number) {
    setPickSelectedFlips((p)=> {
      const next = p.includes(n) ? p.filter(x=>x!==n) : [...p,n];
      // if user selected a flip, ensure types are restricted to tricks (unless picker locked)
      try {
        if (next.length > 0 && (!pickModal.filterType || pickModal.filterType === 'any')) setPickSelectedTypes(['trick']);
      } catch(e) {}
      return next;
    });
  }
  function togglePickPoint(n:number) {
    setPickSelectedPoints((p)=> {
      const next = p.includes(n) ? p.filter(x=>x!==n) : [...p,n];
      try {
        if (next.length > 0 && (!pickModal.filterType || pickModal.filterType === 'any')) setPickSelectedTypes(['trick']);
      } catch(e) {}
      return next;
    });
  }

  // Centralized pick filter matcher used by all pick modal views
  function matchesPickFilters(c: RuntimeCard) {
    try {
      // If the user typed a search query, match across all card fields and bypass other filters,
  // BUT if an explicit type filter is active (e.g. picking only 'bail'), we MUST NOT let a text query like "bail"
  // override the type filter. So only bypass filters with a free-text query when no explicit type filter is set.
  const q = String(pickSearchText || '').trim().toLowerCase();
  const explicitTypes = pickSelectedTypes.length ? pickSelectedTypes : (pickModal.filterType && pickModal.filterType !== 'any' ? [pickModal.filterType] : []);
  if (q && (!explicitTypes || explicitTypes.length === 0)) {
    const full = Object.values(c).map((v) => (typeof v === 'string' ? v : '')).join(' ').toLowerCase();
    return full.includes(q);
  }

      // respect unsearchable constraints
      const hasUn = String(c.effect || '').toUpperCase().includes('UNSEARCHABLE');
      const unOk = pickModal.requireUnsearchable ? hasUn : (pickModal.allowUnsearchable ? true : !hasUn);
      if (!unOk) return false;

      // type filters: explicit UI selection takes precedence, otherwise pickModal.filterType
      const types = pickSelectedTypes.length ? pickSelectedTypes : (pickModal.filterType && pickModal.filterType !== 'any' ? [pickModal.filterType] : []);
      if (types.length && !types.includes(c.type)) return false;

      // skater style filter
      if (pickSelectedSkaterStyles.length) {
        if (c.type !== 'skater' && c.type !== 'obstacle') return false;
        if (c.type === 'skater') {
          const style = String(c.style || '').toUpperCase();
          const ok = pickSelectedSkaterStyles.some((st) => style.includes(st.toUpperCase()));
          if (!ok) return false;
        }
        if (c.type === 'obstacle') {
          const hayUp = (String(c.name || '') + ' ' + String(c.effect || '')).toUpperCase();
          const matches = pickSelectedSkaterStyles.some((st) => {
            if (st === 'F') return /FREESTYLE|FLAT|FLATBAR|FLATGROUND ON A VERT RAMP/.test(hayUp);
            if (st === 'V') return /VERT|VERT RAMP|MINI RAMP|VERTICAL/.test(hayUp);
            if (st === 'S') return /STREET|JENKY|DIY|RAIL|LEDGE|FLATBAR/.test(hayUp);
            if (st === 'P') return /PARK|MINI RAMP|PARK RAMP|FDR PARK|LOVE PARK|EL TORO/.test(hayUp);
            return false;
          });
          if (!matches) return false;
        }
      }

      const hayUp = (String(c.name || '') + ' ' + String(c.effect || '')).toUpperCase();
      const isGrind = isGrindText(hayUp);
  const isGrindableObs = c.type === 'obstacle' && cardIsGrindable(c);

      if (pickShowGrindOnly || (pickModal.grindOnly && pickModal.filterType === 'trick')) {
        if (c.type === 'trick' && !isGrind) return false;
        if (c.type === 'obstacle' && !isGrindableObs) return false;
      }

      if (pickShowNonGrind) {
        if (c.type !== 'trick') return false;
        if (isGrind) return false;
      }

      // numeric filters (flips/points) — when active, only show TRICK cards
      if ((pickSelectedFlips.length || pickSelectedPoints.length) && c.type !== 'trick') return false;
      if (pickSelectedFlips.length && c.type === 'trick') {
        const f = (c as any).flips ?? null;
        if (f == null || !pickSelectedFlips.includes(Number(f))) return false;
      }
      if (pickSelectedPoints.length && c.type === 'trick') {
        const p = (c as any).points ?? null;
        if (p == null || !pickSelectedPoints.includes(Number(p))) return false;
      }

      // effect filter
      const eff = String(c.effect || '').trim();
      const effNormalized = eff.toLowerCase();
      const isNoEffect = effNormalized === '' || effNormalized === 'vanilla' || effNormalized === 'no effect' || effNormalized === 'none' || effNormalized === 'no-effect';
      if (pickEffectFilter === 'with' && isNoEffect) return false;
      if (pickEffectFilter === 'without' && !isNoEffect) return false;

      if (pickShowUnsearchable && !String(c.effect||'').toUpperCase().includes('UNSEARCHABLE')) return false;

      return true;
    } catch (e) { return false; }
  }
  function handleTogglePickNonGrind(checked:boolean) {
    setPickShowNonGrind(checked);
    if (checked) {
      // restrict to trick type when non-grind is selected
      try { if (!pickModal.filterType || pickModal.filterType === 'any') setPickSelectedTypes(['trick']); } catch(e) {}
      // ensure grind-only is turned off
      setPickShowGrindOnly(false);
    }
  }
  function handleTogglePickGrindOnly(checked:boolean) {
    setPickShowGrindOnly(checked);
    if (checked) {
      // when enabling grind-only, allow both tricks (grind) and grindable obstacles; don't force type
      setPickShowNonGrind(false);
    }
  }

  // simple view-only card modal for mobile single-tap
  const [viewCardModal, setViewCardModal] = useState<{ open: boolean; card?: RuntimeCard | null }>({ open: false, card: null });
  // touch handling for modal swipe navigation (mobile)
  const viewTouchStartXRef = useRef<number | null>(null);
  const viewTouchingRef = useRef(false);
  function handleViewTouchStart(e: any) {
    try {
      if (e.touches && e.touches[0]) viewTouchStartXRef.current = e.touches[0].clientX;
      viewTouchingRef.current = true;
    } catch (err) {}
  }
  function handleViewTouchEnd(e: any) {
    try {
      viewTouchingRef.current = false;
      const start = viewTouchStartXRef.current;
      if (start == null) return;
      const end = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : null;
      if (end == null) return;
      const dx = end - start;
      const threshold = 40; // pixels
      if (Math.abs(dx) < threshold) return;
      const ctx = viewContextRef.current;
      if (!ctx || !ctx.list || ctx.list.length === 0) return;
      const idx = ctx.idx;
      let nextIdx = idx + (dx < 0 ? 1 : -1);
      if (nextIdx < 0) nextIdx = ctx.list.length - 1;
      if (nextIdx >= ctx.list.length) nextIdx = 0;
      viewContextRef.current = { list: ctx.list, idx: nextIdx };
      setViewCardModal({ open: true, card: ctx.list[nextIdx] });
    } catch (err) {}
    finally { viewTouchStartXRef.current = null; }
  }


  const isMobile = useIsMobile();
  const lastTapRef = useRef<{ id: string | null; timer: number | null }>({ id: null, timer: null });

  // Listen for CardView single-tap events (dispatched from Card component on touch devices)
  // track current view modal list/context for left/right navigation
  const viewContextRef = useRef<{ list: RuntimeCard[]; idx: number } | null>(null);
  const cardViewHandlerRef = useRef<((ev:any)=>void) | null>(null);

  useEffect(() => {
    if (!isMobile) return;
    // global listener delegates to the current handlerRef so we can swap behavior after modal state is declared
    const globalHandler = (ev: any) => {
      try {
        if (cardViewHandlerRef.current) cardViewHandlerRef.current(ev);
      } catch (e) {}
    };
    // default simple handler: open card view directly
    cardViewHandlerRef.current = (ev: any) => {
      try {
        const card: RuntimeCard | null = ev?.detail || null;
        if (!card) return;
        viewContextRef.current = null;
        setViewCardModal({ open: true, card });
      } catch (e) {}
    };
    window.addEventListener('card-view', globalHandler as EventListener);
    return () => { try { window.removeEventListener('card-view', globalHandler as EventListener); } catch (e) {} };
  }, [isMobile]);

  // Choose button helper for view modal (mobile): behave based on current modal/context
  async function chooseCurrent() {
    try {
      const card = viewCardModal.card;
      if (!card) return;

      // If pick modal open, select the card into pick
      if (pickModal.open) {
        let source: 'deck' | 'discard' = 'deck';
        if (pickModal.which === 'discard') source = 'discard';
        else if (pickModal.which === 'deck') source = 'deck';
        else {
          // both: prefer deck if present
          const inDeck = state.playerDeck.find((c) => c.uniqueId === card.uniqueId);
          const inDisc = state.playerDiscard.find((c) => c.uniqueId === card.uniqueId);
          if (inDeck) source = 'deck'; else if (inDisc) source = 'discard';
        }
        try { (window as any).__selectPickCard?.(card, source); } catch (e) {}
        setViewCardModal({ open: false, card: null });
        return;
      }

      if (handPickModal.open) {
        setHandPickerSelection((s) => {
          if (s.includes(card.uniqueId)) return s.filter((id) => id !== card.uniqueId);
          if (s.length >= handPickModal.count) return s;
          return [...s, card.uniqueId];
        });
        setViewCardModal({ open: false, card: null });
        return;
      }

      if (drivePickModal.open) {
        setDrivePickerSelection((s) => {
          if (s.includes(card.uniqueId)) return s.filter((id) => id !== card.uniqueId);
          if (s.length >= drivePickModal.count) return s;
          return [...s, card.uniqueId];
        });
        setViewCardModal({ open: false, card: null });
        return;
      }

      if (instantModal.open) {
        try {
          const ownerPerforming = instantModal.ownerPerforming as ('player'|'opponent'|null);
          await handleInstantPlay(card, ownerPerforming ?? 'player');
        } catch (e) {
          console.warn('handleInstantPlay error', e);
        } finally {
          setViewCardModal({ open: false, card: null });
        }
        return;
      }

      // default: if card is in player's hand and it's player's turn, play it
      if (state.currentPlayer === 'player' && state.playerHand.find((c) => c.uniqueId === card.uniqueId)) {
        try { await playFromHand(card); } catch (e) {}
        setViewCardModal({ open: false, card: null });
        return;
      }

      // fallback: just close
      setViewCardModal({ open: false, card: null });
    } catch (e) {
      setViewCardModal({ open: false, card: null });
    }
  }

  // pick modal card size (larger to fill screen when searching)
  const pickCardSize: 'sm' | 'md' | 'lg' = isMobile ? 'sm' : 'md';

  // Helper: on mobile, single tap performs the action; long-press opens full-screen view
  function mobileTapOrPerform(card: RuntimeCard, action: () => Promise<void> | void) {
    if (!isMobile) {
      try { const res = action(); if (res && (res as any).catch) (res as any).catch(() => {}); } catch (e) {}
      return;
    }
    try {
      // On mobile: perform the action immediately on single tap.
      const res = action();
      if (res && (res as any).catch) (res as any).catch(() => {});
    } catch (err) {
      // Fallback: open full view if action throws
      try { setViewCardModal({ open: true, card }); } catch (e) {}
    }
  }

  // Helper to centralize instant play handling from modal UI. Removes card from correct hand and executes as owner.
  async function handleInstantPlay(card: RuntimeCard, ownerPerforming: 'player' | 'opponent') {
    if (instantProcessingRef.current) return;
    instantProcessingRef.current = true;
    try {
      // close instant modal immediately
      setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined });
      // remove from the appropriate hand then execute
      if (ownerPerforming === 'opponent') {
        setState((s) => ({ ...s, playerHand: s.playerHand.filter((x) => x.uniqueId !== card.uniqueId) } as GameState));
        try { await enqueueEffect(() => executeInstant(card, 'player'), { bypassInstantPause: true }); } catch (e) { console.warn('executeInstant(player) error', e); }
      } else {
        setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((x) => x.uniqueId !== card.uniqueId) } as GameState));
        try { await enqueueEffect(() => executeInstant(card, 'opponent'), { bypassInstantPause: true }); } catch (e) { console.warn('executeInstant(opponent) error', e); }
      }
      // allow brief moment for state/UI updates
      await new Promise((r) => setTimeout(r, 100));
      if (instantResolveRef.current) instantResolveRef.current(true);
    } finally {
      instantProcessingRef.current = false;
    }
  }

  function togglePickType(t: string) {
    setPickSelectedTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }
  function togglePickSkaterStyle(s: string) {
    setPickSelectedSkaterStyles((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }
  function clearPickFilters() {
    setPickSearchText('');
    setPickSelectedTypes([]);
    setPickSelectedSkaterStyles([]);
    setPickShowUnsearchable(false);
    setPickShowGrindOnly(false);
    setPickShowNonGrind(false);
  }

  // Global handler for pick modal selections so clicks can show a brief highlight before resolving
  async function handleSelectPickCard(card: RuntimeCard | null, source: 'deck' | 'discard' | null) {
    if (!pickerResolveRef.current) return;

    // enforce pick type if modal requested a specific type
    if (card && pickModal.filterType && pickModal.filterType !== 'any') {
      if (card.type !== pickModal.filterType) {
        // inform player and ignore the selection
        try { await showCenterAlert(`Please select a ${pickModal.filterType} card.`, 'Invalid selection'); } catch {}
        return;
      }
    }

    // enforce explicit selected-types filter (used by programmatic pickers like Stalefish)
    // when pickSelectedTypes is non-empty, only allow selecting types contained in that array.
    if (card && pickSelectedTypes && pickSelectedTypes.length) {
      if (!pickSelectedTypes.includes(card.type)) {
        // build friendly label for expected types
        const friendly = pickSelectedTypes.map((t) => t.toUpperCase()).join(' or ');
        try { await showCenterAlert(`Please select a ${friendly} card.`, 'Invalid selection'); } catch {}
        return;
      }
    }

    setPickSelection(card ? card.uniqueId : null);
    // record current pick filters into history so subsequent multi-pick flows can go back
    try {
      if (card) {
        pickHistoryRef.current.push({
          searchText: pickSearchText,
          selectedTypes: pickSelectedTypes,
          selectedFlips: pickSelectedFlips,
          selectedPoints: pickSelectedPoints,
          effectFilter: pickEffectFilter,
          showGrindOnly: pickShowGrindOnly,
          showNonGrind: pickShowNonGrind,
          showUnsearchable: pickShowUnsearchable,
        });
      }
    } catch (e) {}

    // remove card from source immediately to keep state consistent
    if (card && source) {
      if (source === 'deck') {
        setState((s) => ({ ...s, playerDeck: shuffle(s.playerDeck.filter((c) => c.uniqueId !== card.uniqueId)) } as GameState));
      } else {
        setState((s) => ({ ...s, playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== card.uniqueId) } as GameState));
      }
      try {
        // record chosen card so Back can restore it
        pickChosenStackRef.current = pickChosenStackRef.current || [];
        pickChosenStackRef.current.push({ card, source });
      } catch (e) {}
    }
    try { if (pickerTimeoutRef.current) { window.clearTimeout(pickerTimeoutRef.current); pickerTimeoutRef.current = null; } } catch(e) {}
    const r = pickerResolveRef.current;
    pickerResolveRef.current = null;
    // give brief time for UI selection highlight then resolve
    setTimeout(() => {
      try { if (pickerTimeoutRef.current) { window.clearTimeout(pickerTimeoutRef.current); pickerTimeoutRef.current = null; } } catch(e) {}
      if (r) r(card);
      setPickModal({ open: false, which: null });
      setPickSelection(null);
    }, 160);
  }

  useEffect(() => {
    // expose global pick function for modal usage
    (window as any).__selectPickCard = handleSelectPickCard;
    return () => { try { delete (window as any).__selectPickCard; } catch {} };
  }, []);

  // Reset pick filters whenever the picker opens
  useEffect(() => {
    if (pickModal.open) {
      // If a pick activator is present (caller set filters programmatically), preserve those filters.
      // Also preserve filters if the caller already set pickSelectedTypes (e.g., Stalefish wants bail/search only).
      // Otherwise reset filters to sane defaults when user opens the picker manually.
      if (!pickActivatorRef.current && (!pickSelectedTypes || pickSelectedTypes.length === 0)) {
        clearPickFilters();
        try { setPickEffectFilter('any'); } catch (e) {}
      }
    } else {
      // picker closed: clear any selection history/stacks
      try { pickHistoryRef.current = []; pickChosenStackRef.current = []; } catch (e) {}
    }

    // disable card hover scaling while certain modals are open (flip/pick) so large cards don't awkwardly scale
  try {
    (window as any).__disable_card_hover_scale__ = !!(pickModal.open || flipModal.open);
  } catch (e) {}

  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [pickModal.open, flipModal.open]);

  const [chooserModal, setChooserModal] = useState<{ open: boolean; title?: string }>({ open: false });
  const chooserResolveRef = useRef<((choice: { skaterId: string | null; obstacleId: string | null } | null) => void) | null>(null);
  const [chooserSelection, setChooserSelection] = useState<{ skaterId: string | null; obstacleId: string | null }>({ skaterId: null, obstacleId: null });

  // FDR Park chooser (choose which trick in the current line gains +1 flip)
  const [fdrModal, setFdrModal] = useState<{ open: boolean; title?: string }>({ open: false });
  const fdrResolveRef = useRef<((uniqueId: string | null) => void) | null>(null);
  const [fdrSelection, setFdrSelection] = useState<string | null>(null);

  function openFDRChooser(title?: string) {
    return new Promise<string | null>((resolve) => {
      fdrResolveRef.current = resolve;
      setFdrSelection(null);
      setFdrModal({ open: true, title });
    });
  }

  function openObstacleTarget(owner: 'player' | 'opponent', title?: string) {
    return new Promise<string | null>((resolve) => {
      // Auto-resolve for AI opponent in single-player mode
      try {
        const isAIOpponentActing = !multiplayerActive && state.currentPlayer === 'opponent';
        if (isAIOpponentActing) {
          const pool = owner === 'player' ? state.playerObstacles : state.opponentObstacles;
          if (pool.length) {
            const pick = pool[Math.floor(Math.random() * pool.length)].uniqueId;
            setTimeout(() => resolve(pick), botDelay(450));
            return;
          }
          setTimeout(() => resolve(null), 0);
          return;
        }
      } catch (e) { console.warn('openObstacleTarget auto-select error', e); }

      obstacleTargetResolveRef.current = resolve;
      setObstacleTargetSelection(null);
      setObstacleTargetModal({ open: true, owner, title });
    });
  }

  // Centered alert modal (replaces window.alert)
  const [centerAlertModal, setCenterAlertModal] = useState<{ open: boolean; title?: string; message?: string }>({ open: false });
  const centerAlertResolveRef = useRef<(() => void) | null>(null);
  const botRunningRef = useRef(false);
  const prevZoomRef = useRef<number | null>(null);
  useEffect(() => { botRunningRef.current = botRunning; }, [botRunning]);

  // helper to scale delays in bot mode and ensure opponent animations are ~3s
  // For any action performed by the opponent, force a 3000ms duration so card popups, trick lines, and bail animations are slower.
  const BOT_OPP_MS = 3000;
  const botDelay = (ms: number) => {
    try {
      // For bot-vs-bot matches always use 3000ms so each action is visible
      if (botVsBot) return BOT_OPP_MS;
      // If it's currently the opponent's turn, return BOT_OPP_MS for consistent opponent animation pacing.
      if (state && state.currentPlayer === 'opponent') return BOT_OPP_MS;
    } catch (e) {}
    // Otherwise, return the requested ms
    return Math.round(ms);
  };

  // Auto-zoom out when entering bot vs bot mode, restore on exit
  useEffect(() => {
    if (botRunning) {
      // preserve previous zoom and set to a zoomed-out view to show both fields
      setZoomPercent((p) => { if (prevZoomRef.current == null) prevZoomRef.current = p; return 75; });
    } else {
      if (prevZoomRef.current != null) { setZoomPercent(prevZoomRef.current); prevZoomRef.current = null; }
    }
  }, [botRunning]);


  function showCenterAlert(message: string, title?: string) {
    return new Promise<void>((resolve) => {
      // In bot-vs-bot matches, auto-resolve center alerts to avoid UI blocking autonomous play
      if (botVsBot) {
        try { appendLog(`${title ?? 'Notice'}: ${message}`); } catch (e) {}
        resolve();
        return;
      }
      centerAlertResolveRef.current = resolve;
      setCenterAlertModal({ open: true, title, message });
      // resolve will be called when user clicks OK in the modal UI.
    });
  }

  // Centered confirm modal (replaces window.confirm) - returns true/false
  // Supports optional custom labels for the two choices (optionA, optionB). By default optionA='OK', optionB='Cancel'.
  const [confirmModal, setConfirmModal] = useState<{ open: boolean; title?: string; message?: string; optionA?: string; optionB?: string }>({ open: false });
  const confirmResolveRef = useRef<((res: boolean) => void) | null>(null);
  function openConfirm(message: string, title?: string, optionA: string = 'OK', optionB: string = 'Cancel') {
    return new Promise<boolean>((resolve) => {
      // In bot-vs-bot matches auto-select the primary option so no UI is required
      if (botVsBot) {
        try { appendLog(`${title ?? 'Confirm'}: auto-selected ${optionA}`); } catch (e) {}
        resolve(true);
        return;
      }
      confirmResolveRef.current = resolve;
      setConfirmModal({ open: true, title, message, optionA, optionB });
    });
  }

  // Board! modal: when a bail is about to be applied to a player's skater and the player has a Board! in hand,
  // offer 2 options: Protect one skater, or Discard 1 card to be protected from all bail this turn. Cancel returns card to hand.
  const [boardModal, setBoardModal] = useState<{ open: boolean; title?: string; message?: string }>({ open: false });
  const boardResolveRef = useRef<((res: 'protectOne' | 'discardAll' | null) => void) | null>(null);
  function openBoardModal(message?: string, title?: string) {
    return new Promise<'protectOne' | 'discardAll' | null>((resolve) => {
      // In bot-vs-bot mode default to 'protectOne' (AI chooses protective option)
      if (botVsBot) {
        try { appendLog(`${title ?? 'Board!'}: auto-selected protectOne`); } catch (e) {}
        resolve('protectOne');
        return;
      }
      boardResolveRef.current = resolve;
      setBoardModal({ open: true, title, message });
    });
  }

  // Pro popup when a skater turns pro (shows for 3s)
  const [proPopup, setProPopup] = useState<{ open: boolean; skater?: RuntimeCard | null; obstacle?: RuntimeCard | null }>({ open: false, skater: null, obstacle: null });

  // End-game overlay state (win/lose celebration)
  const [endOverlay, setEndOverlay] = useState<{ type: 'win' | 'lose' | null; visible: boolean }>({ type: null, visible: false });
  // guard to prevent the end overlay/animation from being triggered or playing twice
  const endOverlayShownRef = useRef<boolean>(false);
  useEffect(() => {
    try {
      if (endOverlay.visible && endOverlay.type) {
        // mark overlay shown so subsequent triggerEnd calls don't re-run the animation
        endOverlayShownRef.current = true;
      } else {
        endOverlayShownRef.current = false;
      }
    } catch (e) { console.warn('endOverlay effect error', e); }
    return () => { try { endOverlayShownRef.current = false; } catch (e) {} };
  }, [endOverlay.visible, endOverlay.type]);

  // Play a short fanfare (approx) using WebAudio
  function playFanfare() {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const notes = [523.25, 659.25, 783.99, 1046.5];
      const now = ctx.currentTime + 0.05;
      notes.forEach((n, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = n;
        o.connect(g);
        g.connect(ctx.destination);
        g.gain.value = 0;
        o.start(now + i * 0.18);
        g.gain.linearRampToValueAtTime(0.2, now + i * 0.18 + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, now + i * 0.18 + 0.16);
        o.stop(now + i * 0.18 + 0.18);
      });
    } catch (e) { console.warn('fanfare error', e); }
  }

  // Play a sad/death sound (descending tones)
  function playSad() {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const notes = [440, 329.63, 261.63, 220];
      const now = ctx.currentTime + 0.05;
      notes.forEach((n, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square';
        o.frequency.value = n;
        o.connect(g);
        g.connect(ctx.destination);
        g.gain.value = 0;
        o.start(now + i * 0.26);
        g.gain.linearRampToValueAtTime(0.25, now + i * 0.26 + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, now + i * 0.26 + 0.22);
        o.stop(now + i * 0.26 + 0.24);
      });
    } catch (e) { console.warn('sad sound error', e); }
  }

  // Trigger end overlay
  function triggerEnd(type: 'win' | 'lose') {
    // prevent re-triggering/duplicate animations if overlay is already shown
    if (endOverlayShownRef.current || endOverlay.visible) return;
    endOverlayShownRef.current = true;
    setEndOverlay({ type, visible: true });
    // play appropriate sound
    setTimeout(() => { if (type === 'win') playFanfare(); else playSad(); }, 50);
  }

  // hand discard picker (choose N cards from hand to discard)
  const [handPickModal, setHandPickModal] = useState<{ open: boolean; count: number; title?: string }>({ open: false, count: 0 });
  const handPickerResolveRef = useRef<((cards: RuntimeCard[] | null) => void) | null>(null);
  const [handPickerSelection, setHandPickerSelection] = useState<string[]>([]);

  // Driveway picker: choose N tricks from the current trick line to return to hand when The Driveway limits apply
  const [drivePickModal, setDrivePickModal] = useState<{ open: boolean; count: number; title?: string }>({ open: false, count: 0 });
  const drivePickerResolveRef = useRef<((cards: RuntimeCard[] | null) => void) | null>(null);
  const [drivePickerSelection, setDrivePickerSelection] = useState<string[]>([]);

  // instant interrupt modal (player can play instants during opponent's line)
  const [instantModal, setInstantModal] = useState<{ open: boolean; ownerPerforming?: 'player' | 'opponent' | null; contextCard?: RuntimeCard | null; contextMessage?: string }>({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined });
  const instantResolveRef = useRef<((played: boolean) => void) | null>(null);

  // Sledge Hammer destroy modal: shows a video and message when an obstacle is destroyed by Sledge Hammer
  const [sledgeModal, setSledgeModal] = useState<{ open: boolean; obstacleName?: string | null; owner?: 'player' | 'opponent' | null }>({ open: false, obstacleName: null, owner: null });
  const sledgeVideoRef = useRef<HTMLVideoElement | null>(null);
  // Track the last-obstacle that triggered the sledge modal to avoid reopening it repeatedly for the same destroy event
  const lastSledgeShownForRef = useRef<string | null>(null);
  // Ensure Sledge Hammer video starts from beginning and attempts to play when modal opens
  useEffect(() => {
    try {
      if (sledgeModal.open && sledgeVideoRef.current) {
        try { sledgeVideoRef.current.currentTime = 0; } catch(e) {}
        try { sledgeVideoRef.current.play().catch(() => {}); } catch(e) {}
      }
    } catch (e) {}
  }, [sledgeModal.open]);

  // Ensure we unpause if an instant modal was opened programmatically and closed without resolving the instantResolve.
  useEffect(() => {
    try {
      if (!instantModal.open && pausedByInstantRef.current) {
        pausedByInstantRef.current = false;
        try { setAwaitingInstantInput(false); } catch (e) {}
      }
    } catch (e) {}
  }, [instantModal.open]);
  // Guard to avoid re-entrancy when resolving an instant from the modal (prevents clicking multiple instants quickly)
  const instantProcessingRef = useRef<boolean>(false);

  // After instantModal is declared, replace the earlier simple card-view handler with a context-aware handler
  useEffect(() => {
    if (!isMobile) return;
    const handler = (ev: any) => {
      try {
        const card: RuntimeCard | null = ev?.detail || null;
        if (!card) return;
        // determine list context: prefer active pick/modals when open
        try {
          // Instant modal: show instants in that hand
          if (instantModal.open && instantModal.ownerPerforming) {
            const hand = instantModal.ownerPerforming === 'opponent' ? state.playerHand : state.opponentHand;
            const instants = hand.filter((c) => cardPlayableInInstant(c, instantModal.ownerPerforming as any));
            const idx = instants.findIndex((c) => c.uniqueId === card.uniqueId);
            viewContextRef.current = { list: instants, idx: Math.max(0, idx) };
            setViewCardModal({ open: true, card });
            return;
          }

          if (pickModal.open) {
            // compute current displayed pick list (deck/discard/both)
            if (pickModal.which === 'both') {
              const deckFiltered = state.playerDeck.filter((c) => matchesPickFilters(c));
              const discFiltered = state.playerDiscard.filter((c) => matchesPickFilters(c));
              const organized = organizeDeck(deckFiltered);
              const combined = [...organized, ...discFiltered];
              const idx = combined.findIndex((c) => c.uniqueId === card.uniqueId);
              viewContextRef.current = { list: combined, idx: Math.max(0, idx) };
              setViewCardModal({ open: true, card });
              return;
            }
            const raw = pickModal.which === 'deck' ? state.playerDeck : state.playerDiscard;
            const filtered = (pickModal.which === 'deck' ? organizeDeck(raw.filter((c) => matchesPickFilters(c))) : raw.filter((c) => matchesPickFilters(c)));
            const idx = filtered.findIndex((c) => c.uniqueId === card.uniqueId);
            viewContextRef.current = { list: filtered, idx: Math.max(0, idx) };
            setViewCardModal({ open: true, card });
            return;
          }

          if (handPickModal.open) {
            const list = [...state.playerHand];
            const idx = list.findIndex((c) => c.uniqueId === card.uniqueId);
            viewContextRef.current = { list, idx: Math.max(0, idx) };
            setViewCardModal({ open: true, card });
            return;
          }

          if (drivePickModal.open) {
            const list = [...state.trickLine];
            const idx = list.findIndex((c) => c.uniqueId === card.uniqueId);
            viewContextRef.current = { list, idx: Math.max(0, idx) };
            setViewCardModal({ open: true, card });
            return;
          }

          // default: player's hand view
          const handList = [...state.playerHand];
          const idx = handList.findIndex((c) => c.uniqueId === card.uniqueId);
          viewContextRef.current = { list: handList, idx: Math.max(0, idx) };
          setViewCardModal({ open: true, card });
        } catch (e) {
          // fallback
          viewContextRef.current = null;
          setViewCardModal({ open: true, card });
        }
      } catch (e) {}
    };
    // install as current handler
    cardViewHandlerRef.current = handler;
    return () => { try { cardViewHandlerRef.current = null; } catch (e) {} };
  }, [isMobile, pickModal.open, instantModal.open, handPickModal.open, drivePickModal.open, state.playerHand, state.playerDeck, state.playerDiscard, state.trickLine]);

  // skater target modal for selecting which skater to inflict bail on
  const [skaterTargetModal, setSkaterTargetModal] = useState<{ open: boolean; owner?: 'player' | 'opponent'; title?: string; exclude?: string[]; pro?: boolean; allowYourChoice?: boolean; viewOwner?: 'player' | 'opponent' }>({ open: false, exclude: [], pro: false, allowYourChoice: false, viewOwner: undefined });
  const skaterTargetResolveRef = useRef<((uniqueId: string | null) => void) | null>(null);
  const [skaterTargetSelection, setSkaterTargetSelection] = useState<string | null>(null);

  // Obstacle target modal (for selecting an obstacle on either side)
  const [obstacleTargetModal, setObstacleTargetModal] = useState<{ open: boolean; owner?: 'player' | 'opponent'; title?: string }>({ open: false });
  const obstacleTargetResolveRef = useRef<((uniqueId: string | null) => void) | null>(null);
  const [obstacleTargetSelection, setObstacleTargetSelection] = useState<string | null>(null);

  // dice modal to show a single die roll
  const [diceModal, setDiceModal] = useState<{ open: boolean; result?: number }>({ open: false });
  const diceResolveRef = useRef<((n: number | null) => void) | null>(null);

  // coin modal to show a single coin flip result
  const [coinModal, setCoinModal] = useState<{ open: boolean; result?: boolean }>({ open: false });
  const coinResolveRef = useRef<((b: boolean | null) => void) | null>(null);
  const coinForceCloseTimerRef = useRef<number | null>(null);
  const [coinModalLarge, setCoinModalLarge] = useState<boolean>(false);
  const initialFlipLargeRef = useRef<boolean>(false);

  // ensure hover-disable flag also respects coin modal (declared below so we set it here)
  useEffect(() => {
    try { (window as any).__disable_card_hover_scale__ = !!(pickModal.open || flipModal.open || coinModal.open); } catch (e) {}
  }, [pickModal.open, flipModal.open, coinModal.open]);
  function closeCoinModal() {
    try { if (coinForceCloseTimerRef.current) { clearTimeout(coinForceCloseTimerRef.current); coinForceCloseTimerRef.current = null; } } catch {}
    try { setCoinModal({ open: false, result: undefined }); } catch {}
    try { if (coinResolveRef.current) { coinResolveRef.current(null); coinResolveRef.current = null; } } catch {}
  }


  // opponent face-down hand pick ("randomized order but player picks")
  const [opponentHandPickModal, setOpponentHandPickModal] = useState<{ open: boolean; title?: string; order?: string[] }>({ open: false });
  const opponentHandPickerResolveRef = useRef<((uniqueId: string | null) => void) | null>(null);
  const [opponentHandPickOrder, setOpponentHandPickOrder] = useState<string[]>([]);

  // centered card reveal modal (used by Water Break)
  const [cardRevealModal, setCardRevealModal] = useState<{ open: boolean; card?: RuntimeCard | null; title?: string }>({ open: false, card: null });
  const cardRevealResolveRef = useRef<((swap: boolean | null) => void) | null>(null);

  // active card modal to show opponent activations
  const [activeCardModal, setActiveCardModal] = useState<{ open: boolean; card?: RuntimeCard | null }>({ open: false, card: null });
  // textual description to show alongside enlarged opponent card (details of what the opponent did)
  const [activeCardDescription, setActiveCardDescription] = useState<string | null>(null);
  // music modal state (single popup for all music controls)
  const [musicModalOpen, setMusicModalOpen] = useState(false);
  // milliseconds to show opponent's played card in center
  // shortened to 2500ms so card/flip visuals are quicker for the player by default
  const ACTIVE_CARD_LINGER_MS = 2500;
  // opponent/bot card and bail animations should be 3000ms to give readable pacing
  const OPPONENT_ANIM_MS = 3000;
  // coin flip timing (use a slightly longer duration for a slower, more elegant flip)
  const COIN_FLIP_DURATION_MS = 3500;
  const COIN_REVEAL_DELAY_MS = Math.floor(COIN_FLIP_DURATION_MS * 0.7); // reveal partway through the flip

  // Simple WebAudio SFX (no external assets) - safe, tiny sounds
  function playSfx(kind: 'play' | 'click' | 'flip' | 'land' | 'fail' | 'bail' | 'instant-bail' | 'coin' | 'pro', sizePx?: number) {
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      // prefer existing music context so SFX can be routed through the shared sfx gain
      const useExternal = !!musicCtxRef.current && !!sfxGainRef.current;
      const ctx: AudioContext = useExternal ? (musicCtxRef.current as AudioContext) : new Ctx();
      const now = ctx.currentTime;
      // If not using external music context, create a local master gain to scale SFX by sfxVol
      let localMaster: GainNode | null = null;
      if (!useExternal) {
        try {
          localMaster = ctx.createGain();
          localMaster.gain.setValueAtTime(Math.max(0, Math.min(1, sfxVol)), now);
          localMaster.connect(ctx.destination);
        } catch {}
      }

      const connectOut = (node: GainNode) => {
        if (useExternal) {
          try { node.connect(sfxGainRef.current as GainNode); } catch { node.connect(ctx.destination); }
        } else {
          try { if (localMaster) node.connect(localMaster); else node.connect(ctx.destination); } catch { try { node.connect(ctx.destination); } catch {} }
        }
      };

      if (kind === 'click') {
        // pitch depends on button width: larger buttons -> lower pitch, smaller -> higher pitch
        try {
          const width = Math.max(24, Math.min(320, (sizePx || 120)));
          const minW = 24; const maxW = 240;
          const minFreq = 450; const maxFreq = 2200;
          const norm = Math.max(0, Math.min(1, (width - minW) / (maxW - minW)));
          // small width => norm ~0 => freq = maxFreq; large width => norm~1 => freq=minFreq
          const bodyFreq = Math.round(maxFreq - norm * (maxFreq - minFreq));

          const o1 = ctx.createOscillator(); const g1 = ctx.createGain();
          o1.type = 'sine'; o1.frequency.value = Math.max(120, bodyFreq * 0.45);
          g1.gain.setValueAtTime(0, now);
          g1.gain.linearRampToValueAtTime(0.06, now + 0.002);
          g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
          o1.connect(g1); connectOut(g1);
          o1.start(now); o1.stop(now + 0.12);

          const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
          o2.type = 'square'; o2.frequency.value = Math.max(800, bodyFreq * 2.2);
          g2.gain.setValueAtTime(0, now);
          g2.gain.linearRampToValueAtTime(0.08, now + 0.001);
          g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
          o2.connect(g2); connectOut(g2);
          o2.start(now); o2.stop(now + 0.06);
        } catch (e) {}
      } else if (kind === 'instant-bail') {
        // low, sharp thud + short metallic crunch for opponent-inflicted bail
        try {
          const o1 = ctx.createOscillator(); const g1 = ctx.createGain();
          o1.type = 'sine'; o1.frequency.value = 120; // low thud
          g1.gain.setValueAtTime(0, now);
          g1.gain.linearRampToValueAtTime(0.18, now + 0.005);
          g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
          o1.connect(g1); connectOut(g1);
          o1.start(now); o1.stop(now + 0.28);

          const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
          o2.type = 'triangle'; o2.frequency.value = 1200; // crunchy hit
          g2.gain.setValueAtTime(0, now + 0.02);
          g2.gain.linearRampToValueAtTime(0.08, now + 0.035);
          g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
          const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(2600, now);
          o2.connect(g2); g2.connect(lp); connectOut(lp);
          o2.start(now + 0.02); o2.stop(now + 0.12);
        } catch (e) {}
      } else if (kind === 'flip') {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square';
        o.frequency.value = 900;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(0.06, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.25);
        o.connect(g);
        connectOut(g);
        o.start(now); o.stop(now + 0.26);
      } else if (kind === 'land') {
        const o1 = ctx.createOscillator();
        const o2 = ctx.createOscillator();
        const g = ctx.createGain();
        o1.type = 'sine'; o1.frequency.value = 880;
        o2.type = 'sine'; o2.frequency.value = 1320;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(0.06, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.5);
        o1.connect(g); o2.connect(g); connectOut(g);
        o1.start(now); o2.start(now + 0.03);
        o1.stop(now + 0.5); o2.stop(now + 0.53);
      } else if (kind === 'fail') {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = 'triangle'; o.frequency.value = 880;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(0.08, now + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
        o.connect(g); connectOut(g);
        o.start(now); o.stop(now + 0.18);
      } else if (kind === 'bail') {
        // extended womp womp: two longer low sweeps with richer timbre and more pitch bend
        const makeWomp = (startTime: number, dur: number, startFreq: number, endFreq: number) => {
          // two layered oscillators for body and sub
          const o1 = ctx.createOscillator(); const g1 = ctx.createGain();
          const o2 = ctx.createOscillator(); const g2 = ctx.createGain();

          o1.type = 'sine'; o1.frequency.setValueAtTime(startFreq, startTime);
          o1.frequency.linearRampToValueAtTime(endFreq, startTime + dur);

          o2.type = 'sawtooth'; o2.frequency.setValueAtTime(startFreq * 0.55, startTime);
          o2.frequency.linearRampToValueAtTime(endFreq * 0.5, startTime + dur);

          // gentle lowpass to keep it mellow
          const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1200, startTime);
          lp.frequency.exponentialRampToValueAtTime(400, startTime + dur);

          g1.gain.setValueAtTime(0.0001, startTime);
          g1.gain.linearRampToValueAtTime(0.2, startTime + 0.02);
          g1.gain.exponentialRampToValueAtTime(0.0003, startTime + dur + 0.05);

          g2.gain.setValueAtTime(0.00005, startTime);
          g2.gain.linearRampToValueAtTime(0.12, startTime + 0.02);
          g2.gain.exponentialRampToValueAtTime(0.0002, startTime + dur + 0.05);

          o1.connect(g1); o2.connect(g2);
          g1.connect(lp); g2.connect(lp); connectOut(lp);

        o1.start(startTime); o1.stop(startTime + dur + 0.04);
        o2.start(startTime); o2.stop(startTime + dur + 0.04);
        };
        // schedule two longer womps with deeper pitch bends
        makeWomp(now, 0.7, 260, 40);
        makeWomp(now + 0.6, 0.6, 220, 30);
      } else if (kind === 'play') {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = 'triangle'; o.frequency.value = 440;
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(0.04, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0007, now + 0.35);
        o.connect(g); connectOut(g);
        o.start(now); o.stop(now + 0.36);
      } else if (kind === 'coin') {
        // gentler, longer coin flip: layered filtered tones with smooth pitch glide and softer attack
        const body = ctx.createOscillator(); const bodyGain = ctx.createGain();
        const shine = ctx.createOscillator(); const shineGain = ctx.createGain();
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.setValueAtTime(500, now);

        // body: descending glide, longer for elegance
        const bodyDur = 1.8; // seconds
        body.type = 'sine';
        body.frequency.setValueAtTime(1200, now);
        body.frequency.exponentialRampToValueAtTime(700, now + bodyDur);
        bodyGain.gain.setValueAtTime(0.0001, now);
        bodyGain.gain.linearRampToValueAtTime(0.06, now + 0.03);
        bodyGain.gain.exponentialRampToValueAtTime(0.00015, now + bodyDur + 0.08);

        // shine: gentle shimmer on top
        shine.type = 'triangle';
        shine.frequency.setValueAtTime(2400, now);
        shine.frequency.exponentialRampToValueAtTime(1700, now + (bodyDur * 0.6));
        shineGain.gain.setValueAtTime(0.00005, now);
        shineGain.gain.linearRampToValueAtTime(0.035, now + 0.02);
        shineGain.gain.exponentialRampToValueAtTime(0.00003, now + (bodyDur * 0.9));

        body.connect(bodyGain); shine.connect(shineGain);
        bodyGain.connect(hp); shineGain.connect(hp); connectOut(hp);

        body.start(now); body.stop(now + bodyDur + 0.08);
        shine.start(now); shine.stop(now + (bodyDur * 0.9));
      } else if (kind === 'pro') {
        // short fanfare / applause approximation
        const gMaster = ctx.createGain();
        gMaster.gain.setValueAtTime(0.0001, now);
        gMaster.gain.linearRampToValueAtTime(0.16, now + 0.01);
        gMaster.gain.exponentialRampToValueAtTime(0.0006, now + 1.2);
        connectOut(gMaster);
        // chord
        const freqs = [523.25, 659.25, 784.0]; // C5, E5, G5
        freqs.forEach((f, idx) => {
          const o = ctx.createOscillator(); const gg = ctx.createGain();
          o.type = 'sawtooth'; o.frequency.value = f * (1 + idx * 0.002);
          gg.gain.setValueAtTime(0.0001, now + idx * 0.03);
          gg.gain.linearRampToValueAtTime(0.12, now + 0.02 + idx * 0.03);
          gg.gain.exponentialRampToValueAtTime(0.0005, now + 0.6 + idx * 0.05);
          o.connect(gg); gg.connect(gMaster);
          o.start(now + idx * 0.03); o.stop(now + 0.9 + idx * 0.03);
        });
        // sparkle
        const s = ctx.createOscillator(); const sg = ctx.createGain();
        s.type = 'triangle'; s.frequency.value = 1400;
        sg.gain.setValueAtTime(0.0001, now + 0.02);
        sg.gain.linearRampToValueAtTime(0.06, now + 0.04);
        sg.gain.exponentialRampToValueAtTime(0.0004, now + 0.6);
        s.connect(sg); sg.connect(gMaster);
        s.start(now + 0.02); s.stop(now + 0.6);
      }
      // close local context after a bit to not leak (don't close shared music ctx)
      if (!useExternal) setTimeout(() => { try { ctx.close(); } catch {} }, 1000);
    } catch (err) { console.warn('sfx error', err); }
  }

  // interrupt ref used by Session Ender to stop opponent lines
  const interruptRef = useRef(false);
  const sessionEnderRestartRef = useRef<{ requested?: boolean }>({ requested: false });
  // Track obstacles already destroyed by Sledge Hammer this turn to prevent duplicate effects/log spam
  const sledgeDestroyedOnceRef = useRef<Set<string>>(new Set());
  // pebble interrupt ref: when Pebble is played it records the skater uniqueId that should be prevented from performing
  // instantModifiedTrickLineRef: set true when an instant legitimately modifies the shared trickLine (so we don't incorrectly restore it)
  const instantModifiedTrickLineRef = useRef(false);
  const pebbleInterruptRef = useRef<string | null>(null);

  // play sfx when active card modal opens
  useEffect(() => {
    if (activeCardModal.open) playSfx('play');
  }, [activeCardModal.open]);

  // play a quiet click when user presses any .btn or BUTTON element for tactile feedback
  useEffect(() => {
    const handler = (ev: PointerEvent) => {
      try {
        const t = ev.target as HTMLElement | null;
        if (!t) return;
        const btnEl = t.closest && (t.closest('.btn') || t.tagName === 'BUTTON') ? (t.closest('.btn') || (t.tagName === 'BUTTON' ? t : null)) : null;
        let width: number | undefined = undefined;
        if (btnEl && btnEl instanceof HTMLElement) {
          try { const r = btnEl.getBoundingClientRect(); width = Math.round(r.width); } catch (e) {}
        }
        if (btnEl) {
          try { playSfx('click', width); } catch (e) {}
        }
      } catch (e) {}
    };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, []);

  // hand discard picker helper (choose N cards from player's hand to discard)
  function openHandDiscardPicker(count: number, title?: string) {
    return new Promise<RuntimeCard[] | null>((resolve) => {
      handPickerResolveRef.current = resolve;
      setHandPickerSelection([]);
      setHandPickModal({ open: true, count, title });
    });
  }

  // Driveway picker helper (choose N tricks from the current trick line to return to hand)
  function openDrivePicker(count: number, title?: string) {
    return new Promise<RuntimeCard[] | null>((resolve) => {
      drivePickerResolveRef.current = resolve;
      setDrivePickerSelection([]);
      setDrivePickModal({ open: true, count, title });
    });
  }

  const canPerform =
    state.currentPlayer === "player" &&
    state.trickLine.length > 0 &&
    !resolving &&
    state.playerSkaters.length > 0 &&
    (state.playedSkater || state.playerSkaters.some((sk) => !state.skatersUsedThisTurn.includes(sk.uniqueId)));

  const appendLog = useCallback((m: string) => {
    setLog((l) => [...l, m]);
  }, []);

  // Format a log entry for display in bot-vs-bot mode: map Player/Opponent to Bot 1/Bot 2
  const formatLogEntry = useCallback((entry: string) => {
    try {
      if (!botVsBot) return entry;
      return entry.replace(/\bPlayer\b/g, 'Bot 1').replace(/\bplayer\b/g, 'Bot 1').replace(/\bOpponent\b/g, 'Bot 2').replace(/\bopponent\b/g, 'Bot 2');
    } catch (e) { return entry; }
  }, [botVsBot]);

  function computeHints(): string[] {
    const hints: string[] = [];
    try {
      if (canPerform) hints.push('You can Perform Line: flip your current trick line.');
      if (state.playerHand.some(c => c.type === 'skater' && state.playerSkaters.length === 0)) hints.push('Play a Skater to your board to enable performing tricks.');
      if (state.playerHand.some(c => c.type === 'obstacle' && state.playerSkaters.length > 0)) hints.push('Play an Obstacle to increase multipliers for tricks.');

      // Search card suggestions: detect what search cards can fetch
      const searches = state.playerHand.filter(c => c.type === 'search');
      for (const s of searches) {
        const eff = String(s.effect || '').toUpperCase();
        if (eff.includes('SKATER')) hints.push(`Play ${s.name} to search your deck/discard for a Skater.`);
        else if (eff.includes('BAIL')) hints.push(`Play ${s.name} to fetch a Bail card and disrupt your opponent.`);
        else if (eff.includes('TRICK') || eff.includes('TRICKS')) hints.push(`Play ${s.name} to search for a Trick you need.`);
        else hints.push(`Play ${s.name} to search your deck for useful cards.`);
      }

      // Combo suggestions: obstacle + trick, or obstacle on board + trick in hand
      const obstaclesInHand = state.playerHand.filter(c => c.type === 'obstacle');
      const tricksInHand = state.playerHand.filter(c => c.type === 'trick');
      if (state.playerSkaters.length > 0 && obstaclesInHand.length && tricksInHand.length) {
        const o = obstaclesInHand[0];
        const t = tricksInHand.sort((a,b) => ((b as any).points??0) - ((a as any).points??0))[0];
        hints.push(`Combo: Play obstacle ${o.name} then play trick ${t.name} to take advantage of increased multipliers.`);
      } else if (state.playerSkaters.length > 0 && tricksInHand.length) {
        const t = tricksInHand.sort((a,b) => ((b as any).points??0) - ((a as any).points??0))[0];
        hints.push(`Play trick ${t.name} (high points) while you have skaters on board to score optimally.`);
      }

      // If you have an instant bail or interrupt, suggest timing
      const instants = state.playerHand.filter(c => (c.type === 'bail' || c.type === 'search') && String(c.effect||'').toUpperCase().includes('INSTANT'));
      if (instants.length) hints.push(`You have instant cards like ${instants.map(i => i.name).slice(0,2).join(', ')} — consider holding them to interrupt opponent's tricks.`);

      // Additional targeted tips
      if (state.playerHand.some(c => c.type === 'bail' && (String(c.effect||'').toUpperCase().includes('DISCARD') || String(c.effect||'').toUpperCase().includes('END')))) hints.push('Consider using disruptive Bail cards to break opponent combos or end their line early.');
      if (!canPerform && state.playerSkaters.length && state.trickLine.length===0) hints.push('Assemble a Trick Line (drag or click a trick to add) before performing.');
      if (state.playerDeck.length < 6) hints.push('Deck is getting low — consider conserving cards or using Search cards to refill.');

      // Trim duplicates and limit hints
      const unique = Array.from(new Set(hints));
      return unique.slice(0,5);
    } catch (e) { return ['No hints available']; }
  }

  function openHintModal() {
    setHintModal({ open: true, hints: computeHints() });
  }

  function initialGame(): GameState {
    const saved = loadSavedDeck();
    // If a saved custom deck exists, use it. Otherwise build a sensible 60-card default (not the entire ALL_CARDS set).
    const playerListCards: AnyCard[] = saved && saved.length ? saved : (() => {
      const defaults: AnyCard[] = [];
      // 1) Skaters: 7 skaters only flat (F) and vert (V)
      const skaters = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style ?? '').includes('F') || (c.style ?? '').includes('V'))).slice(0, 7);
      defaults.push(...skaters);

      // 2) Obstacles: 7 obstacles for street/vert with focus on X3 multipliers
      // Exclude Hubba (id 20) from default obstacles and prefer high multiplier obstacles
      const obstaclePreferred = ALL_CARDS.filter((c) => c.type === 'obstacle' && String(c.name).toUpperCase() !== 'HUBBA' && ((c.style ?? '').includes('S') || (c.style ?? '').includes('V')) && ((c.effect ?? '').includes('X3') || (c.effect ?? '').includes('X4')));
      const obstacleOthers = ALL_CARDS.filter((c) => c.type === 'obstacle' && String(c.name).toUpperCase() !== 'HUBBA' && ((c.style ?? '').includes('S') || (c.style ?? '').includes('V')) && !((c.effect ?? '').includes('X3') || (c.effect ?? '').includes('X4')));
      const obstacles: AnyCard[] = [];
      obstacles.push(...obstaclePreferred.slice(0, 7));
      if (obstacles.length < 7) obstacles.push(...obstacleOthers.slice(0, 7 - obstacles.length));
      defaults.push(...obstacles.slice(0, 7));

      // 3) Bail cards: 6 reliable bail cards
      const bails = ALL_CARDS.filter((c) => c.type === 'bail');
      defaults.push(...bails.slice(0, 6));

      // 4) Search cards: 6 search cards from available searches
      const searches = ALL_CARDS.filter((c) => c.type === 'search');
      defaults.push(...searches.slice(0, 6));

      // 5) Fill the rest with unique tricks up to 60.
      const tricks = ALL_CARDS.filter((c) => c.type === 'trick');
      for (const t of tricks) {
        if (defaults.length >= 60) break;
        if (!defaults.find((d) => d.id === t.id)) defaults.push(t);
      }
      // If still somehow short (unlikely), allow additional unique picks from other pools
      if (defaults.length < 60) {
        const extraPool = [...searches, ...bails, ...tricks];
        for (const t of extraPool) {
          if (defaults.length >= 60) break;
          if (!defaults.find((d) => d.id === t.id)) defaults.push(t);
        }
      }

      // Ensure Sledge Hammer (id 100) is present by replacing one trick card so deck size remains 60
      const sledge = ALL_CARDS.find((c) => c.id === 100);
      if (sledge) {
        const trickIdx = defaults.findIndex((c) => c.type === 'trick');
        if (trickIdx !== -1) {
          defaults[trickIdx] = sledge;
        } else {
          // fallback: if no trick found (unlikely), replace last card
          defaults[defaults.length - 1] = sledge;
        }
      }

      // Also ensure Massive Toe Drag (id 101) is present by replacing another trick
      const massive = ALL_CARDS.find((c) => c.id === 101);
      if (massive) {
        const trickIdx2 = defaults.findIndex((c) => c.type === 'trick' && c.id !== 100);
        if (trickIdx2 !== -1) defaults[trickIdx2] = massive; else defaults[defaults.length - 1] = massive;
      }

      return defaults.slice(0, 60);
    })();

    const playerList = playerListCards.map(createCard);

    const playerDeck = shuffle([...playerList]);
    const opponentDeck = buildStrongOpponentDeck();
    const playerHand: RuntimeCard[] = [];
    const opponentHand: RuntimeCard[] = [];
    for (let i = 0; i < 5; i++) {
      playerHand.push(playerDeck.pop()!);
      opponentHand.push(opponentDeck.pop()!);
    }

    // Ensure starting hands contain at least 1 skater and 1 obstacle for both players
    function ensureTypeInHand(hand: RuntimeCard[], deck: RuntimeCard[], type: string) {
      const has = hand.some((c) => c.type === type);
      if (!has) {
        const idx = deck.findIndex((c) => c.type === type);
        if (idx !== -1) {
          // take the desired card from deck and replace a random card in hand
          const [found] = deck.splice(idx, 1);
          if (hand.length > 0) {
            // replace a random card in hand and put the removed card back on top of deck
            const replaceIdx = Math.floor(Math.random() * hand.length);
            const [removed] = hand.splice(replaceIdx, 1, found);
            deck.push(removed);
          } else {
            hand.push(found);
          }
        }
      }
    }

    ensureTypeInHand(playerHand, playerDeck, "skater");
    ensureTypeInHand(playerHand, playerDeck, "obstacle");
    ensureTypeInHand(opponentHand, opponentDeck, "skater");
    ensureTypeInHand(opponentHand, opponentDeck, "obstacle");

    return {
      playerDeck,
      playerHand,
      playerDiscard: [],
      playerSkaters: [],
      playerObstacles: [],
      playerProSkaters: [],
      opponentSkaters: [],
      opponentObstacles: [],
      opponentProSkaters: [],
      opponentHand,
      opponentDeck,
      opponentDiscard: [],
      trickLine: [],
      currentPlayer: "player",
      playedSkater: false,
      playedObstacle: false,
      opponentPlayedSkater: false,
      opponentPlayedObstacle: false,
      landedTricks: [],
      skatersUsedThisTurn: [],
      usedObstaclesThisTurn: [],
      usedCardNamesThisTurn: [],
      usedCardNameCounts: {},
      __armedObstacles: [],
      // per-turn restriction: whether Shinner was used by the player this turn
      __shinnerUsedThisTurn: false,
      playerHadSkater: false,
      opponentHadSkater: false,
    };
  }

  // Build a complete game state using the chosen player deck option
  function buildGameStateForOption(option: 'slot1'|'slot2'|'slot3'|'ai_flat'|'ai_street'|'ai_park'|'ai_vert', opponentDeckOverride?: RuntimeCard[]): GameState {
    // Build player list of AnyCard (not runtime) based on option
    let playerListCards: AnyCard[] = [];
    if (option === 'slot1' || option === 'slot2' || option === 'slot3') {
      try {
        const raw = localStorage.getItem(SLOTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        const idx = option === 'slot1' ? 0 : option === 'slot2' ? 1 : 2;
        if (Array.isArray(parsed) && parsed[idx] && Array.isArray(parsed[idx].ids)) {
          const ids: number[] = parsed[idx].ids || [];
          // Preserve exact order and duplicates from saved slot when constructing player's deck
          playerListCards = ids.map((id) => ALL_CARDS.find((c) => c.id === id)).filter(Boolean) as AnyCard[];
        }
      } catch (e) { }
    }
    if (option === 'ai_flat') {
      const any = buildPresetAnyByStyle('F');
      const deckRuntime = any.map(createCard);
      return buildGameStateFromRuntimes(deckRuntime, opponentDeckOverride);
    }
    if (option === 'ai_street') {
      const any = buildPresetAnyByStyle('S');
      const deckRuntime = any.map(createCard);
      return buildGameStateFromRuntimes(deckRuntime, opponentDeckOverride);
    }
    if (option === 'ai_park') {
      const any = buildPresetAnyByStyle('P');
      const deckRuntime = any.map(createCard);
      return buildGameStateFromRuntimes(deckRuntime, opponentDeckOverride);
    }
    if (option === 'ai_vert') {
      const any = buildPresetAnyByStyle('V');
      const deckRuntime = any.map(createCard);
      return buildGameStateFromRuntimes(deckRuntime, opponentDeckOverride);
    }

    // If no slot matched or slot empty, fall back to default deck construction
    if (playerListCards.length === 0) {
      // default deck construction (same logic as initialGame default branch)
      const defaults: AnyCard[] = [];
      const skaters = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style ?? '').includes('F') || (c.style ?? '').includes('V'))).slice(0, 7);
      defaults.push(...skaters);

      const obstaclePreferred = ALL_CARDS.filter((c) => c.type === 'obstacle' && String(c.name).toUpperCase() !== 'HUBBA' && ((c.style ?? '').includes('S') || (c.style ?? '').includes('V')) && ((c.effect ?? '').includes('X3') || (c.effect ?? '').includes('X4')));
      const obstacleOthers = ALL_CARDS.filter((c) => c.type === 'obstacle' && String(c.name).toUpperCase() !== 'HUBBA' && ((c.style ?? '').includes('S') || (c.style ?? '').includes('V')) && !((c.effect ?? '').includes('X3') || (c.effect ?? '').includes('X4')));
      const obstacles: AnyCard[] = [];
      obstacles.push(...obstaclePreferred.slice(0, 7));
      if (obstacles.length < 7) obstacles.push(...obstacleOthers.slice(0, 7 - obstacles.length));
      defaults.push(...obstacles.slice(0, 7));

      const bails = ALL_CARDS.filter((c) => c.type === 'bail');
      defaults.push(...bails.slice(0, 6));

      const searches = ALL_CARDS.filter((c) => c.type === 'search');
      defaults.push(...searches.slice(0, 6));

      const tricks = ALL_CARDS.filter((c) => c.type === 'trick');
      for (const t of tricks) {
        if (defaults.length >= 60) break;
        if (!defaults.find((d) => d.id === t.id)) defaults.push(t);
      }
      if (defaults.length < 60) {
        const extraPool = [...searches, ...bails, ...tricks];
        for (const t of extraPool) {
          if (defaults.length >= 60) break;
          if (!defaults.find((d) => d.id === t.id)) defaults.push(t);
        }
      }

      const sledge = ALL_CARDS.find((c) => c.id === 100);
      if (sledge) {
        const trickIdx = defaults.findIndex((c) => c.type === 'trick');
        if (trickIdx !== -1) defaults[trickIdx] = sledge; else defaults[defaults.length - 1] = sledge;
      }
      const massive = ALL_CARDS.find((c) => c.id === 101);
      if (massive) {
        const trickIdx2 = defaults.findIndex((c) => c.type === 'trick' && c.id !== 100);
        if (trickIdx2 !== -1) defaults[trickIdx2] = massive; else defaults[defaults.length - 1] = massive;
      }

      playerListCards = defaults.slice(0, 60);
    }

    // Convert AnyCard[] to runtime and build game state
    const playerDeck = shuffle(playerListCards.map(createCard));
    const opponentDeck = opponentDeckOverride ? opponentDeckOverride.slice() : buildStrongOpponentDeck();

    const playerHand: RuntimeCard[] = [];
    const opponentHand: RuntimeCard[] = [];
    for (let i = 0; i < 5; i++) {
      playerHand.push(playerDeck.pop()!);
      opponentHand.push(opponentDeck.pop()!);
    }

    function ensureTypeInHand(hand: RuntimeCard[], deck: RuntimeCard[], type: string) {
      const has = hand.some((c) => c.type === type);
      if (!has) {
        const idx = deck.findIndex((c) => c.type === type);
        if (idx !== -1) {
          const [found] = deck.splice(idx, 1);
          if (hand.length > 0) {
            const replaceIdx = Math.floor(Math.random() * hand.length);
            const [removed] = hand.splice(replaceIdx, 1, found);
            deck.push(removed);
          } else {
            hand.push(found);
          }
        }
      }
    }

    ensureTypeInHand(playerHand, playerDeck, "skater");
    ensureTypeInHand(playerHand, playerDeck, "obstacle");
    ensureTypeInHand(opponentHand, opponentDeck, "skater");
    ensureTypeInHand(opponentHand, opponentDeck, "obstacle");

    return {
      playerDeck,
      playerHand,
      playerDiscard: [],
      playerSkaters: [],
      playerObstacles: [],
      playerProSkaters: [],
      opponentSkaters: [],
      opponentObstacles: [],
      opponentProSkaters: [],
      opponentHand,
      opponentDeck,
      opponentDiscard: [],
      trickLine: [],
      currentPlayer: "player",
      playedSkater: false,
      playedObstacle: false,
      opponentPlayedSkater: false,
      opponentPlayedObstacle: false,
      landedTricks: [],
      skatersUsedThisTurn: [],
      usedObstaclesThisTurn: [],
      usedCardNamesThisTurn: [],
      usedCardNameCounts: {},
      __armedObstacles: [],
      __shinnerUsedThisTurn: false,
      playerHadSkater: false,
      opponentHadSkater: false,
    } as GameState;
  }

  // Helper to build a game state when the player deck is already a runtime deck
  function buildGameStateFromRuntimes(playerRuntimeDeck: RuntimeCard[], opponentDeckOverride?: RuntimeCard[]): GameState {
    const playerDeck = shuffle(playerRuntimeDeck.slice());
    const opponentDeck = opponentDeckOverride ? opponentDeckOverride.slice() : buildStrongOpponentDeck();
    const playerHand: RuntimeCard[] = [];
    const opponentHand: RuntimeCard[] = [];
    for (let i = 0; i < 5; i++) {
      playerHand.push(playerDeck.pop()!);
      opponentHand.push(opponentDeck.pop()!);
    }
    function ensureTypeInHand(hand: RuntimeCard[], deck: RuntimeCard[], type: string) {
      const has = hand.some((c) => c.type === type);
      if (!has) {
        const idx = deck.findIndex((c) => c.type === type);
        if (idx !== -1) {
          const [found] = deck.splice(idx, 1);
          if (hand.length > 0) {
            const replaceIdx = Math.floor(Math.random() * hand.length);
            const [removed] = hand.splice(replaceIdx, 1, found);
            deck.push(removed);
          } else {
            hand.push(found);
          }
        }
      }
    }
    ensureTypeInHand(playerHand, playerDeck, "skater");
    ensureTypeInHand(playerHand, playerDeck, "obstacle");
    ensureTypeInHand(opponentHand, opponentDeck, "skater");
    ensureTypeInHand(opponentHand, opponentDeck, "obstacle");

    return {
      playerDeck,
      playerHand,
      playerDiscard: [],
      playerSkaters: [],
      playerObstacles: [],
      playerProSkaters: [],
      opponentSkaters: [],
      opponentObstacles: [],
      opponentProSkaters: [],
      opponentHand,
      opponentDeck,
      opponentDiscard: [],
      trickLine: [],
      currentPlayer: "player",
      playedSkater: false,
      playedObstacle: false,
      opponentPlayedSkater: false,
      opponentPlayedObstacle: false,
      landedTricks: [],
      skatersUsedThisTurn: [],
      usedObstaclesThisTurn: [],
      usedCardNamesThisTurn: [],
      usedCardNameCounts: {},
      __armedObstacles: [],
      __shinnerUsedThisTurn: false,
      playerHadSkater: false,
      opponentHadSkater: false,
    } as GameState;
  }

  function resetGame(deckOption?: typeof selectedDeck) {
    // Hard reset UI: clear logs and all transient modals/animations/promises
    setLog([]);
    const chosenDeck = typeof deckOption === 'string' ? deckOption : undefined;

    try { setResolving(false); } catch (e) {}
    try { pausedByInstantRef.current = false; try { setAwaitingInstantInput(false); } catch (e) {} } catch (e) {}

    // cancel/resolve any pending UI promises to avoid hangs
    try {
      if (coinResolveRef.current) { try { coinResolveRef.current(null); } catch {} coinResolveRef.current = null; }
      if (diceResolveRef.current) { try { diceResolveRef.current(null); } catch {} diceResolveRef.current = null; }
      if (instantResolveRef.current) { try { instantResolveRef.current(false); } catch {} instantResolveRef.current = null; }
      if (pickerResolveRef.current) { try { pickerResolveRef.current(null); } catch {} pickerResolveRef.current = null; }
      if (chooserResolveRef.current) { try { chooserResolveRef.current(null); } catch {} chooserResolveRef.current = null; }
      if (fdrResolveRef.current) { try { fdrResolveRef.current(null); } catch {} fdrResolveRef.current = null; }
      if (obstacleTargetResolveRef.current) { try { obstacleTargetResolveRef.current(null); } catch {} obstacleTargetResolveRef.current = null; }
      if (skaterTargetResolveRef.current) { try { skaterTargetResolveRef.current(null); } catch {} skaterTargetResolveRef.current = null; }
      if (handPickerResolveRef.current) { try { handPickerResolveRef.current(null); } catch {} handPickerResolveRef.current = null; }
      if (drivePickerResolveRef.current) { try { drivePickerResolveRef.current(null); } catch {} drivePickerResolveRef.current = null; }
      if (opponentHandPickerResolveRef.current) { try { opponentHandPickerResolveRef.current(null); } catch {} opponentHandPickerResolveRef.current = null; }
      if (cardRevealResolveRef.current) { try { cardRevealResolveRef.current(null); } catch {} cardRevealResolveRef.current = null; }
      if (confirmResolveRef.current) { try { confirmResolveRef.current(false); } catch {} confirmResolveRef.current = null; }
      if (centerAlertResolveRef.current) { try { centerAlertResolveRef.current(); } catch {} centerAlertResolveRef.current = null; }
      if (pickerTimeoutRef.current) { try { window.clearTimeout(pickerTimeoutRef.current); } catch {} pickerTimeoutRef.current = null; }
      if (flipSafetyTimerRef.current) { try { clearTimeout(flipSafetyTimerRef.current); } catch {} flipSafetyTimerRef.current = null; }
      if (flipForceCloseTimerRef.current) { try { clearTimeout(flipForceCloseTimerRef.current); } catch {} flipForceCloseTimerRef.current = null; }
    } catch (e) { console.warn('resetGame cancel resolves error', e); }

    // Close/hide any visible animations or UI so reset visually rewinds everything
    try {
      setFlipModal({ open: false });
      setCoinModal({ open: false, result: undefined });
      setDiceModal({ open: false, result: undefined });
      setBailAnim({ open: false });
      setDrawAnim({ open: false, card: null });
      setDrawAnimActive(false);
      setPickModal({ open: false, which: null });
      setPickActivator(null);
      setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined });
      setCenterAlertModal({ open: false, title: undefined, message: undefined });
      setConfirmModal({ open: false, title: undefined, message: undefined, optionA: undefined, optionB: undefined });
      setHandPickModal({ open: false, count: 0 });
      setDrivePickModal({ open: false, count: 0 });
      setOpponentHandPickModal({ open: false, title: undefined, order: [] });
      setCardRevealModal({ open: false, card: null, title: undefined });
      setChooserModal({ open: false, title: undefined });
      setFdrModal({ open: false, title: undefined });
      setSkaterTargetModal({ open: false, owner: undefined, title: undefined, exclude: [] });
      setObstacleTargetModal({ open: false, owner: undefined, title: undefined });
      setActiveCardModal({ open: false, card: null });
      setLineScoreModal({ open: false, entries: [], multiplier: undefined, totalBefore: undefined, totalAfter: undefined, performer: undefined });
      setViewCardModal({ open: false, card: null });
      setPickActivator(null);
    } catch (e) { console.warn('resetGame close UI error', e); }

    // Reset refs and queues
    try {
      bailQueueRef.current = Promise.resolve();
      instantQueueRef.current = Promise.resolve();
      performingTricksRef.current = null;
      lastInstantRef.current = null;
      interruptRef.current = false;
    } catch (e) {}

    // Stop any bot activity
    try { setBotRunning(false); setBotVsBot(false); botProcessingRef.current = false; } catch (e) {}

    // Bump reset version so any in-flight async AI/ops abort immediately when they detect a mismatch
    try { gameResetVersionRef.current = (gameResetVersionRef.current || 0) + 1; } catch(e) {}

    // ensure any in-progress draw animation is cleared to avoid lingering popups
    try { setDrawAnim({ open: false, card: null }); setDrawAnimActive(false); } catch (e) {}
    // ensure first-draw suppression is enabled so we don't show animated draw on new game start
    try { suppressDrawOnInitRef.current = true; } catch (e) {}

    // Clear any remaining timers/intervals and close external windows
    try {
      if (songSwitchTimerRef.current) { clearInterval(songSwitchTimerRef.current); songSwitchTimerRef.current = null; }
      if (endVideoTimerRef.current) { clearTimeout(endVideoTimerRef.current); endVideoTimerRef.current = null; }
      if (endVideoCloseTimerRef.current) { clearTimeout(endVideoCloseTimerRef.current); endVideoCloseTimerRef.current = null; }
      try { if (endVideoWindowRef.current && !endVideoWindowRef.current.closed) { endVideoWindowRef.current.close(); } endVideoWindowRef.current = null; } catch (e) {}
      if (coinForceCloseTimerRef.current) { clearTimeout(coinForceCloseTimerRef.current); coinForceCloseTimerRef.current = null; }
      if (diceForceCloseTimerRef.current) { clearTimeout(diceForceCloseTimerRef.current); diceForceCloseTimerRef.current = null; }
      if (pickerTimeoutRef.current) { clearTimeout(pickerTimeoutRef.current); pickerTimeoutRef.current = null; }
      if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; }
      if (flipForceCloseTimerRef.current) { clearTimeout(flipForceCloseTimerRef.current); flipForceCloseTimerRef.current = null; }
    } catch (e) { console.warn('resetGame timer clear error', e); }

    // reset UI counters/flags
    try { setTurnNumber(0); } catch (e) {}
    try { setTurnTransition({ open: false }); } catch (e) {}
    try { setTurnToast({ open: false, title: undefined }); } catch (e) {}
    try { setEndOverlay({ type: null, visible: false }); } catch (e) {}

    // Build a fresh game state using the currently selected deck option (preserve selectedDeck)
    setState(buildGameStateForOption(chosenDeck ?? selectedDeck));

    // Reset music speed to default and restore music overlays
    try {
      // Restore any trick-overlay music and then set base speed (normal)
      restoreMusicAfterTricks();
      setMusicSpeed(1.0);
      // ensure music instances are reset and then start music so it auto-plays on new game
      try { stopMusic(); } catch (e) {}
      try { startMusic(); } catch (e) { console.warn('startMusic on reset failed', e); }
    } catch (e) { console.warn('resetGame music reset error', e); }

    // Start new game and report which deck option is active
    const activeDeckForLog = chosenDeck ?? selectedDeck;
    appendLog(`New game started! Using ${activeDeckForLog === 'slot1' ? 'Deck 1' : activeDeckForLog === 'slot2' ? 'Deck 2' : activeDeckForLog === 'slot3' ? 'Deck 3' : activeDeckForLog === 'ai_flat' ? 'AI Deck: Freestyle' : activeDeckForLog === 'ai_street' ? 'AI Deck: Street' : activeDeckForLog === 'ai_park' ? 'AI Deck: Park' : 'AI Deck: Vert'}.`);

    // call startPlayerTurn on next tick so state has settled — but first determine who goes first via a skateboard flip in singleplayer
    setTimeout(async () => {
      try {
        if (!multiplayerActive) {
          // Skateboard flip: Grip up = heads (player), Wheels/Trucks up = tails (opponent)
          try {
            // if initial load requested a large flip, enable the large display while flipping
            if (initialFlipLargeRef.current) {
              try { setCoinModalLarge(true); } catch (e) {}
            }
            const heads = await coinFlip();
            // after flip, reset large flag
            if (initialFlipLargeRef.current) {
              initialFlipLargeRef.current = false;
              try { setCoinModalLarge(false); } catch (e) {}
            }
            appendLog(`Skateboard flip result: ${heads ? 'Grip up (heads)' : 'Wheels/Trucks up (tails)'} — ${heads ? 'Player' : 'Opponent'} goes first`);
            try { await showCenterAlert(heads ? 'Grip Up! You Go First!' : 'Trucks Up! Opponent Goes First', 'Board Flip'); } catch (e) {}
            showTurnTransition(heads ? 'player' : 'opponent');
          } catch (e) {
            console.warn('Skateboard flip failed, defaulting to Player start', e);
            showTurnTransition('player');
          }
        } else {
          try { setTurnNumber(1); } catch(e) {}
          try { startPlayerTurn(); } catch (e) {}
        }
      } catch (e) { console.warn('start player tick error', e); }
    }, 0);
  }

  // Sort player's hand by type then name
  function sortHand() {
    const order: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
    setState((s) => ({ ...s, playerHand: [...(s.playerHand || [])].sort((a, b) => (order[a.type] - order[b.type]) || String(a.name).localeCompare(String(b.name))) } as GameState));
  }

  // Auto-sort player's hand whenever it changes (adds/removes). Avoids unnecessary setState if already sorted.
  useEffect(() => {
    try {
      const order: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
      const current = state.playerHand || [];
      const sorted = [...current].slice().sort((a, b) => (order[a.type] - order[b.type]) || String(a.name).localeCompare(String(b.name)));
      const currIds = current.map((c) => c.uniqueId).join(',');
      const sortedIds = sorted.map((c) => c.uniqueId).join(',');
      if (currIds !== sortedIds) {
        setState((s) => ({ ...s, playerHand: sorted } as GameState));
      }
    } catch (e) { console.warn('auto-sort hand error', e); }
  }, [state.playerHand.length]);

  // Shuffle player's hand (Fisher-Yates)
  function shuffleHand() {
    setState((s) => {
      const arr = [...(s.playerHand || [])];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return { ...s, playerHand: arr } as GameState;
    });
  }

  useEffect(() => {

    // listen for live deck changes from DeckBuilder so 'Your Deck' modal reflects current deck
    const handler = (e: any) => {
      try {
        const ids: number[] = e?.detail ?? [];
        if (!Array.isArray(ids) || ids.length === 0) return;
        const cards = ids.map((id) => ALL_CARDS.find((c) => c.id === id)).filter(Boolean) as AnyCard[];
        if (!cards.length) return;
        const runtime = cards.map(createCard);
        setState((s) => ({ ...s, playerDeck: shuffle(runtime) } as GameState));
      } catch (err) {
        console.error('skate_deck_changed handler error', err);
      }
    };
    window.addEventListener('skate_deck_changed', handler as EventListener);

    return () => { window.removeEventListener('skate_deck_changed', handler as EventListener); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- helpers for deck/discard/search ---------- */
  function getCardName(c?: RuntimeCard | null) {
    try { return c && c.name ? String(c.name) : 'a card'; } catch (e) { return 'a card'; }
  }

  // Enrich a runtime card from ALL_CARDS template when possible. Preserves uniqueId and runtime flags.
  function enrichRuntimeCard(c?: RuntimeCard | null): RuntimeCard | null {
    try {
      if (!c) return null;
      // If card already appears complete, return as-is
      if (c.name && !String(c.name).toUpperCase().startsWith('UNKNOWN') && String(c.name).toUpperCase() !== 'USED CARD') return c;
      // Try match by id first
      const byId = ALL_CARDS.find((a) => a.id === (c as any).id);
      if (byId) {
        try {
          const newCard = createCard(byId as any);
          // preserve uniqueId and any runtime-only properties
          try { (newCard as any).uniqueId = (c as any).uniqueId ?? (newCard as any).uniqueId; } catch (e) {}
          return newCard as RuntimeCard;
        } catch (e) {
          // fallback to merging fields
          return { ...(c as any), name: byId.name ?? (c as any).name, type: byId.type ?? (c as any).type } as RuntimeCard;
        }
      }
      // Try match by name (case-insensitive)
      if (c.name) {
        const byName = ALL_CARDS.find((a) => String(a.name).toUpperCase() === String(c.name).toUpperCase());
        if (byName) {
          try {
            const newCard = createCard(byName as any);
            try { (newCard as any).uniqueId = (c as any).uniqueId ?? (newCard as any).uniqueId; } catch (e) {}
            return newCard as RuntimeCard;
          } catch (e) {
            return { ...(c as any), name: byName.name ?? (c as any).name, type: byName.type ?? (c as any).type } as RuntimeCard;
          }
        }
      }
      return c;
    } catch (e) { return c ?? null; }
  }
  function drawCard() {
    let drawnCard: RuntimeCard | null = null;
    setState((s) => {
      if (!s.playerDeck.length) return s;
      const next = { ...s, playerDeck: [...s.playerDeck], playerHand: [...s.playerHand] } as GameState;
      const c = next.playerDeck.pop()!;
      next.playerHand.push(c);
      drawnCard = c;
      // Always sort player's hand immediately after drawing according to current sort rules
      const order: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
      next.playerHand = next.playerHand.sort((a, b) => (order[a.type] - order[b.type]) || String(a.name).localeCompare(String(b.name)));
      return next;
    });
    try { if (drawnCard) appendLog(`Drew: ${getCardName(drawnCard)}`); } catch (e) {}
    try {
      // Start turn timer when player draws their first card of the turn
      if (state.currentPlayer === 'player' && !turnTimerRunning) startTurnTimer();
    } catch (e) {}
    return drawnCard;
  }

  function drawCardAnimated(duration: number = 3500) {
    if (!state.playerDeck.length) return;
    // preview top card
    const c = state.playerDeck[state.playerDeck.length - 1];
    setDrawAnim({ open: true, card: c });
    // trigger motion on next tick
    setTimeout(() => setDrawAnimActive(true), 30);
    // after animation, move card from deck to hand
    setTimeout(() => {
      let drawnLocal: RuntimeCard | null = null;
      setState((s) => {
        if (!s.playerDeck.length) return s;
        const next = { ...s, playerDeck: [...s.playerDeck], playerHand: [...s.playerHand] } as GameState;
        const card = next.playerDeck.pop()!;
        next.playerHand.push(card);
        drawnLocal = card;
        return next;
      });
      setDrawAnimActive(false);
      setDrawAnim({ open: false, card: null });
      try { if (drawnLocal) appendLog(`Drew: ${getCardName(drawnLocal)}`); else appendLog('Drew a card'); } catch (e) { appendLog('Drew a card'); }
      try { if (state.currentPlayer === 'player' && !turnTimerRunning) startTurnTimer(); } catch (e) {}
    }, duration);
  }

  function opponentDraw() {
    let drawn: RuntimeCard | null = null;
    setState((s) => {
      if (!s.opponentDeck.length) return s;
      const next = { ...s, opponentDeck: [...s.opponentDeck], opponentHand: [...s.opponentHand] } as GameState;
      let c = next.opponentDeck.pop()!;
      // enrich drawn card from templates when possible to ensure name/effect present
      const enriched = enrichRuntimeCard(c) || c;
      // preserve any runtime properties of original c (uniqueId may be present)
      try { (enriched as any).uniqueId = (c as any).uniqueId ?? (enriched as any).uniqueId; } catch (e) {}
      c = enriched;
      next.opponentHand.push(c);
      drawn = c;
      return next;
    });
    try { if (drawn) appendLog(`Opponent drew: ${getCardName(drawn)}`); } catch (e) {}
  }

  function moveToPlayerDiscard(cards: RuntimeCard[]) {
    let loggedNames: string[] = [];
    setState((s) => {
      if (!cards || !cards.length) return s;
      // Normalize inputs to runtime cards: prefer matching uniqueId across all player zones; fall back to matching by id; otherwise create a runtime copy
      const normalized: RuntimeCard[] = [];
      for (const c of cards) {
        let found = s.playerHand.find(x => x.uniqueId === c.uniqueId)
          || s.playerDeck.find(x => x.uniqueId === c.uniqueId)
          || s.playerDiscard.find(x => x.uniqueId === c.uniqueId)
          || s.playerSkaters.find(x => x.uniqueId === c.uniqueId)
          || s.playerObstacles.find(x => x.uniqueId === c.uniqueId)
          || s.playerProSkaters.find(x => x.uniqueId === c.uniqueId)
          || (s.trickLine || []).find(x => x.uniqueId === c.uniqueId)
          || null;
        if (!found) {
          // try match by base id if uniqueId missing or different
          found = s.playerHand.find(x => x.id === c.id)
            || s.playerDeck.find(x => x.id === c.id)
            || s.playerDiscard.find(x => x.id === c.id)
            || s.playerSkaters.find(x => x.id === c.id)
            || s.playerObstacles.find(x => x.id === c.id)
            || s.playerProSkaters.find(x => x.id === c.id)
            || (s.trickLine || []).find(x => x.id === c.id)
            || null;
        }
        if (!found) {
          // Prefer building runtime from known card templates (by id) so name/effect are present; otherwise fall back to createCard on provided object
          try {
            const template = ALL_CARDS.find((a) => a.id === (c && (c as any).id));
            if (template) found = createCard(template as any);
            else found = createCard(c as any);
          } catch (e) {
            try { found = (c as any); } catch (e2) { found = { id: (c as any)?.id ?? 0, name: (c as any)?.name ?? `Unknown (${(c as any)?.uniqueId ?? '??'})`, type: (c as any)?.type ?? 'trick', uniqueId: (c as any)?.uniqueId ?? String(Math.random()) } as any; }
          }
        }
        normalized.push(found as RuntimeCard);
      }

      const ids = new Set(normalized.map((c) => c.uniqueId));
      // remove from hand and deck/field to avoid duplicates
      const playerHand = s.playerHand.filter((c) => !ids.has(c.uniqueId));
      const playerDeck = s.playerDeck.filter((c) => !ids.has(c.uniqueId));
      const playerSkaters = s.playerSkaters.filter((c) => !ids.has(c.uniqueId));
      const playerObstacles = s.playerObstacles.filter((c) => !ids.has(c.uniqueId));
      const playerProSkaters = s.playerProSkaters.filter((c) => !ids.has(c.uniqueId));
      // append to discard only if not already present (by uniqueId or base id)
      const existingUniqueIds = new Set(s.playerDiscard.map((c) => c.uniqueId));
      const existingBaseIds = new Set(s.playerDiscard.map((c) => c.id));
      // Merge normalized cards into player discard: replace placeholders if uniqueId exists, else append
      let newDiscard = [...s.playerDiscard];
      const addedNames: string[] = [];
      for (const card of normalized) {
        try {
          const enriched = enrichRuntimeCard(card) || card;
          try { (enriched as any).uniqueId = (card as any).uniqueId ?? (enriched as any).uniqueId; } catch (e) {}
          const idx = newDiscard.findIndex((d) => d.uniqueId === enriched.uniqueId);
          if (idx !== -1) {
            newDiscard[idx] = { ...newDiscard[idx], ...enriched } as RuntimeCard;
            addedNames.push(newDiscard[idx].name || String(newDiscard[idx].uniqueId || newDiscard[idx].id));
          } else {
            const existsById = newDiscard.some((d) => d.id === enriched.id);
            if (!existsById) {
              newDiscard.push(enriched as RuntimeCard);
              addedNames.push((enriched as any).name || String((enriched as any).uniqueId || (enriched as any).id));
            }
          }
        } catch (e) {
          try { newDiscard.push(card); addedNames.push(card.name || String(card.uniqueId || card.id)); } catch (err) {}
        }
      }
      // Special case: BAM MARGERA (id 24) — "IF DISCARDED, ADD BAM BACK TO THE HAND"
      try {
        for (const card of normalized) {
          try {
            if (String(card.name || '').toUpperCase().includes('BAM MARGERA')) {
              // Remove from discard if present and ensure it's back in hand
              const existsInDiscardIdx = newDiscard.findIndex(d => d.uniqueId === card.uniqueId || d.id === card.id);
              if (existsInDiscardIdx !== -1) newDiscard.splice(existsInDiscardIdx, 1);
              // add back to hand if not present
              if (!playerHand.find(h => h.uniqueId === card.uniqueId)) {
                playerHand.push(card);
                addedNames.push(`${card.name} (returned to hand)`);
              }
            }
          } catch (e) {}
        }
      } catch (e) {}
      const playerDiscard = newDiscard;
      loggedNames = addedNames;
      return { ...s, playerHand, playerDeck, playerDiscard, playerSkaters, playerObstacles, playerProSkaters } as GameState;
    });
    try {
      if (loggedNames && loggedNames.length) {
        const visible = loggedNames.filter(n => !/^Unknown/i.test(String(n)) && !/^Opponent Card/i.test(String(n)));
        if (visible.length) appendLog(`Moved to your discard: ${visible.join(', ')}`);
      }
    } catch (e) {}
  }
  function moveToOpponentDiscard(cards: RuntimeCard[]) {
    let loggedNames: string[] = [];
    setState((s) => {
      if (!cards || !cards.length) return s;
      const normalized: RuntimeCard[] = [];
      for (const c of cards) {
        let found = s.opponentHand.find(x => x.uniqueId === c.uniqueId)
          || s.opponentDeck.find(x => x.uniqueId === c.uniqueId)
          || s.opponentDiscard.find(x => x.uniqueId === c.uniqueId)
          || s.opponentSkaters.find(x => x.uniqueId === c.uniqueId)
          || s.opponentObstacles.find(x => x.uniqueId === c.uniqueId)
          || s.opponentProSkaters.find(x => x.uniqueId === c.uniqueId)
          || (s.trickLine || []).find(x => x.uniqueId === c.uniqueId)
          || null;
        if (!found) {
          found = s.opponentHand.find(x => x.id === c.id)
            || s.opponentDeck.find(x => x.id === c.id)
            || s.opponentDiscard.find(x => x.id === c.id)
            || s.opponentSkaters.find(x => x.id === c.id)
            || s.opponentObstacles.find(x => x.id === c.id)
            || s.opponentProSkaters.find(x => x.id === c.id)
            || (s.trickLine || []).find(x => x.id === c.id)
            || null;
        }
        if (!found) {
          // Prefer building runtime from known card templates (by id) so name/effect are present; otherwise fall back to createCard on provided object
          try {
            const template = ALL_CARDS.find((a) => a.id === (c && (c as any).id));
            if (template) found = createCard(template as any);
            else found = createCard(c as any);
          } catch (e) {
            try { found = (c as any); } catch (e2) { found = { id: (c as any)?.id ?? 0, name: (c as any)?.name ?? `Unknown (${(c as any)?.uniqueId ?? '??'})`, type: (c as any)?.type ?? 'trick', uniqueId: (c as any)?.uniqueId ?? String(Math.random()) } as any; }
          }
        }
        normalized.push(found as RuntimeCard);
      }
      const ids = new Set(normalized.map((c) => c.uniqueId));
      const opponentHand = s.opponentHand.filter((c) => !ids.has(c.uniqueId));
      const opponentDeck = s.opponentDeck.filter((c) => !ids.has(c.uniqueId));
      const opponentSkaters = s.opponentSkaters.filter((c) => !ids.has(c.uniqueId));
      const opponentObstacles = s.opponentObstacles.filter((c) => !ids.has(c.uniqueId));
      const opponentProSkaters = s.opponentProSkaters.filter((c) => !ids.has(c.uniqueId));
      const existingUniqueIds = new Set(s.opponentDiscard.map((c) => c.uniqueId));
      const existingBaseIds = new Set(s.opponentDiscard.map((c) => c.id));
      // We'll merge normalized cards into discard: replace placeholders if uniqueId exists, else append if new
      let newDiscard = [...s.opponentDiscard];
      const addedNames: string[] = [];
      for (const card of normalized) {
        try {
          // try to enrich incoming card
          const enriched = enrichRuntimeCard(card) || card;
          try { (enriched as any).uniqueId = (card as any).uniqueId ?? (enriched as any).uniqueId; } catch (e) {}
          const idx = newDiscard.findIndex((d) => d.uniqueId === enriched.uniqueId);
          if (idx !== -1) {
            // merge to replace placeholder with enriched card data
            newDiscard[idx] = { ...newDiscard[idx], ...enriched } as RuntimeCard;
            addedNames.push(newDiscard[idx].name || String(newDiscard[idx].uniqueId || newDiscard[idx].id));
          } else {
            // ensure not duplicating by base id
            const existsById = newDiscard.some((d) => d.id === enriched.id);
            if (!existsById) {
              newDiscard.push(enriched as RuntimeCard);
              addedNames.push((enriched as any).name || String((enriched as any).uniqueId || (enriched as any).id));
            }
          }
        } catch (e) {
          try {
            newDiscard.push(card);
            addedNames.push(card.name || String(card.uniqueId || card.id));
          } catch (err) {}
        }
      }
      // Special case: BAM MARGERA (id 24) — "IF DISCARDED, ADD BAM BACK TO THE HAND" for opponent
      try {
        for (const card of normalized) {
          try {
            if (String(card.name || '').toUpperCase().includes('BAM MARGERA')) {
              const existsInDiscardIdx = newDiscard.findIndex(d => d.uniqueId === card.uniqueId || d.id === card.id);
              if (existsInDiscardIdx !== -1) newDiscard.splice(existsInDiscardIdx, 1);
              if (!opponentHand.find(h => h.uniqueId === card.uniqueId)) {
                opponentHand.push(card);
                addedNames.push(`${card.name} (returned to opponent hand)`);
              }
            }
          } catch (e) {}
        }
      } catch (e) {}
      const opponentDiscard = newDiscard;
      loggedNames = addedNames;
      return { ...s, opponentHand, opponentDeck, opponentDiscard, opponentSkaters, opponentObstacles, opponentProSkaters } as GameState;
    });
    try {
      if (loggedNames && loggedNames.length) {
        const visible = loggedNames.filter(n => !/^Unknown/i.test(String(n)) && !/^Opponent Card/i.test(String(n)));
        if (visible.length) appendLog(`Moved to opponent discard: ${visible.join(', ')}`);
      }
    } catch (e) {}
  }

  function searchPlayerDeckByType(type: string, allowUnsearchable: boolean = false): RuntimeCard | null {
    let found: RuntimeCard | null = null;
    setState((s) => {
      // try deck first
      const deck = [...s.playerDeck];
      const idx = deck.findIndex((c) => c.type === type && (allowUnsearchable || !(c.effect ?? '').includes('UNSEARCHABLE')));
      if (idx !== -1) {
        found = deck.splice(idx, 1)[0];
        return { ...s, playerDeck: deck };
      }
      // then try discard
      const discard = [...s.playerDiscard];
      const dIdx = discard.findIndex((c) => c.type === type && (allowUnsearchable || !(c.effect ?? '').includes('UNSEARCHABLE')));
      if (dIdx !== -1) {
        found = discard.splice(dIdx, 1)[0];
        return { ...s, playerDiscard: discard };
      }
      return s;
    });
    return found;
  }

  function searchPlayerDeckByFilter(fn: (c: RuntimeCard) => boolean): RuntimeCard | null {
    let found: RuntimeCard | null = null;
    setState((s) => {
      // search deck first
      const deck = [...s.playerDeck];
      const idx = deck.findIndex(fn);
      if (idx !== -1) {
        found = deck.splice(idx, 1)[0];
        return { ...s, playerDeck: deck };
      }
      // then search discard
      const discard = [...s.playerDiscard];
      const dIdx = discard.findIndex(fn);
      if (dIdx !== -1) {
        found = discard.splice(dIdx, 1)[0];
        return { ...s, playerDiscard: discard };
      }
      return s;
    });
    return found;
  }

  // helper: find matching player cards in deck+discard without mutating state
  function findPlayerCardsByNameIncludes(substr: string): RuntimeCard[] {
    const upper = substr.toUpperCase();
    const deck = state.playerDeck ?? [];
    const discard = state.playerDiscard ?? [];
    return [...deck, ...discard].filter((c) => String(c.name).toUpperCase().includes(upper));
  }

  // helper: remove a specific runtime card by uniqueId from player's deck/discard
  function removePlayerCardByUniqueId(uniqueId: string) {
    setState((s) => {
      const deck = [...s.playerDeck];
      const dIdx = deck.findIndex((c) => c.uniqueId === uniqueId);
      if (dIdx !== -1) {
        deck.splice(dIdx, 1);
        return { ...s, playerDeck: deck };
      }
      const discard = [...s.playerDiscard];
      const discIdx = discard.findIndex((c) => c.uniqueId === uniqueId);
      if (discIdx !== -1) {
        const [removed] = discard.splice(discIdx, 1);
        return { ...s, playerDiscard: discard } as GameState;
      }
      return s;
    });
  }

  /* ---------- status & modifiers ---------- */
  function getFlipModifier(owner: 'player' | 'opponent' = 'player'): number {
    // Reserve for effects that modify flips (currently implemented via flags like FDR Park)
    return 0;
  }

  // helper to present deck organized by type and subtype for pickers (does not mutate actual deck)
  function organizeDeck(cards: RuntimeCard[]) {
    const typeOrder: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
    const styleOrder: Record<string, number> = { F: 0, S: 1, P: 2, V: 3 };
    const copy = [...cards];
    copy.sort((a, b) => {
      if (a.type !== b.type) return (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99);
      // same type: try style ordering for skaters/obstacles
      if ((a.type === 'skater' || a.type === 'obstacle') && (b.type === 'skater' || b.type === 'obstacle')) {
        const aStyles = String(a.style ?? '').split('/');
        const bStyles = String(b.style ?? '').split('/');
        const aIdx = Math.min(...aStyles.map((s) => styleOrder[s] ?? 99));
        const bIdx = Math.min(...bStyles.map((s) => styleOrder[s] ?? 99));
        if (aIdx !== bIdx) return aIdx - bIdx;
      }
      // fallback to name
      return String(a.name).localeCompare(String(b.name));
    });
    return copy;
  }

  /* ---------- bail application (handles immunity & triggers) ---------- */
  async function applyBailToSkater(owner: "player" | "opponent", index: number, amount: number) {
    // capture target info from current state snapshot to use in popups
    const targetName = owner === 'player' ? (state.playerSkaters[index]?.name ?? '') : (state.opponentSkaters[index]?.name ?? '');
    const targetUniqueId = owner === 'player' ? (state.playerSkaters[index]?.uniqueId ?? '') : (state.opponentSkaters[index]?.uniqueId ?? '');
    // record bail context so interrupt instants can be played against this incoming bail
    try {
      // attempt to capture the card name/source causing this bail for better UI
      let sourceName: string | null = null;
      try {
        if (lastInstantRef.current && lastInstantRef.current.owner !== owner) sourceName = lastInstantRef.current.card.name;
        else if (activeCardModal.card) sourceName = activeCardModal.card.name;
        else if (flipModal.trick) sourceName = flipModal.trick.name;
        else if (pickActivatorRef.current) sourceName = pickActivatorRef.current.name;
        else if (performingTricksRef.current && performingTricksRef.current.length) {
          const cur = performingTricksRef.current[0] as any;
          if (cur && cur.name) sourceName = cur.name;
        }
      } catch (e) {}
      bailContextRef.current = { owner, index, amount, targetName, uniqueId: targetUniqueId, cardName: sourceName };
      // mark bail-interrupt window active so interrupts like Quick Bandage are only allowed during this precise window
      try { bailInterruptActiveRef.current = true; } catch(e) {}
    } catch(e) {}

    // summary actions to include in bailSummary modal
    const origAmount = amount;
    const summaryActions: string[] = [];
    // flag to indicate bail was prevented by a global effect (Board! or similar)
    let prevented = false;
    // use a ref to communicate prevention to the post-setState logic safely across async boundaries
    const bailPreventedFlagRef = { current: false } as any;

    // Offer Reinforced Helmet interrupt when opponent is inflicting bail to your skater
    try {
      if (owner === 'player' && amount > 0) {
        const helmetCard = state.playerHand.find((c) => String(c.name).toUpperCase() === 'REINFORCED HELMET');
        if (helmetCard) {
          const useHelmet = await openConfirm(`Opponent is about to inflict ${amount} bail to ${targetName}. Use Reinforced Helmet to reduce it by up to 3?`, 'Reinforced Helmet', 'Use', 'No');
          if (useHelmet) {
            // move helmet to discard and remove from hand
            setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== helmetCard.uniqueId), playerDiscard: [...s.playerDiscard, helmetCard] } as GameState));
            const reduce = Math.min(3, amount);
            amount = Math.max(0, amount - reduce);
            appendLog(`Reinforced Helmet used: Reduced incoming bail by ${reduce}`);
            try { summaryActions.push(`Reinforced Helmet used: Reduced incoming bail by ${reduce}`); } catch(e){}
            await delay(60);
          } else {
            // offer discard 1 to reduce by 5
            const discardFor5 = await openConfirm(`Discard 1 card to reduce incoming bail to ${targetName} by 5?`, 'Discard for Reinforced Helmet', 'Discard 1', 'No');
            if (discardFor5) {
              // ensure there's at least one other card to discard
              const otherCards = state.playerHand.filter((c) => c.uniqueId !== helmetCard.uniqueId);
              if (otherCards.length <= 0) {
                await showCenterAlert('No other cards to discard', 'Cannot discard');
              } else {
                const picked = await openHandDiscardPicker(1, 'Discard 1 card to reduce incoming bail by 5');
                if (picked && picked.length === 1) {
                  moveToPlayerDiscard(picked);
                  const reduce = 5;
                  amount = Math.max(0, amount - reduce);
                  appendLog(`Discarded ${picked[0].name} to reduce incoming bail by ${reduce}`);
                  try { summaryActions.push(`Discarded ${picked[0].name} to reduce incoming bail by ${reduce}`); } catch(e){}
                  await delay(60);
                } else {
                  appendLog('Reinforced Helmet discard cancelled');
                }
              }
            }
          }
        }

        // Offer Board! interrupt after Reinforced Helmet path
        const boardCard = state.playerHand.find((c) => String(c.name).toUpperCase() === 'BOARD!');
        if (boardCard && !(state as any).__boardOfferedThisTurn) {
          try {
            // mark offered so it only pops up once per opponent turn
            setState((s) => ({ ...s, __boardOfferedThisTurn: true } as any));
            const choice = await openBoardModal(`Opponent is about to inflict ${amount} bail to ${targetName}. Use Board!?`, 'Board!');
            if (!choice) {
              appendLog('Board!: Offer cancelled');
            } else if (choice === 'protectOne') {
              // choose which of your skaters to protect from this incoming bail
              const target = await openSkaterTarget('player', 'Select your skater to prevent this incoming bail');
              if (!target) {
                appendLog('Board!: Protection cancelled');
              } else {
                // consume Board! and set that skater as temporarily immune
                moveToPlayerDiscard([boardCard]);
                setState((s) => {
                  const ps = s.playerSkaters.map((sk) => sk.uniqueId === target ? ({ ...(sk as any), __bailImmune: true }) : sk);
                  return { ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== boardCard.uniqueId), playerSkaters: ps } as GameState;
                });
                appendLog('Board!: Protected selected skater from incoming bail');
                try { summaryActions.push('Board! played: Protected selected skater from incoming bail'); } catch(e){}
                await delay(60);
              }
            } else if (choice === 'discardAll') {
              // require player to discard 1 card to gain prevent-all for the turn
              // ensure there's at least one other card to discard
              const otherCards = state.playerHand.filter((c) => c.uniqueId !== boardCard.uniqueId);
              if (!otherCards.length) {
                await showCenterAlert('No other cards available to discard for Board!', 'Cannot Activate');
                appendLog('Board!: No card to discard for full protection');
              } else {
                const picked = await openHandDiscardPicker(1, 'Discard 1 card to protect all your skaters from bail this turn');
                if (!picked || picked.length !== 1) {
                  appendLog('Board!: Discard cancelled');
                } else {
                  // move chosen discard and consume Board!
                  moveToPlayerDiscard(picked);
                  moveToPlayerDiscard([boardCard]);
                  setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== boardCard.uniqueId), __preventAllBailPlayer: true } as any));
                  appendLog('Board!: Discarded a card and prevented all bail damage to your skaters this turn');
                  try { summaryActions.push('Board!: Discarded a card and prevented all bail damage to your skaters this turn'); } catch(e){}
                  await delay(60);
                }
              }
            }
          } catch (e) {
            console.warn('Board! flow error', e);
          }
        }
      }
    } catch (e) { console.warn('Board! interrupt error', e); }

    // Allow player or opponent to play other instants in response to incoming bail (e.g., Ankle Roll, Bail Shield, Quick Bandage)
  try {
    if (owner === 'player' && amount > 0) {
      let playedInstant;
      do {
        playedInstant = await openInstantPrompt('opponent', null, `Opponent is about to inflict ${amount} bail to ${targetName}`);
      } while (playedInstant);
    } else if (owner === 'opponent' && amount > 0) {
      // allow opponent (bot) to respond when they are about to take bail from the player
      let playedInstantOpp;
      do {
        playedInstantOpp = await openInstantPrompt('player', null, `Player is about to inflict ${amount} bail to ${targetName}`);
      } while (playedInstantOpp);
    }
  } catch (e) { console.warn('openInstantPrompt during bail error', e); }

    setState((s) => {
      const copy = { ...s } as any;
      // global prevention: if this owner is 'player' and a prevent-all flag for player is set, ignore
      if (owner === 'player' && copy.__preventAllBailPlayer) {
        if (origAmount > 0) appendLog(`Bail prevented by effect; no bail applied to your skaters`);
        try { if (origAmount > 0) summaryActions.push('Bail prevented by effect; no bail applied'); } catch(e){}
        prevented = true;
        bailPreventedFlagRef.current = true;
        // info popup removed; bailAnim provides visual cue
        return s;
      }
      if (owner === 'opponent' && copy.__preventAllBailOpp) {
        if (origAmount > 0) appendLog(`Bail prevented by effect; no bail applied to opponent skaters`);
        try { if (origAmount > 0) summaryActions.push('Bail prevented by effect; no bail applied'); } catch(e){}
        prevented = true;
        bailPreventedFlagRef.current = true;
        // info popup removed; bailAnim provides visual cue
        return s;
      }

      const arr = owner === "player" ? [...copy.playerSkaters] : [...copy.opponentSkaters];
      if (!arr[index]) return s;
      const sk = { ...arr[index] } as any;

      // One-time immunity flag (set by instant protection cards)
      if (sk.__bailImmune) {
        sk.__bailImmune = false;
        if (origAmount > 0) appendLog(`${sk.name} ignored the bail damage (protected)`);
        try { if (origAmount > 0) summaryActions.push(`${sk.name} ignored the bail damage (protected)`); } catch(e){}
        // protection info popup removed; bailAnim provides visual cue
        arr[index] = sk;
        if (owner === "player") copy.playerSkaters = arr; else copy.opponentSkaters = arr;
        return copy;
      }

      // Reduction flag: reduce amount by __reduceNextBail then clear
      if ((sk.__reduceNextBail ?? 0) > 0) {
        const reduce = sk.__reduceNextBail;
        sk.__reduceNextBail = 0;
        const newAmount = Math.max(0, amount - reduce);
        if (origAmount > 0) appendLog(`${sk.name} reduced incoming bail by ${reduce} (from ${amount} to ${newAmount})`);
        try { if (origAmount > 0) summaryActions.push(`${sk.name} reduced incoming bail by ${reduce} (from ${amount} to ${newAmount})`); } catch(e){}
        amount = newAmount;
      }

      // Geoff Rowley: immune to first bail damage
      if (sk.name === "Geoff Rowley" && (sk.__geoffImmune ?? true)) {
        sk.__geoffImmune = false;
        if (origAmount > 0) appendLog(`${sk.name} ignored the first bail damage (Geoff Rowley)`);
        try { if (origAmount > 0) summaryActions.push(`${sk.name} ignored the first bail damage (Geoff Rowley)`); } catch(e){}
      } else {
        sk.currentBail = (sk.currentBail ?? 0) + amount;
        if (amount > 0) {
          appendLog(`${sk.name} Received ${amount} Bail Damage (${sk.currentBail}/15)`);
          try { summaryActions.push(`${sk.name} received ${amount} Bail Damage (${sk.currentBail}/15)`); } catch(e){}
          // info popup removed; bailAnim handles visual feedback
          // Bob Burnquist: draw 1 when damaged (trigger for owner who controls Bob)
          if (sk.name === "Bob Burnquist") {
            if (owner === "player") {
              drawCard();
              appendLog(`${sk.name} effect: Drew 1 card when damaged`);
            } else {
              setTimeout(() => opponentDraw(), 0);
              if (amount > 0) appendLog(`${sk.name} (opponent) effect: Opponent drew 1 when damaged`);
            }
          }
          // Jamie Thomas: X2 multiplier when damaged -> set a flag
          if (sk.name === "Jamie THOMAS" || sk.name === "Jamie Thomas") {
            sk.__jamieDamagedMultiplier = true;
            appendLog(`${sk.name} effect: X2 multiplier active after damage`);
          }
        }
      }

      arr[index] = sk;
      if (owner === "player") copy.playerSkaters = arr; else copy.opponentSkaters = arr;
      return copy;
    });
    // After applying bail, check for KOs
    setTimeout(checkKOs, 0);

    // trigger bail animation overlay on the affected skater
    try {
      const isInstant = !!(lastInstantRef.current && lastInstantRef.current.owner !== owner);
      // Only show bail animation/summary when there's actual damage (>0)
      const shouldShowBail = !!(amount && amount > 0);
      if (shouldShowBail) {
        setBailAnim({ open: true, owner, uniqueId: targetUniqueId, instant: isInstant });
        setTimeout(() => setBailAnim({ open: false }), owner === 'opponent' ? OPPONENT_ANIM_MS : ACTIVE_CARD_LINGER_MS);
      }
      // show bail summary modal only when there's 1+ bail damage (do not show amount 0)
      if (shouldShowBail && !bailPreventedFlagRef.current) {
        try {
          let cardName: string | null = null;
          try {
            if (bailContextRef.current && bailContextRef.current.cardName) {
              cardName = bailContextRef.current.cardName;
            } else if (lastInstantRef.current && lastInstantRef.current.owner !== owner) cardName = lastInstantRef.current.card.name;
            else if (activeCardModal.card) cardName = activeCardModal.card.name;
            else if (flipModal.trick) cardName = flipModal.trick.name;
            else if (pickActivatorRef.current) cardName = pickActivatorRef.current.name;
            else if (performingTricksRef.current && performingTricksRef.current.length) {
              const cur = performingTricksRef.current[0] as any;
              if (cur && cur.name) cardName = cur.name;
            }
          } catch (e) { console.warn('bail card name detection error', e); }
          // If we're currently resolving a trick sequence, aggregate these bail actions into the line summary instead
          if (performingTricksRef.current && performingTricksRef.current.length) {
            try {
              pendingLineBailActionsRef.current.push({ owner, actions: summaryActions || [], amount, cardName: cardName ?? null, target: targetName, instant: isInstant });
            } catch (e) { console.warn('queue pending line bail actions error', e); }
          } else {
            // Only open the bail summary for positive bail amounts
            if (amount && amount > 0) {
              setBailSummary({ open: true, cardName: cardName ?? null, owner, target: targetName, amount, instant: isInstant, actions: summaryActions });
            }
          }
        } catch(e) { console.warn('setBailSummary failed', e); }
      }
    } catch (e) {}

    // If the last instant exists and it was played by the opponent against your skater, show a mid-screen summary
    try {
      const inst = lastInstantRef.current;
      if (inst && inst.owner === 'opponent' && owner === 'player') {
        if (amount > 0) appendLog(`${inst.card.name} inflicted ${amount} bail to ${targetName}`);
      }
    } catch (e) {}

    // clear bail context after resolution to avoid lingering interrupts during unrelated windows
    try { bailContextRef.current = null; } catch (e) {}
    try { bailInterruptActiveRef.current = false; } catch(e) {}

    // If bail was prevented earlier by a paid cost (Board! or similar), avoid opening any blocking UI
    if (bailPreventedFlagRef.current) {
      // small delay to allow any modals to close and ensure game loop continues
      await delay(20);
      return;
    }

  }

  /* ---------- skater, instant, obstacle effects ---------- */
  async function executeSkaterEffect(skater: RuntimeCard, owner: 'player' | 'opponent' = 'player') {
    // perform "when played" specials and any passive flag setup
    const name = skater.name;
    const uname = String(name).toUpperCase();
    const isOpponent = owner === 'opponent';
    try { appendLog(`${name} effect: executing for ${owner}`); } catch (e) {}

    // helper to pick a card from deck/discard for player or opponent (auto for opponent)
    const pickForPlayer = async (which: 'deck' | 'discard' | 'both', filter: 'trick' | 'bail' | 'search' | 'obstacle' | 'skater' | 'any' = 'any', title?: string, allowUnsearchable: boolean = false, requireSelection: boolean = false) => {
      if (isOpponent) {
        // Use opponent picker (non-interactive)
        const found = pickForOpponent(filter as string);
        if (found) {
          await delay(120);
          return found;
        }
        await delay(80);
        return null;
      }

      // indicate this skater triggered the picker
      pickActivatorRef.current = skater;
      setPickActivator(skater);
      // Preserve previous UI filter state so we can restore after the pick completes
      const prevSelectedTypes = pickSelectedTypes.slice();
      const prevShowUnsearchable = pickShowUnsearchable;
      const prevShowGrindOnly = pickShowGrindOnly;
      const prevPickSearchText = pickSearchText;
      // Determine whether the pick is REQUIRE unsearchable (title explicitly requests UNSEARCHABLE)
      const requireUnsearchable = !!(allowUnsearchable && String(title || '').toUpperCase().includes('UNSEARCHABLE'));
      try {
        // show only unsearchable cards in the picker UI only when requireUnsearchable is true; otherwise ensure unsearchable toggle is off
        try { setPickShowUnsearchable(requireUnsearchable); } catch (e) {}
        // lock the type filter in the UI when a specific filter is requested (not 'any')
        try { if (filter && filter !== 'any') setPickSelectedTypes([filter]); else try { setPickSelectedTypes([]); } catch(e){} } catch (e) {}
        // always clear grind-only if caller didn't request it
        try { setPickShowGrindOnly(false); } catch (e) {}
        // clear any existing free-text search when opening programmatic pick so results start unfiltered
        try { setPickSearchText(''); } catch (e) {}
      } catch (e) {}
      let picked: RuntimeCard | null = null;
      try {
        picked = await openPicker(which, filter as any, title, allowUnsearchable, requireUnsearchable, false, false, requireSelection);
      } finally {
        // clear activator when finished
        pickActivatorRef.current = null;
        setPickActivator(null);
        // restore previous UI filter state
        try { setPickSelectedTypes(prevSelectedTypes); } catch (e) {}
        try { setPickShowUnsearchable(prevShowUnsearchable); } catch (e) {}
        try { setPickShowGrindOnly(prevShowGrindOnly); } catch (e) {}
        // restore previous search text so user's input isn't lost
        try { setPickSearchText(prevPickSearchText); } catch (e) {}
      }
      if (picked) {
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] }));
        appendLog(`${name} effect: Fetched ${picked.name} to hand`);
        await delay(120);
        return picked;
      }
      appendLog(`${name} effect: No ${filter} selected`);
      await delay(80);
      return null;
    };

    // helper to programmatically pick for opponent from their deck/discard
    const pickForOpponent = (type: string) => {
      let found: RuntimeCard | null = null;
      setState((s) => {
        const deck = [...s.opponentDeck];
        const idx = deck.findIndex((c) => type === 'any' || c.type === type);
        if (idx !== -1) {
          found = deck.splice(idx, 1)[0];
          return { ...s, opponentDeck: deck, opponentHand: [...s.opponentHand, found] } as GameState;
        }
        const discard = [...s.opponentDiscard];
        const dIdx = discard.findIndex((c) => type === 'any' || c.type === type);
        if (dIdx !== -1) {
          found = discard.splice(dIdx, 1)[0];
          return { ...s, opponentDiscard: discard, opponentHand: [...s.opponentHand, found] } as GameState;
        }
        return s;
      });
      if (found) appendLog(`${name} (opponent) effect: Fetched ${found.name}`);
      return found;
    };

    // implement specific skater when-played effects
  if (["ERIC KOSTON"].includes(uname)) {
      const d1 = drawCard();
      const d2 = drawCard();
      appendLog(`${name} effect: Drew 2 cards: ${getCardName(d1)}, ${getCardName(d2)}`);
      // Then add 1 obstacle and 1 trick from deck or discard to hand
      try {
        await pickForPlayer('both', 'obstacle', 'Eric Koston - Select an obstacle to add');
        await pickForPlayer('both', 'trick', 'Eric Koston - Select a trick to add');
      } catch (e) { console.warn('Eric Koston effect error', e); }
      return;
    }


    if (uname === "CHRIS JOSLIN") {
      appendLog(`${name} effect active: +1 per landed trick`);
      // also provide immediate add: ADD 1 OBSTACLE AND 1 UNSEARCHABLE CARD TO HAND (per card definition)
      await pickForPlayer('both', 'obstacle', `Select an obstacle to add`);

      // Require the second pick to be an UNSEARCHABLE card only
      while (true) {
        pickActivatorRef.current = skater;
        setPickActivator(skater);
        const picked = await pickForPlayer('both', 'any', 'Select an UNSEARCHABLE card to add', true, true);
        pickActivatorRef.current = null;
        setPickActivator(null);
        if (!picked) { appendLog(`${name}: No selection made for UNSEARCHABLE card`); break; }
        if (!((picked.effect ?? '').toUpperCase().includes('UNSEARCHABLE'))) {
          await showCenterAlert('That card is not UNSEARCHABLE and cannot be chosen. Please pick an UNSEARCHABLE card.', 'Cannot pick this card');
          continue;
        }
        // add chosen card to hand and remove from deck/discard
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) }));
        appendLog(`${name} effect applied: added ${picked.name} to hand`);
        break;
      }
      return;
    }

    if (uname === "TONY HAWK") {
      await pickForPlayer('both', 'skater', 'Select a skater to add');
      // Let player choose a specific UNSEARCHABLE card from deck or discard
      while (true) {
        pickActivatorRef.current = skater;
        setPickActivator(skater);
        const picked = await pickForPlayer('both', 'any', 'Select an UNSEARCHABLE card to add', true, true);
        pickActivatorRef.current = null;
        setPickActivator(null);
        if (!picked) { appendLog('Tony Hawk: No selection made for UNSEARCHABLE card'); break; }
        if (!((picked.effect ?? '').toUpperCase().includes('UNSEARCHABLE'))) {
          await showCenterAlert('That card is not UNSEARCHABLE and cannot be chosen. Please pick an UNSEARCHABLE card.', 'Cannot pick this card');
          continue;
        }
        // add chosen card to hand
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) }));
        appendLog(`${name} effect applied: added ${picked.name} to hand`);
        break;
      }
      return;
    }

    if (uname === "NYJAH HOUSTON") {
      await pickForPlayer('both', 'trick', 'Select a trick to add');
      // Require the second pick to be an UNSEARCHABLE card only
      while (true) {
        pickActivatorRef.current = skater;
        setPickActivator(skater);
        const picked = await pickForPlayer('both', 'any', 'Select an UNSEARCHABLE card to add', true, true);
        pickActivatorRef.current = null;
        setPickActivator(null);
        if (!picked) { appendLog(`${name}: No selection made for UNSEARCHABLE card`); break; }
        if (!((picked.effect ?? '').toUpperCase().includes('UNSEARCHABLE'))) {
          await showCenterAlert('That card is not UNSEARCHABLE and cannot be chosen. Please pick an UNSEARCHABLE card.', 'Cannot pick this card');
          continue;
        }
        // add chosen card to hand and remove from deck/discard
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
        appendLog(`${name} effect applied: added ${picked.name} to hand`);
        break;
      }
      return;
    }

    if (name === "YUTO HORIGOME" || name === "Yuto Horigome") {
      // WHEN PLAYED: ADD 1 OBSTACLE, ADD 1 SKATER, ADD 1 CARD (any, not UNSEARCHABLE)
      try {
        pickActivatorRef.current = skater; setPickActivator(skater);
        const ob = await pickForPlayer('both', 'obstacle', 'Yuto - Select an obstacle to add', false);
        if (ob) setState((s) => ({ ...s, playerHand: [...s.playerHand, ob], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== ob.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== ob.uniqueId) } as GameState));
        const sk = await pickForPlayer('both', 'skater', 'Yuto - Select a skater to add', false);
        if (sk && sk.type === 'skater') setState((s) => ({ ...s, playerHand: [...s.playerHand, sk], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== sk.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== sk.uniqueId) } as GameState));
        // pick any non-unsearchable card
        while (true) {
          const anyc = await pickForPlayer('both', 'any', 'Yuto - Select a card to add (not UNSEARCHABLE)', false);
          if (!anyc) break;
          if ((anyc.effect ?? '').toUpperCase().includes('UNSEARCHABLE')) {
            await showCenterAlert('That card is UNSEARCHABLE and cannot be chosen. Please pick a non-UNSEARCHABLE card.', 'Cannot pick this card');
            continue;
          }
          setState((s) => ({ ...s, playerHand: [...s.playerHand, anyc], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== anyc.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== anyc.uniqueId) } as GameState));
          break;
        }
      } catch (e) { console.warn('Yuto effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "RILEY HAWK" || name === "Riley Hawk") {
      // Riley Hawk: add 1 trick then return 1 skater from discard to field with preset points/bail
      try {
        await pickForPlayer('both', 'trick', 'Select a trick to add');
        pickActivatorRef.current = skater; setPickActivator(skater);
        const sk = await pickForPlayer('discard', 'skater', 'Riley - Select a skater from your DISCARD to return to the field', false);
        pickActivatorRef.current = null; setPickActivator(null);
        if (sk && sk.type === 'skater') {
          setState((s) => {
            const newDisc = s.playerDiscard.filter((c) => c.uniqueId !== sk.uniqueId);
            const runtime = { ...(sk as any), currentPoints: 10, currentBail: 5 } as any;
            return { ...s, playerDiscard: newDisc, playerSkaters: [runtime, ...(s.playerSkaters || [])] } as GameState;
          });
          appendLog(`${name} effect applied: Returned ${sk.name} to the field with 10 trick points and 5 bail`);
        }
      } catch (e) { console.warn('Riley effect error', e); }
      return;
    }

    if (name === "RODNEY MULLEN" || name === "Rodney Mullen") {
      // Rodney Mullen: add 1 UNSEARCHABLE, 1 SEARCH, 1 SKATER from deck or discard
      try {
        pickActivatorRef.current = skater; setPickActivator(skater);
        // UNSEARCHABLE pick
        while (true) {
          const u = await pickForPlayer('both', 'any', 'Rodney - Select an UNSEARCHABLE card to add', true, true);
          if (!u) break;
          if (!((u.effect ?? '').toUpperCase().includes('UNSEARCHABLE'))) {
            await showCenterAlert('That card is not UNSEARCHABLE and cannot be chosen. Please pick an UNSEARCHABLE card.', 'Cannot pick this card');
            continue;
          }
          setState((s) => ({ ...s, playerHand: [...s.playerHand, u], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== u.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== u.uniqueId) } as GameState));
          appendLog(`${name} effect: Added ${u.name}`);
          break;
        }
        // search card
        await pickForPlayer('both', 'search', 'Rodney - Select a SEARCH card to add');
        // skater
        await pickForPlayer('both', 'skater', 'Rodney - Select a SKATER to add');
      } catch (e) { console.warn('Rodney effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "ISAMU YAMAMOTO") {
      // First add 1 obstacle, then add 2 tricks from deck or discard
      await pickForPlayer('both', 'obstacle', 'Select an obstacle to add');
      await pickForPlayer('both', 'trick', 'Select trick 1 to add');
      await pickForPlayer('both', 'trick', 'Select trick 2 to add');
      appendLog(`${name} effect applied`);
      return;
    }

    if (name === "MARK GONZALES") {
      // When played: add 1 Bail (instant or standard) and 1 Obstacle from deck or discard to hand,
      // and also add 1 Trick from the discard pile.
      try {
        pickActivatorRef.current = skater; setPickActivator(skater);
        // Bail (allow choosing from deck or discard, prefer instants shown by filter in picker UI)
        const bailPick = await pickForPlayer('both', 'bail', 'Mark Gonzales - Select a bail card to add (instants allowed)');
        if (bailPick) setState((s) => ({ ...s, playerHand: [...s.playerHand, bailPick], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== bailPick.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== bailPick.uniqueId) } as GameState));
        // Obstacle
        const obPick = await pickForPlayer('both', 'obstacle', 'Mark Gonzales - Select an obstacle to add');
        if (obPick) setState((s) => ({ ...s, playerHand: [...s.playerHand, obPick], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== obPick.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== obPick.uniqueId) } as GameState));
        // Trick from deck or discard
        const trickPick = await pickForPlayer('both', 'trick', 'Mark Gonzales - Select a trick to add');
        if (trickPick) setState((s) => ({ ...s, playerHand: [...s.playerHand, trickPick], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== trickPick.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== trickPick.uniqueId) } as GameState));
        appendLog(`${name} effect applied`);
      } catch (e) { console.warn('Mark Gonzales effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "DANNY WAY" || name === "Danny Way") {
      appendLog(`${name} effect active: X2 multiplier on vert`);
      return;
    }

    if (name === "BOB BURNQUIST") {
      // Search DECK or DISCARD for up to 2 cards (prevent UNSEARCHABLE)
      const added: string[] = [];
      for (let i = 0; i < 2; i++) {
        while (true) {
          const picked = await pickForPlayer('both', 'any', `Search your deck or discard for card ${i+1}`, false);
          if (!picked) break;
          if ((picked.effect ?? '').toUpperCase().includes('UNSEARCHABLE')) {
            await showCenterAlert('That card is unsearchable and cannot be searched for.', 'Cannot pick this card');
            continue;
          }
          setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
          added.push(picked.name);
          break;
        }
        if (added.length < i+1) break;
      }
      if (added.length) appendLog(`${name} effect applied: added ${added.join(', ')} to hand`);
      return;
    }

    if (name === "GUI KHURY") {
      // New: Add 2 tricks, draw 1, opponent discards 1
      try {
        const t1 = await pickForPlayer('both', 'trick', 'Gui Khury - Select trick 1 to add', false);
        if (t1) setState((s) => ({ ...s, playerHand: [...s.playerHand, t1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t1.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t1.uniqueId) } as GameState));
        const t2 = await pickForPlayer('both', 'trick', 'Gui Khury - Select trick 2 to add', false);
        if (t2) setState((s) => ({ ...s, playerHand: [...s.playerHand, t2], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t2.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t2.uniqueId) } as GameState));

        // Draw respecting owner
        if (isOpponent) {
          setTimeout(() => opponentDraw(), 0);
          appendLog(`${name} effect applied: added ${t1 ? t1.name : 'none'}${t2 ? ', ' + t2.name : ''} and opponent drew a card`);
        } else {
          const d = drawCard();
          appendLog(`${name} effect applied: added ${t1 ? t1.name : 'none'}${t2 ? ', ' + t2.name : ''} and drew ${getCardName(d)}`);
        }

        // force the other side to discard 1
        if (isOpponent) {
          // Opponent played: player discards random
          if ((state.playerHand || []).length > 0) {
            setTimeout(() => {
              setState((s) => {
                const hand = [...s.playerHand];
                if (!hand.length) return s;
                const idx = Math.floor(Math.random() * hand.length);
                const [picked] = hand.splice(idx, 1);
                appendLog(`${name} effect: Player discarded ${picked.name}`);
                return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, picked] } as GameState;
              });
            }, 120);
          }
        } else {
          // Player played: opponent discards chosen or random
          if ((state.opponentHand || []).length > 0) {
            const pickedId = await openOpponentFaceDownPicker('Select an opponent card to discard');
            if (pickedId) {
              setState((s) => {
                const hand = s.opponentHand.filter((c) => c.uniqueId !== pickedId);
                const discarded = s.opponentHand.find((c) => c.uniqueId === pickedId) ?? null;
                const newDisc = discarded ? [...s.opponentDiscard, discarded] : [...s.opponentDiscard];
                if (discarded) appendLog(`${name} effect: Opponent discarded ${discarded.name}`);
                return { ...s, opponentHand: hand, opponentDiscard: newDisc } as GameState;
              });
            } else {
              setState((s) => {
                const hand = [...s.opponentHand];
                if (!hand.length) return s;
                const idx = Math.floor(Math.random() * hand.length);
                const [card] = hand.splice(idx, 1);
                appendLog(`${name} effect: No selection made, opponent discarded ${card.name}`);
                return { ...s, opponentHand: hand, opponentDiscard: [...s.opponentDiscard, card] } as GameState;
              });
            }
          }
        }
      } catch (e) { console.warn('Gui Khury effect error', e); }
      return;
    }

    if (name === "BUCKY LASEK") {
      // New: Add 2 bail cards from deck/discard to hand, then inflict 4 bail to each opposing skater
      try {
        const b1 = await pickForPlayer('both', 'bail', 'Bucky Lasek - Select bail 1 to add', false);
        if (b1) setState((s) => ({ ...s, playerHand: [...s.playerHand, b1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== b1.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== b1.uniqueId) } as GameState));
        const b2 = await pickForPlayer('both', 'bail', 'Bucky Lasek - Select bail 2 to add', false);
        if (b2) setState((s) => ({ ...s, playerHand: [...s.playerHand, b2], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== b2.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== b2.uniqueId) } as GameState));
        if (state.opponentSkaters.length) {
          state.opponentSkaters.forEach((_, idx) => applyBailToSkater('opponent', idx, 4));
          appendLog(`${name} effect applied: Inflicted 4 bail to each opponent skater`);
        } else appendLog(`${name} effect: No opponent skaters to inflict bail`);
      } catch (e) { console.warn('Bucky Lasek effect error', e); }
      return;
    }

    if (name === "GUENTER MOKULYS") {
      try {
        const picked = await pickForPlayer('both', 'any', 'Guenter Mokulys - Select 1 card to add', false, true);
        // pickForPlayer already adds the picked card to hand when returned
        const d1 = drawCard();
        const d2 = drawCard();
        appendLog(`${name} effect: Drew 2 cards: ${getCardName(d1)}, ${getCardName(d2)}`);
      } catch (e) { console.warn('Guenter Mokulys effect error', e); }
      return;
    }

    // KAREEM CAMPBELL: you may add 1 skater and 1 trick to hand
  if (uname === 'KAREEM CAMPBELL') {
    // Add 1 skater and 1 trick, then return up to 5 cards from your discard to your deck (player chooses)
    await pickForPlayer('both', 'skater', 'Select a skater to add');
    await pickForPlayer('both', 'trick', 'Select a trick to add');

    try {
      for (let i = 0; i < 5; i++) {
        const pick = await openPicker('discard', 'any', `Kareem - Select a card from your DISCARD to RETURN to your DECK (Cancel to stop)`, false);
        if (!pick) break;
        setState((s) => {
          const newDisc = s.playerDiscard.filter((c) => c.uniqueId !== pick.uniqueId);
          const already = s.playerDeck.some((c) => c.uniqueId === pick.uniqueId);
          const newDeck = already ? s.playerDeck : shuffle([...(s.playerDeck || []), pick]);
          return { ...s, playerDiscard: newDisc, playerDeck: newDeck } as GameState;
        });
        appendLog(`Kareem: Returned ${pick.name} from discard and shuffled into deck`);
      }
    } catch (e) { console.warn('Kareem return-to-deck error', e); }

    appendLog(`${name} effect applied`);
    return;
  }

    // SHANE O'NEILL: Add 1 Bail and 1 Search to hand, then remove 3 bail from each skater on your roster
    if (uname === 'SHANE O\'NEILL' || uname === 'SHANE O\'NEILL') {
      pickActivatorRef.current = skater; setPickActivator(skater);
      try {
        // allow player to pick bail and search (AI will auto-pick)
        await pickForPlayer('both', 'bail', "Shane O'Neill - Select a BAIL to add", false);
        await pickForPlayer('both', 'search', "Shane O'Neill - Select a SEARCH to add", false);
      } catch (e) { console.warn('Shane pick error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      // Then remove 3 bail from each of your skaters
      setState((s) => {
        const ps = s.playerSkaters.map((sk) => ({ ...(sk as any), currentBail: Math.max(0, (sk.currentBail ?? 0) - 3) }));
        appendLog(`${name} effect applied: Added Bail/Search (if chosen) and removed 3 bail from your skaters`);
        return { ...s, playerSkaters: ps } as GameState;
      });
      return;
    }

    // STEVE CABALLERO: add 1 trick, 1 obstacle, and 1 search card to hand
    if (uname === 'STEVE CABALLERO') {
      pickActivatorRef.current = skater; setPickActivator(skater);
      try {
        const t = await pickForPlayer('both', 'trick', 'Steve Caballero - Select a TRICK to add', false);
        if (t) setState((s) => ({ ...s, playerHand: [...s.playerHand, t], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t.uniqueId) } as GameState));
        const ob = await pickForPlayer('both', 'obstacle', 'Steve Caballero - Select an OBSTACLE to add', false);
        if (ob) setState((s) => ({ ...s, playerHand: [...s.playerHand, ob], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== ob.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== ob.uniqueId) } as GameState));
        const s1 = await pickForPlayer('both', 'search', 'Steve Caballero - Select a SEARCH card to add', false);
        if (s1) setState((s) => ({ ...s, playerHand: [...s.playerHand, s1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== s1.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== s1.uniqueId) } as GameState));
      } catch (e) { console.warn('Steve Caballero effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      appendLog(`${name} effect applied`);
      return;
    }

    // BAM MARGERA: add 1 bail and 1 skater to hand
    if (uname === 'BAM MARGERA') {
      await pickForPlayer('both', 'bail', 'Select a bail to add');
      await pickForPlayer('both', 'skater', 'Select a skater to add');
      appendLog(`${name} effect applied`);
      return;
    }

    if (name === "JAMIE THOMAS") {
      // remove all bail from 1 skater then add 1 skater to hand
      if (state.playerSkaters.length) {
        const target = await openSkaterTarget('player', 'Select a skater to remove all bail from');
        if (target) {
          setState((s) => {
            const ps = [...s.playerSkaters];
            const idx = ps.findIndex((p) => p.uniqueId === target);
            if (idx !== -1) {
              const copy = { ...(ps[idx] as any) };
              copy.currentBail = 0;
              ps[idx] = copy;
              appendLog(`${name} effect: Removed all bail from ${copy.name}`);
            }
            return { ...s, playerSkaters: ps };
          });
        }
      }
      await pickForPlayer('both', 'skater', 'Select a skater to add to hand');
      return;
    }

    if (name === "JAMIE FOY") {
      // Jamie Foy: add 1 obstacle, then add 2 cards (any, not UNSEARCHABLE)
      pickActivatorRef.current = skater;
      setPickActivator(skater);
      try {
        const ob = await pickForPlayer('both', 'obstacle', 'Jamie Foy - Select an obstacle to add', false);
        if (ob) setState((s) => ({ ...s, playerHand: [...s.playerHand, ob], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== ob.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== ob.uniqueId) } as GameState));
        for (let i = 0; i < 2; i++) {
          while (true) {
            const anyc = await pickForPlayer('both', 'any', `Jamie Foy - Select card ${i+1} to add (not UNSEARCHABLE)`, false);
            if (!anyc) break;
            if ((anyc.effect ?? '').toUpperCase().includes('UNSEARCHABLE')) {
              await showCenterAlert('That card is UNSEARCHABLE and cannot be chosen. Please pick a non-UNSEARCHABLE card.', 'Cannot pick this card');
              continue;
            }
            setState((s) => ({ ...s, playerHand: [...s.playerHand, anyc], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== anyc.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== anyc.uniqueId) } as GameState));
            break;
          }
        }
      } catch (e) { console.warn('Jamie Foy error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "RAYESSA LEAL") {
      // Draw 2, then return up to 3 cards from your discard to your deck (you choose)
      const rd1 = drawCard(); const rd2 = drawCard();
      appendLog(`${name} effect: Drew 2 cards: ${getCardName(rd1)}, ${getCardName(rd2)}`);
      try {
        for (let i = 0; i < 3; i++) {
          const pick = await openPicker('discard', 'any', `Rayessa - Select a card from your DISCARD to RETURN to your DECK (Cancel to stop)`, false);
          if (!pick) break;
          setState((s) => {
          const newDisc = s.playerDiscard.filter((c) => c.uniqueId !== pick.uniqueId);
          const already = s.playerDeck.some((c) => c.uniqueId === pick.uniqueId);
          const newDeck = already ? s.playerDeck : shuffle([...(s.playerDeck || []), pick]);
          return { ...s, playerDiscard: newDisc, playerDeck: newDeck } as GameState;
        });
          appendLog(`Rayessa: Returned ${pick.name} from discard and shuffled into deck`);
        }
      } catch (e) { console.warn('Rayessa return-to-deck error', e); }
      return;
    }

    if (name === "CHLOE COVELL") {
      // Add 2 tricks and 1 search
      try {
        pickActivatorRef.current = skater; setPickActivator(skater);
        const t1 = await pickForPlayer('both', 'trick', 'Chloe Covell - Select trick 1', false);
        if (t1) setState((s) => ({ ...s, playerHand: [...s.playerHand, t1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t1.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t1.uniqueId) } as GameState));
        const t2 = await pickForPlayer('both', 'trick', 'Chloe Covell - Select trick 2', false);
        if (t2) setState((s) => ({ ...s, playerHand: [...s.playerHand, t2], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t2.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t2.uniqueId) } as GameState));
        await pickForPlayer('both', 'search', 'Chloe Covell - Select a search card to add');
      } catch (e) { console.warn('Chloe Covell effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "PAUL RODRIGUEZ" || name === "Paul Rodriguez") {
      // When played, add 2 tricks and 1 obstacle from deck or discard to hand
      pickActivatorRef.current = skater; setPickActivator(skater);
      try {
        // allow cancelable picks (match other skaters) — AI will auto-pick when appropriate
        const t1 = await pickForPlayer('both', 'trick', 'Paul Rodriguez - Select trick 1', false, true);
        const t2 = await pickForPlayer('both', 'trick', 'Paul Rodriguez - Select trick 2', false, true);
        const ob = await pickForPlayer('both', 'obstacle', 'Paul Rodriguez - Select an obstacle', false, true);
        appendLog(`${name} effect applied`);
      } catch (e) { console.warn('Paul Rodriguez effect error', e); }
      pickActivatorRef.current = null; setPickActivator(null);
      return;
    }

    if (name === "ANDY ANDERSON") {
      // New: Add 1 UNSEARCHABLE card, then opponent discards 1 card
      try {
        while (true) {
          if (isOpponent) {
            // Opponent: auto-pick from their deck/discard
            const u = pickForOpponent('any');
            if (!u) break;
            appendLog(`${name} effect applied: Opponent fetched ${u.name}`);
            break;
          }
          const u = await openPicker('both', 'any', 'Andy Anderson - Select an UNSEARCHABLE card to add', true, true);
          if (!u) break;
          if (!((u.effect ?? '').toUpperCase().includes('UNSEARCHABLE'))) {
            await showCenterAlert('That card is not UNSEARCHABLE and cannot be chosen. Please pick an UNSEARCHABLE card.', 'Cannot pick this card');
            continue;
          }
          setState((s) => ({ ...s, playerHand: [...s.playerHand, u], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== u.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== u.uniqueId) } as GameState));
          appendLog(`${name} effect applied: added ${u.name}`);
          break;
        }
        // Now handle discard depending on owner
        if (isOpponent) {
          // Opponent played: make player discard random
          if ((state.playerHand || []).length > 0) {
            setTimeout(() => {
              setState((s) => {
                const hand = [...s.playerHand];
                if (!hand.length) return s;
                const idx = Math.floor(Math.random() * hand.length);
                const [card] = hand.splice(idx, 1);
                appendLog(`${name} effect: Player discarded ${card.name}`);
                return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, card] } as GameState;
              });
            }, 80);
          }
        } else {
          // Player played: choose opponent card to discard
          if ((state.opponentHand || []).length > 0) {
            const pickedId = await openOpponentFaceDownPicker('Select an opponent card to discard');
            if (pickedId) {
              setState((s) => {
                const hand = s.opponentHand.filter((c) => c.uniqueId !== pickedId);
                const discarded = s.opponentHand.find((c) => c.uniqueId === pickedId) ?? null;
                const newDisc = discarded ? [...s.opponentDiscard, discarded] : [...s.opponentDiscard];
                if (discarded) appendLog(`${name} effect: Opponent discarded ${discarded.name}`);
                return { ...s, opponentHand: hand, opponentDiscard: newDisc } as GameState;
              });
            }
          }
        }
      } catch (e) { console.warn('Andy Anderson effect error', e); }
      return;
    }

    if (name === "KEVIN HARRIS") {
      // Add 2 tricks and 1 bail
      await pickForPlayer('both', 'trick', 'Select trick 1 to add', false, true);
      await pickForPlayer('both', 'trick', 'Select trick 2 to add', false, true);
      await pickForPlayer('both', 'bail', 'Select a bail to add');
      return;
    }

    if (name === "PER WELINDER" || name === "Per Welinder") {
      await pickForPlayer('both', 'trick', 'Select a trick to add');
      await pickForPlayer('both', 'obstacle', 'Select an obstacle to add');
      return;
    }

    // Jake Brown: add 1 bail, 1 trick and 1 obstacle to hand when played
    if (name === "JAKE BROWN" || name === "Jake Brown") {
      await pickForPlayer('both', 'bail', 'Select a bail card to add');
      await pickForPlayer('both', 'trick', 'Select a trick card to add');
      await pickForPlayer('both', 'obstacle', 'Select an obstacle to add');
      appendLog(`${name} effect applied`);
      return;
    }

    // Jonny Geiger: add 1 skater, draw 1, and make opponent discard 1 card
  if (name === "JONNY GEIGER" || name === "Jonny Geiger") {
    try {
      // Fetch a skater for the owner (pickForPlayer handles opponent auto-pick)
      await pickForPlayer('both', 'skater', 'Select a skater to add');

      // Draw: respect owner
      if (isOpponent) {
        // opponent draws
        setTimeout(() => opponentDraw(), 0);
        appendLog(`${name} effect: Opponent drew 1 card`);
      } else {
        drawCard();
        appendLog(`${name} effect: Drew 1 card`);
      }

      // Discard step: if owner played the skater, the opponent must discard; if opponent played it, the player must discard
      if (isOpponent) {
        // Opponent played Jonny: make the player discard a random card from their hand
        if ((state.playerHand ?? []).length === 0) {
          appendLog(`${name} effect: Player has no cards to discard`);
          return;
        }
        // small delay to allow draw animation/state to settle
        setTimeout(() => {
          setState((s) => {
            const hand = [...s.playerHand];
            if (!hand.length) return s;
            const idx = Math.floor(Math.random() * hand.length);
            const [card] = hand.splice(idx, 1);
            appendLog(`${name} effect: Player discarded ${card.name}`);
            return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, card] } as GameState;
          });
        }, 120);
      } else {
        // Player played Jonny: let them choose an opponent card face-down to discard
        if ((state.opponentHand ?? []).length === 0) {
          appendLog(`${name} effect: Opponent has no cards to discard`);
          return;
        }
        const pickedId = await openOpponentFaceDownPicker('Select an opponent card to discard');
        if (pickedId) {
          setState((s) => {
            const hand = s.opponentHand.filter((c) => c.uniqueId !== pickedId);
            const discarded = s.opponentHand.find((c) => c.uniqueId === pickedId) ?? null;
            const newDiscard = discarded ? [...s.opponentDiscard, discarded] : [...s.opponentDiscard];
            if (discarded) appendLog(`${name} effect: Opponent discarded ${discarded.name}`);
            return { ...s, opponentHand: hand, opponentDiscard: newDiscard } as GameState;
          });
        } else {
          // fallback: random opponent discard
          setState((s) => {
            const hand = [...s.opponentHand];
            if (!hand.length) return s;
            const idx = Math.floor(Math.random() * hand.length);
            const [card] = hand.splice(idx, 1);
            appendLog(`${name} effect: No selection made, opponent discarded ${card.name}`);
            return { ...s, opponentHand: hand, opponentDiscard: [...s.opponentDiscard, card] } as GameState;
          });
        }
      }
    } catch (e) { console.warn('Jonny Geiger effect error', e); }

    return;
  }

    // fallback: log passive effects if any
    appendLog(`${name} has no defined immediate effect`);
  }

  // Helper for AI to programmatically pick a card from opponent deck or discard (non-interactive)
function pickCardFromOpponentDeckOrDiscard(type: string, allowUnsearchable: boolean = false): RuntimeCard | null {
  let found: RuntimeCard | null = null;
  setState((s) => {
    const deck = [...s.opponentDeck];
    const idx = deck.findIndex((c) => (type === 'any' || c.type === type) && (allowUnsearchable || !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE')));
    if (idx !== -1) {
      found = deck.splice(idx, 1)[0];
      return { ...s, opponentDeck: deck, opponentHand: [...s.opponentHand, found] } as GameState;
    }
    const discard = [...s.opponentDiscard];
    const dIdx = discard.findIndex((c) => (type === 'any' || c.type === type) && (allowUnsearchable || !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE')));
    if (dIdx !== -1) {
      found = discard.splice(dIdx, 1)[0];
      return { ...s, opponentDiscard: discard, opponentHand: [...s.opponentHand, found] } as GameState;
    }
    return s;
  });
  if (found) appendLog(`Opponent effect: fetched ${getCardName(found)}`);
  return found;
}

// Execute skater effects for opponent programmatically (no UI prompts)
function opponentExecuteSkaterEffect(skater: RuntimeCard) {
  try {
    // Delegate to shared executor using non-interactive opponent mode
    setTimeout(() => {
      try {
        // executeSkaterEffect will respect owner parameter and use non-interactive picks for opponent
        executeSkaterEffect(skater, 'opponent');
      } catch (e) { console.warn('opponentExecuteSkaterEffect delegation error', e); }
    }, 50);
  } catch (err) { console.warn('opponentExecuteSkaterEffect error', err); }
}

async function executeInstant(card: RuntimeCard, owner: 'player' | 'opponent' = 'player') {
    // remember the instant for a short time so bail application can reference it
    try { lastInstantRef.current = { card, owner }; } catch (e) {}
    // clear after a short window
    setTimeout(() => { try { lastInstantRef.current = null; } catch (e) {} }, 2000);
    // helper to restore a card from discard back to owner's hand (used when play was invalid)
    const restoreToHand = (owner: 'player' | 'opponent', c: RuntimeCard) => {
      if (owner === 'player') {
        setState((s) => {
          // remove from discard if present; also remove any discard entry that matches the base id as a fallback in case normalization created a different runtime instance
          const discarded = s.playerDiscard.filter((d) => d.uniqueId !== c.uniqueId && d.id !== c.id);
          // ensure it's in hand (avoid adding duplicate with same uniqueId)
          const inHand = s.playerHand.find((h) => h.uniqueId === c.uniqueId || h.id === c.id);
          const hand = inHand ? s.playerHand : [...s.playerHand, c];
          return { ...s, playerDiscard: discarded, playerHand: hand } as GameState;
        });
      } else {
        setState((s) => {
          const discarded = s.opponentDiscard.filter((d) => d.uniqueId !== c.uniqueId && d.id !== c.id);
          const inHand = s.opponentHand.find((h) => h.uniqueId === c.uniqueId || h.id === c.id);
          const hand = inHand ? s.opponentHand : [...s.opponentHand, c];
          return { ...s, opponentDiscard: discarded, opponentHand: hand } as GameState;
        });
      }
    };

    // If player attempted to play a BAIL-type instant that targets skaters/opponent but no valid targets exist, block play and return card to hand with message
    if (owner === 'player' && card.type === 'bail') {
      const eff = String(card.effect || '').toLowerCase();
      if ((eff.includes('opponent') || eff.includes('opposing') || eff.includes('opponent skater')) && state.opponentSkaters.length === 0) {
        appendLog(`Cannot play ${card.name}: no Opponent Skaters to Target`);
        await showCenterAlert('No Opponent Skaters to Target for This Bail', 'No target');
        restoreToHand('player', card);
        return;
      }
      if ((eff.includes('your skater') || eff.includes('your skaters') || eff.includes('your ') || eff.includes('your')) && state.playerSkaters.length === 0 && !eff.includes('opponent')) {
        appendLog(`Cannot play ${card.name}: no Your Skaters to Target`);
        await showCenterAlert('No Your Skaters to Target for This Bail', 'No target');
        restoreToHand('player', card);
        return;
      }
    }

    // Symmetric checks for opponent playing instants: ensure they have valid targets as player would
    if (owner === 'opponent' && card.type === 'bail') {
      const eff = String(card.effect || '').toLowerCase();
      // if opponent's instant expects 'opponent' targets (meaning player's skaters), ensure player has skaters
      if ((eff.includes('opponent') || eff.includes('opposing') || eff.includes('opponent skater')) && state.playerSkaters.length === 0) {
        appendLog(`Opponent could not play ${card.name}: no Your Skaters to Target`);
        // restore to opponent hand (it was not moved yet)
        try { await showCenterAlert('Opponent tried to play a card with no valid targets ��� play cancelled', 'No target'); } catch (e) {}
        restoreToHand('opponent', card);
        return;
      }
      if ((eff.includes('your skater') || eff.includes('your skaters') || eff.includes('your ') || eff.includes('your')) && state.opponentSkaters.length === 0 && !eff.includes('opponent')) {
        appendLog(`Opponent could not play ${card.name}: no their skaters to target`);
        try { await showCenterAlert('Opponent tried to play a card with no valid targets — play cancelled', 'No target'); } catch (e) {}
        restoreToHand('opponent', card);
        return;
      }
    }

    // move instant to owner's discard (we'll restore it back to hand if play is invalid later)
    if (owner === 'player') moveToPlayerDiscard([card]); else moveToOpponentDiscard([card]);
    // mark this card name as used this turn so it cannot be played/fetched again (prevents looping)
    try {
      const nameKey = String(card.name || '').toUpperCase();
      if (card.type === 'bail' || card.type === 'search' || nameKey === 'SLEDGE HAMMER' || nameKey === 'PEBBLE') {
        setState((s) => ({ ...s, usedCardNamesThisTurn: Array.from(new Set([...(s.usedCardNamesThisTurn || []).map(n => String(n).toUpperCase()), nameKey])) } as GameState));
      }
    } catch (e) {}

    // Custom Search card: Second Wind — return up to 5 cards from discard to deck (shuffle)
    if (String(card.name).toUpperCase() === 'SECOND WIND') {
      if (owner === 'player') {
        // Ensure there are cards in discard
        if (!state.playerDiscard || state.playerDiscard.length === 0) {
          appendLog('Second Wind: No cards in your discard to return');
          return;
        }
        const picked: RuntimeCard[] = [];
        // allow up to 5 selections using openPicker; user can cancel early
        for (let i = 0; i < 5; i++) {
          const choice = await openPicker('discard', 'any', `Second Wind — Select card ${i+1} (Cancel to finish)`);
          if (!choice) break;
          // avoid duplicates
          if (picked.find((p) => p.uniqueId === choice.uniqueId)) break;
          picked.push(choice);
        }
        if (!picked.length) {
          appendLog('Second Wind: No cards selected');
          return;
        }
        // remove picked from discard and add to deck, then shuffle deck
        setState((s) => {
          const newDiscard = s.playerDiscard.filter((d) => !picked.find((p) => p.uniqueId === d.uniqueId));
          const existing = new Set(s.playerDeck.map((c) => c.uniqueId));
          const toAdd = picked.filter((p) => !existing.has(p.uniqueId));
          const newDeck = toAdd.length ? shuffle([...s.playerDeck, ...toAdd]) : s.playerDeck;
          return { ...s, playerDiscard: newDiscard, playerDeck: newDeck } as GameState;
        });
        appendLog(`Second Wind: Returned ${picked.map(p => p.name).join(', ')} to your deck and shuffled`);
      } else {
        // opponent: pick up to 5 random from opponent discard
        if (!state.opponentDiscard || state.opponentDiscard.length === 0) {
          appendLog('Second Wind (opponent): No cards in opponent discard');
          return;
        }
        const num = Math.min(5, state.opponentDiscard.length);
        const picks: RuntimeCard[] = [];
        const copy = [...state.opponentDiscard];
        for (let i = 0; i < num; i++) {
          const idx = Math.floor(Math.random() * copy.length);
          picks.push(copy.splice(idx, 1)[0]);
        }
        setState((s) => {
          const existing = new Set(s.opponentDeck.map((c) => c.uniqueId));
          const toAdd = picks.filter((p) => !existing.has(p.uniqueId));
          const newDeck = toAdd.length ? shuffle([...s.opponentDeck, ...toAdd]) : s.opponentDeck;
          return { ...s, opponentDiscard: s.opponentDiscard.filter((d) => !picks.find((p) => p.uniqueId === d.uniqueId)), opponentDeck: newDeck } as GameState;
        });
        appendLog(`Second Wind (opponent): Returned ${picks.map(p => p.name).join(', ')} to opponent deck and shuffled`);
      }
      return;
    }

    // Custom instant: Knee Capped - discard 4 cards to strip an opponent's PRO and return them to field with half points/bail; return their turned-pro obstacle to discard
  if (card.name === "Knee Capped") {
    // Determine owner's hand and discard helpers
    if (owner === 'player') {
      // require 4 OTHER cards in hand to discard (cannot count the Knee Capped card itself)
      const availableDiscardables = (state.playerHand || []).filter((c) => c.uniqueId !== card.uniqueId).length;
      if (availableDiscardables < 4) {
        appendLog('Knee Capped: Not enough other cards in hand to discard');
        try { await showCenterAlert('Knee Capped requires discarding 4 OTHER cards from your hand to activate. You do not have enough cards.', 'Cannot Play'); } catch (e) {}
        restoreToHand('player', card);
        return;
      }
      const picked = await openHandDiscardPicker(4, 'Knee Capped: Discard 4 cards to activate');
      if (!picked || picked.length < 4) { appendLog('Knee Capped: Activation cancelled'); restoreToHand('player', card); return; }
      // move chosen to discard
      setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)), playerDiscard: [...s.playerDiscard, ...picked] }));
      appendLog(`Knee Capped: Discarded ${picked.map(p => p.name).join(', ')}`);
    } else {
      // opponent: AI discards up to 4 random cards if available
      let toDiscard = (state.opponentHand || []).filter((c) => c.type !== 'skater').slice(0, Math.min(4, state.opponentHand.length));
      if (toDiscard.length < Math.min(4, state.opponentHand.length)) {
        const needed = Math.min(4, state.opponentHand.length) - toDiscard.length;
        const fallback = (state.opponentHand || []).filter((c) => !toDiscard.includes(c)).slice(0, needed);
        toDiscard = [...toDiscard, ...fallback];
      }
      setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => !toDiscard.find((d) => d.uniqueId === c.uniqueId)), opponentDiscard: [...s.opponentDiscard, ...toDiscard] }));
    }

    // select a target PRO from opponent's PRO list
    const targetOwner: 'player' | 'opponent' = owner === 'player' ? 'opponent' : 'player';
    const proList = targetOwner === 'opponent' ? state.opponentProSkaters : state.playerProSkaters;
    if (!proList || proList.length === 0) {
        appendLog('Knee Capped: No opponent pro to target');
        return;
      }
      const target = await openSkaterTarget(targetOwner, 'Select a PRO to remove', undefined, true);
      if (!target) { appendLog('Knee Capped: No selection made'); return; }

      // perform state update: remove from pro list and add back to regular skaters with half points and half bail
      if (targetOwner === 'opponent') {
        setState((s) => {
          const pro = s.opponentProSkaters.find((p) => p.uniqueId === target);
          if (!pro) return s;
          const newPros = s.opponentProSkaters.filter((p) => p.uniqueId !== target);
          const returned = { ...pro } as any;
          returned.isPro = false;
          returned.currentPoints = Math.floor(((pro.currentPoints ?? 0)) / 2);
          returned.currentBail = Math.floor(((pro.currentBail ?? 0)) / 2);
          const newSkaters = [...s.opponentSkaters, returned];

          // if the pro turned with an obstacle, move that obstacle to opponent discard
          let newOpponentDiscard = [...s.opponentDiscard];
          try {
            if ((pro as any).turnedProWith) {
              const obTemplate = ALL_CARDS.find((c) => c.type === 'obstacle' && c.name === (pro as any).turnedProWith);
              if (obTemplate) {
                const runtimeOb = createCard(obTemplate as any);
                newOpponentDiscard = [...newOpponentDiscard, runtimeOb];
                appendLog(`Knee Capped: Moved ${runtimeOb.name} (turned-pro obstacle) to opponent discard`);
              }
            }
          } catch (e) {}

          appendLog(`Knee Capped: Removed PRO ${pro.name} and returned to opponent field with ${returned.currentPoints} points and ${returned.currentBail} bail`);
          return { ...s, opponentProSkaters: newPros, opponentSkaters: newSkaters, opponentDiscard: newOpponentDiscard } as GameState;
        });
      } else {
        setState((s) => {
          const pro = s.playerProSkaters.find((p) => p.uniqueId === target);
          if (!pro) return s;
          const newPros = s.playerProSkaters.filter((p) => p.uniqueId !== target);
          const returned = { ...pro } as any;
          returned.isPro = false;
          returned.currentPoints = Math.floor(((pro.currentPoints ?? 0)) / 2);
          returned.currentBail = Math.floor(((pro.currentBail ?? 0)) / 2);
          const newSkaters = [...s.playerSkaters, returned];

          // if the pro turned with an obstacle, move that obstacle to player discard
          let newPlayerDiscard = [...s.playerDiscard];
          try {
            if ((pro as any).turnedProWith) {
              const obTemplate = ALL_CARDS.find((c) => c.type === 'obstacle' && c.name === (pro as any).turnedProWith);
              if (obTemplate) {
                const runtimeOb = createCard(obTemplate as any);
                newPlayerDiscard = [...newPlayerDiscard, runtimeOb];
                appendLog(`Knee Capped: Moved ${runtimeOb.name} (turned-pro obstacle) to your discard`);
              }
            }
          } catch (e) {}

          appendLog(`Knee Capped: Removed PRO ${pro.name} and returned to your field with ${returned.currentPoints} points and ${returned.currentBail} bail`);
          return { ...s, playerProSkaters: newPros, playerSkaters: newSkaters, playerDiscard: newPlayerDiscard } as GameState;
        });
      }
      return;
    }

    if (card.type === "bail") {
      // bail sfx will play when the bail animation is shown (bailAnim.open)
      // Ankle Roll: if 3+ bail damage is about to be inflicted to one of your skaters, draw 2 cards
      if (card.name === "Ankle Roll") {
        if (owner === 'player') {
          if (!(bailContextRef.current && bailContextRef.current.owner === 'player' && (bailContextRef.current.amount ?? 0) >= 3)) {
            appendLog('Ankle Roll can only be played in response to 3+ bail damage to one of your skaters');
            await showCenterAlert('Ankle Roll can only be played in response to 3+ bail damage to one of your skaters', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }
          drawCard();
          const a1 = drawCard(); const a2 = drawCard();
          appendLog(`Ankle Roll: Drew 2 cards: ${getCardName(a1)}, ${getCardName(a2)}`);
          return;
        } else {
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'opponent' && (bailContextRef.current.amount ?? 0) >= 3)) { restoreToHand('opponent', card); return; }
          opponentDraw();
          opponentDraw();
          appendLog('Ankle Roll (opponent): Opponent drew 2 cards');
          return;
        }
      }
      // Sledge Hammer: instant obstacle destroyer �� requires discarding 1 card to activate
      if (card.name === "Sledge Hammer") {
      // Prevent duplicate resolution if Sledge Hammer has already been used this turn
      try {
        const nameKey = String(card.name || '').toUpperCase();
        if ((state.usedCardNamesThisTurn || []).map((n) => String(n).toUpperCase()).includes(nameKey)) {
          appendLog('Sledge Hammer: already used this turn — ignoring repeated activation');
          return;
        }
      } catch (e) {}
      if (owner === 'player') {
        if (!state.opponentObstacles.length) {
          appendLog('Sledge Hammer: No opponent obstacles to destroy');
          await showCenterAlert('No opponent obstacles to target', 'No target');
          restoreToHand('player', card);
          return;
        }

        // Require the player to discard 1 card as a cost to play Sledge Hammer
        if (!state.playerHand || state.playerHand.length < 1) {
          appendLog('Sledge Hammer: Not enough cards to discard');
          await showCenterAlert('Cannot play Sledge Hammer: you must discard 1 card to use this card', 'Cannot Play');
          restoreToHand('player', card);
          return;
        }

        const picked = await openHandDiscardPicker(1, 'Sledge Hammer: Discard 1 card to activate');
        if (!picked || picked.length < 1) {
          appendLog('Sledge Hammer: Discard cancelled');
          await showCenterAlert('Sledge Hammer cancelled: you must discard 1 card to use it', 'Cancelled');
          restoreToHand('player', card);
          return;
        }

        // move chosen discard to discard pile AND remove from hand atomically
        setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)), playerDiscard: [...s.playerDiscard, ...picked] } as GameState));
        appendLog(`You discarded ${picked.map(p => p.name).join(', ')}`);

        const target = await openObstacleTarget('opponent', 'Select opponent obstacle to destroy');
        if (!target) { appendLog('Sledge Hammer: No selection made'); restoreToHand('player', card); return; }
        // find destroyed obstacle reference so we can show modal after state update
        const destroyedBefore = state.opponentObstacles.find((o) => o.uniqueId === target);
        // remove obstacle and move to opponent discard
        setState((s) => {
          const obs = s.opponentObstacles.filter((o) => o.uniqueId !== target);
          const destroyed = s.opponentObstacles.find((o) => o.uniqueId === target);
          if (destroyed) moveToOpponentDiscard([destroyed]);
          appendLog(`Sledge Hammer: Destroyed opponent obstacle ${destroyed ? destroyed.name : ''}`);
          return { ...s, opponentObstacles: obs } as GameState;
        });
        // show sledge modal with video (allow user to skip via Close)
        try {
          if (destroyedBefore) {
            // guard against duplicate processing for the same obstacle
            try { if (sledgeDestroyedOnceRef.current.has(destroyedBefore.uniqueId)) { appendLog('Sledge Hammer: target already destroyed earlier — skipping modal'); } else { sledgeDestroyedOnceRef.current.add(destroyedBefore.uniqueId); } } catch(e) {}
            const key = `player-${destroyedBefore.uniqueId}`;
            if (lastSledgeShownForRef.current !== key) {
              lastSledgeShownForRef.current = key;
              setSledgeModal({ open: true, obstacleName: destroyedBefore.name, owner: 'player' });
            }
          }
        } catch (e) {}

        // If this instant was played during the opponent's performing sequence, request a restart of their line
        try {
          if (state.currentPlayer === 'opponent') {
            sessionEnderRestartRef.current.requested = true;
            appendLog('Sledge Hammer resolved during opponent perform: requesting opponent restart their line');
          }
        } catch (e) {}

      } else {
        // opponent plays it: require opponent to discard 1 card as cost if possible
        if (!state.playerObstacles.length) { appendLog('Opponent tried to use Sledge Hammer but no player obstacles'); return; }
        // Opponent pays cost: discard first available card from hand if any
        const oppDiscard = (state.opponentHand || []).find((c) => c.type !== 'skater') ?? (state.opponentHand.length ? state.opponentHand[0] : null);
        if (!oppDiscard) {
          // Cannot pay cost -> cancel play, restore instant to opponent hand
          appendLog('Opponent could not pay Sledge Hammer discard cost; play cancelled');
          setState((s) => ({ ...s, opponentDiscard: s.opponentDiscard.filter((d) => d.uniqueId !== card.uniqueId), opponentHand: [...s.opponentHand, card] } as GameState));
          return;
        }
        setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => c.uniqueId !== oppDiscard.uniqueId), opponentDiscard: [...s.opponentDiscard, oppDiscard] }));
        appendLog(`Opponent discarded ${oppDiscard.name} to activate Sledge Hammer`);
        // capture current first obstacle and ensure it still exists and hasn't already been destroyed by Sledge this turn
        try {
          const destroyed = state.playerObstacles[0];
          if (!destroyed) { appendLog('Opponent played Sledge Hammer but no player obstacles found'); return; }
          if ((sledgeDestroyedOnceRef.current || new Set()).has(destroyed.uniqueId)) { appendLog('Sledge Hammer: target already destroyed earlier — ignoring'); return; }
          // remove obstacle from playerObstacles and move to discard
          setState((s) => ({ ...s, playerObstacles: s.playerObstacles.slice(1) } as GameState));
          try { sledgeDestroyedOnceRef.current.add(destroyed.uniqueId); } catch(e) {}
          moveToPlayerDiscard([destroyed]);
          appendLog(`Opponent played Sledge Hammer and destroyed your ${destroyed.name}`);
          try {
            const key = `opponent-${destroyed.uniqueId}`;
            if (lastSledgeShownForRef.current !== key) {
              lastSledgeShownForRef.current = key;
              setSledgeModal({ open: true, obstacleName: destroyed.name, owner: 'opponent' });
            }
          } catch (e) {}
        } catch (e) { console.warn('Sledge Hammer (opponent) execution error', e); }
      }
      return;
    }

      // handle instant protection bail cards
      if (card.name === "Bail Shield") {
        // New Bail Shield: require discarding 1 card to activate, then prevent incoming bail to one of your skaters
        if (owner === 'player') {
          // Only allow when there is an incoming bail context targeting your skater(s)
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
            appendLog('Bail Shield can only be played in response to incoming bail damage to one of your skaters');
            await showCenterAlert('Bail Shield can only be played when an opponent is about to inflict bail damage to one of your skaters.', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }

          // Require discarding 1 card (excluding Bail Shield itself) to activate
          const discardable = (state.playerHand || []).filter((c) => c.uniqueId !== card.uniqueId);
          if (!discardable.length) {
            appendLog('Bail Shield: No other cards to discard to activate');
            await showCenterAlert('You must discard 1 card to activate Bail Shield, but you have no other cards.', 'Cannot Activate');
            restoreToHand('player', card);
            return;
          }
          const pickedDiscard = await openHandDiscardPicker(1, 'Bail Shield: Discard 1 card to activate');
          if (!pickedDiscard || pickedDiscard.length !== 1) {
            appendLog('Bail Shield: Activation cancelled');
            restoreToHand('player', card);
            try { if (state.currentPlayer === 'opponent') { sessionEnderRestartRef.current.requested = true; appendLog('Bail Shield: activation cancelled — requesting opponent to restart their line'); } } catch (e) {}
            return;
          }
          // move chosen discard to discard pile
          moveToPlayerDiscard(pickedDiscard);
          appendLog(`Bail Shield: Discarded ${pickedDiscard[0].name} to activate`);

          // Now prompt which skater to protect from incoming bail
          const target = await openSkaterTarget('player', 'Select your skater to prevent incoming bail (or Cancel)');
          if (!target) {
            appendLog('Bail Shield: Skater selection cancelled — restoring card to hand');
            // If cancelled, restore the Bail Shield to hand
            restoreToHand('player', card);
            try { if (state.currentPlayer === 'opponent') { sessionEnderRestartRef.current.requested = true; appendLog('Bail Shield: skater selection cancelled �� requesting opponent to restart their line'); } } catch (e) {}
            return;
          }

          // Apply protection to selected skater for this incoming bail
          setState((s) => ({ ...s, playerSkaters: s.playerSkaters.map((sk) => sk.uniqueId === target ? ({ ...(sk as any), __bailImmune: true }) : sk) } as GameState));
          appendLog(`Bail Shield: Protected ${state.playerSkaters.find(sk => sk.uniqueId === target)?.name || 'selected skater'} from incoming bail (discard paid)`);

        } else {
          // Opponent: basic AI behavior — try to fetch a bail and clear bail from one of their skaters
          const inst = state.opponentHand.find((c) => c.type === 'bail');
          if (!inst && state.opponentDeck.length === 0 && state.opponentDiscard.length === 0) { appendLog('Opponent Bail Shield: no bail to fetch'); restoreToHand('opponent', card); return; }
          // opponent picks from deck if available else discard
          let picked: RuntimeCard | null = null;
          if (state.opponentDeck.length) picked = state.opponentDeck[0]; else if (state.opponentDiscard.length) picked = state.opponentDiscard[0];
          if (picked) {
            setState((s) => ({ ...s, opponentHand: [...s.opponentHand, picked], opponentDeck: s.opponentDeck.filter((c) => c.uniqueId !== picked.uniqueId), opponentDiscard: s.opponentDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
            appendLog(`Opponent Bail Shield: fetched ${picked.name} to hand`);
          }
          if (state.opponentSkaters.length) {
            setState((s) => {
              const ps = s.opponentSkaters.map((sk, idx) => idx === 0 ? ({ ...(sk as any), currentBail: 0 }) : sk);
              return { ...s, opponentSkaters: ps } as GameState;
            });
            appendLog('Opponent Bail Shield: cleared bail from one of their skaters');
          }
        }
        return;
      }

      if (card.name === "Board!") {
        if (owner === 'player') {
          // Board! should only be playable as an instant to interrupt the opponent's line, not on your own turn
          if (state.currentPlayer === 'player') {
            appendLog('Board!: Can only be played as an instant during opponent\'s turn');
            await showCenterAlert('Board! can only be played as an instant during your opponent\'s turn', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }
          setState((s) => ({ ...s, __preventAllBailPlayer: true } as any));
          appendLog('Board!: Preventing all bail damage to your skaters this turn');
        } else {
          setState((s) => ({ ...s, __preventAllBailOpp: true } as any));
          appendLog('Board!: Preventing all bail damage to opponent skaters this turn');
        }
        return;
      }

      if (card.name === "Session Ender") {
        // Validate timing: Session Ender is only usable as an instant at the very start of an opponent's trick line.
        const isStartWindow = !!(state as any).__sessionEnderWindow;
        if (owner === 'player') {
          if (!(state.currentPlayer === 'opponent' && isStartWindow)) {
            appendLog('Session Ender: Invalid timing — can only be played at the start of an opponent\'s trick line');
            // restore to player's hand (it should have been removed earlier)
            restoreToHand('player', card);
            return;
          }
        } else {
          if (!(state.currentPlayer === 'player' && isStartWindow)) {
            appendLog('Session Ender (opponent): Invalid timing — ignored');
            restoreToHand('opponent', card);
            return;
          }
        }

        // At this point timing is valid: flip a coin to determine interrupt
        const heads = await coinFlip();
        appendLog(`Session Ender flipped ${heads ? 'HEADS' : 'TAILS'}`);
        if (heads) {
          // set interrupt flag so doTrick will stop the sequence for the appropriate owner
          interruptRef.current = true;
          appendLog('Session Ender: Interrupt signal sent to end current line');
          // Ensure any open instant modal resolves so the instant prompt loop doesn't hang
          try {
            if (instantResolveRef.current) {
              try { instantResolveRef.current(true); } catch (e) {}
              instantResolveRef.current = null;
            }
          } catch (e) {}
          try { setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined }); } catch (e) {}
          try { pausedByInstantRef.current = false; try { setAwaitingInstantInput(false); } catch (e) {} } catch (e) {}
        } else {
          appendLog('Session Ender: TAILS — no immediate interrupt');
          try {
            // If no interrupt, give the opposing player one more chance to play an instant bail before the line continues
            {
              let played;
              do { played = await openInstantPrompt(owner === 'player' ? 'opponent' : 'player'); } while (played);
            }
            // small pause to allow any nested modal effects to resolve and state to update before continuing
            await delay(80);
            // If Session Ender was played by the player during an opponent performing and the player has no other playable instants,
            // request the opponent restart their line (they will re-run perform sequence)
            try {
              if (state.currentPlayer === 'opponent' && owner === 'player') {
                const playerHasOtherInstant = state.playerHand.some((c) => cardPlayableInInstant(c, 'opponent'));
                if (!playerHasOtherInstant) {
                  sessionEnderRestartRef.current.requested = true;
                  appendLog('Session Ender failed and no other instants available — requesting opponent to restart their line');
                }
              }
            } catch (e) {}
          } catch (e) {}
        }
        return;
      }

      if (card.name === "Sacked") {
        // New Sacked behavior: instant bail that targets a single trick in the current line.
        // You pick one trick in the active trick line and flip a coin. On HEADS subtract 1 flip from that trick; on TAILS no effect.
        // If the chosen trick's flips reach 0, discard that trick and return the subsequent tricks to the owner's hand (bail the rest of the line).

        // Ensure there is an active trick line and proper timing depending on who is performing
        const hasLine = Array.isArray(state.trickLine) && state.trickLine.length > 0;
        const validTiming = (owner === 'player' && state.currentPlayer === 'opponent' && hasLine) || (owner === 'opponent' && state.currentPlayer === 'player' && hasLine);
        if (!validTiming) {
          appendLog('Sacked: No active opponent trick line to affect');
          restoreToHand(owner === 'player' ? 'player' : 'opponent', card);
          return;
        }

        // Ask the player (or auto-select for AI) which trick to target
        let pickId: string | null = null;
        if (owner === 'player') {
          pickId = await openFDRChooser('Select a trick to attempt to remove a flip');
          if (!pickId) {
            appendLog('Sacked: Selection cancelled');
            restoreToHand('player', card);
            return;
          }
        } else {
          // Opponent AI: choose a random trick from the line
          try {
            const tl = state.trickLine || [];
            if (tl.length === 0) { appendLog('Sacked (opponent): No tricks to target'); restoreToHand('opponent', card); return; }
            const pick = tl[Math.floor(Math.random() * tl.length)];
            pickId = pick.uniqueId;
          } catch (e) { appendLog('Sacked (opponent) selection error'); restoreToHand('opponent', card); return; }
        }

        // Flip a coin: subtract 1 flip on HEADS only
        const heads = await coinFlip();
        appendLog(`Sacked flipped ${heads ? 'HEADS' : 'TAILS'}`);
        if (!heads) {
          appendLog('Sacked: TAILS ��� no effect');
          return;
        }

        // Apply effect to chosen trick
        const tl = state.trickLine ?? [];
        const idx = tl.findIndex((t) => t.uniqueId === pickId);
        if (idx === -1) { appendLog('Sacked: Target trick no longer present'); return; }

        const target = tl[idx];
        const newFlips = Math.max(0, ((target as any).flips ?? 0) - 1);

        if (newFlips > 0) {
          // simply update that trick's flips
          const updated = tl.map((t, i) => (i === idx ? { ...t, flips: newFlips } : t));
          setState((s) => ({ ...s, trickLine: updated } as GameState));
          appendLog(`Sacked: Reduced ${target.name} flips by 1 (now ${newFlips})`);
          return;
        }

        // If flips reached zero, discard the failed trick and return subsequent tricks to owner's hand
        const failed = { ...target, flips: 0 } as RuntimeCard;
        const returned = tl.slice(idx + 1);
        const targetOwner = owner === 'player' ? 'opponent' : 'player';
        if (targetOwner === 'opponent') {
          setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...returned], trickLine: [] } as GameState));
          // move failed trick to opponent discard asynchronously
          setTimeout(() => moveToOpponentDiscard([failed]), 0);
          appendLog(`Sacked: ${failed.name} lost its last flip and was discarded; returned ${returned.length} trick(s) to opponent hand and bailed the rest of the line`);
        } else {
          setState((s) => ({ ...s, playerHand: [...s.playerHand, ...returned], trickLine: [] } as GameState));
          setTimeout(() => moveToPlayerDiscard([failed]), 0);
          appendLog(`Sacked: ${failed.name} lost its last flip and was discarded; returned ${returned.length} trick(s) to your hand and bailed the rest of the line`);
        }

        return;
      }

      if (card.name === "Pebble") {
        // Instant: Discard 2 cards to prevent targeted opponent skater from performing this turn.
        // Can only be played at the specific start-of-line instant window (handled by cardPlayableInInstant/openInstantPrompt flow).
        // Validate timing explicitly to reject direct plays from hand or invalid windows.
        const isStartWindow = pebbleWindowRef.current || !!(state as any).__pebbleWindow;
        if (owner === 'player') {
          if (!(state.currentPlayer === 'opponent' && isStartWindow)) {
            appendLog('Pebble: Invalid timing — can only be played at the start of an opponent\'s trick line');
            try { await showCenterAlert('Pebble can only be played as an instant at the very start of your opponent\'s trick line.', 'Cannot Play'); } catch (e) {}
            restoreToHand('player', card);
            return;
          }
          // verify enough cards to discard
          if ((state.playerHand?.length ?? 0) < 2) {
            appendLog('Cannot play Pebble: not enough cards to discard');
            await showCenterAlert('Pebble requires discarding 2 cards to activate', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }

          // ask player to choose two cards to discard
          const picked = await openHandDiscardPicker(2, 'Pebble: Discard 2 cards to prevent a skater from performing');
          if (!picked || picked.length < 2) {
            appendLog('Pebble: Activation cancelled');
            restoreToHand('player', card);
            return;
          }

          // Before moving cards to discard, prompt to select an opponent skater target. If player cancels here, restore picks and the Pebble.
          const target = await openSkaterTarget('opponent', 'Select an opponent skater to prevent from performing this turn');
          if (!target) {
            // cancel: restore selected cards and the Pebble
            try { setState((s) => ({ ...s, playerHand: [...s.playerHand, ...picked] } as GameState)); } catch (e) {}
            try { restoreToHand('player', card); } catch (e) {}
            appendLog('Pebble: Activation cancelled — discarded cards returned to hand');
            return;
          }

          // commit discard and apply effect: return tricks to opponent hand, mark skater used this turn
          try { moveToPlayerDiscard(picked); } catch (e) {}
          try {
            // mark pebble as used this turn to prevent immediate repeats
            try { const nameKey = String(card.name || '').toUpperCase(); setState((s) => ({ ...s, usedCardNamesThisTurn: Array.from(new Set([...(s.usedCardNamesThisTurn || []).map(n => String(n).toUpperCase()), nameKey])) } as GameState)); } catch(e) {}
            // record pebble interrupt for the selected opponent skater; opponentPerformSequence will handle returning tricks to hand
            pebbleInterruptRef.current = target ?? null;
            appendLog(`Pebble: Discarded ${picked.map(p => p.name).join(', ')}; prevented selected skater from performing`);
            // Ensure any opponent play modal is closed and performer snapshot cleared so UI does not freeze
            try { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); performingTricksRef.current = null; setResolving(false); } catch (e) {}

            // Resolve or close any pending modal resolvers that might block AI continuation
            try {
              if (instantResolveRef.current) { try { instantResolveRef.current(false); } catch(e) {} instantResolveRef.current = null; setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined }); }
              if (handPickerResolveRef.current) { try { handPickerResolveRef.current(null); } catch(e) {} handPickerResolveRef.current = null; setHandPickModal({ open: false, count: 0 }); setHandPickerSelection([]); }
              if (pickerResolveRef.current) { try { pickerResolveRef.current(null); } catch(e) {} pickerResolveRef.current = null; setPickModal({ open: false, which: null }); setPickActivator(null); }
              if (skaterTargetResolveRef.current) { try { skaterTargetResolveRef.current(null); } catch(e) {} skaterTargetResolveRef.current = null; setSkaterTargetModal({ open: false }); setSkaterTargetSelection(null); }
            } catch (e) {}

            // Clear any pebble window flags so other flows do not remain gated
            try { pebbleWindowRef.current = false; setState((s) => ({ ...s, __pebbleWindow: false } as any)); } catch (e) {}

            // Schedule opponent AI to continue choosing next actions (move to next skater / play searches/bails / end turn)
            try { setTimeout(() => { try { opponentTurn(); } catch(e){} }, Math.max(200, Math.floor(botDelay(200)))); } catch(e) {}
          } catch (e) { console.warn('Pebble apply error', e); }
        } else {
          // Opponent playing Pebble (AI): ensure timing window
          if (!(state.currentPlayer === 'player' && isStartWindow)) {
            appendLog('Opponent Pebble: Invalid timing — ignored');
            restoreToHand('opponent', card);
            return;
          }
          // Opponent pays discard cost if possible
          if ((state.opponentHand?.length ?? 0) < 2) { appendLog('Opponent could not pay Pebble discard cost; play cancelled'); restoreToHand('opponent', card); return; }
          let disc = (state.opponentHand || []).filter((c) => c.type !== 'skater').slice(0,2);
          if (disc.length < 2) {
            const needed = 2 - disc.length;
            const fallback = (state.opponentHand || []).filter((c) => !disc.includes(c)).slice(0, needed);
            disc = [...disc, ...fallback];
          }
          setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => !disc.find(d => d.uniqueId === c.uniqueId)), opponentDiscard: [...s.opponentDiscard, ...disc], usedCardNamesThisTurn: Array.from(new Set([...(s.usedCardNamesThisTurn||[]).map(n=>String(n).toUpperCase()), String(card.name).toUpperCase()])) } as GameState));
          // opponent must select a player skater to block; choose first available
          const skToBlock = state.playerSkaters && state.playerSkaters.length ? state.playerSkaters[0].uniqueId : null;
          // mark pebble interrupt against the player's performing skater so the playerPerformSequence will bail this line before flipping
          try {
            pebbleInterruptRef.current = skToBlock ?? null;
            appendLog('Opponent played Pebble: discarded 2 cards and prevented selected skater from performing');
            // Close any active opponent card modal and clear snapshots so UI continues
            try { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); performingTricksRef.current = null; setResolving(false); } catch (e) {}

            // Resolve or close any pending modal resolvers that might block AI continuation
            try {
              if (instantResolveRef.current) { try { instantResolveRef.current(false); } catch(e) {} instantResolveRef.current = null; setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined }); }
              if (handPickerResolveRef.current) { try { handPickerResolveRef.current(null); } catch(e) {} handPickerResolveRef.current = null; setHandPickModal({ open: false, count: 0 }); setHandPickerSelection([]); }
              if (pickerResolveRef.current) { try { pickerResolveRef.current(null); } catch(e) {} pickerResolveRef.current = null; setPickModal({ open: false, which: null }); setPickActivator(null); }
              if (skaterTargetResolveRef.current) { try { skaterTargetResolveRef.current(null); } catch(e) {} skaterTargetResolveRef.current = null; setSkaterTargetModal({ open: false }); setSkaterTargetSelection(null); }
            } catch (e) {}

            // Clear any pebble window flags so other flows do not remain gated
            try { pebbleWindowRef.current = false; setState((s) => ({ ...s, __pebbleWindow: false } as any)); } catch (e) {}

            // Schedule opponent AI to continue after pebble effect (if singleplayer)
            try { setTimeout(() => { try { opponentTurn(); } catch(e){} }, Math.max(200, Math.floor(botDelay(200)))); } catch(e) {}
          } catch (e) { console.warn('Opponent Pebble error', e); }
        }
        return;
      }

      if (card.name === "Hardened Pads") {
        // Now treated as a regular effect: immediately reduce 1 of your skater's bail by 3
        if (owner === 'player') {
          if (!state.playerSkaters.length) { appendLog('No your skaters to target for Hardened Pads'); restoreToHand('player', card); return; }
          const target = await openSkaterTarget('player', 'Select your skater to reduce bail by 3');
          if (target) {
            applyBailToSkaterById('player', target, -3);
            appendLog('Hardened Pads: Reduced selected skater bail by 3');
          } else { appendLog('Hardened Pads: no skater selected'); await showCenterAlert('No skater selected for Hardened Pads', 'No target'); restoreToHand('player', card); return; }
        } else {
          if (state.opponentSkaters.length) { applyBailToSkater('opponent', 0, -3); appendLog('Opponent used Hardened Pads (simulated)'); }
        }
        return;
      }

      if (card.name === "Quick Bandage") {
        if (owner === 'player') {
          // Quick Bandage can only be activated when bailContextRef indicates an incoming bail targeting one of your skaters
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
            appendLog('Quick Bandage can only be played in response to incoming bail damage to a selected skater');
            await showCenterAlert('Quick Bandage can only be played when a skater has been selected to receive bail damage.', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }

          // identify the targeted skater from the bailContext
          const targetUniqueId = bailContextRef.current.uniqueId;
          const targetSk = state.playerSkaters.find(sk => sk.uniqueId === targetUniqueId);
          if (!targetSk) {
            appendLog('Quick Bandage: targeted skater not found');
            restoreToHand('player', card);
            return;
          }

          // require a card to discard (excluding the Quick Bandage itself which was already moved to discard)
          if ((state.playerHand?.length ?? 0) < 1) {
            appendLog('Quick Bandage: Cannot activate, no cards to discard');
            await showCenterAlert('Cannot activate Quick Bandage: you must discard 1 card', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }

          const picked = await openHandDiscardPicker(1, 'Quick Bandage: Discard 1 card to prevent incoming bail to the selected skater');
          if (!picked || picked.length < 1) { appendLog('Quick Bandage: Activation cancelled'); restoreToHand('player', card); return; }

          // move chosen to discard
          moveToPlayerDiscard(picked);
          setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)) } as GameState));
          appendLog(`Quick Bandage: Discarded ${picked.map(p => p.name).join(', ')} to activate`);

          // Mark the specifically targeted skater as immune to the incoming bail
          setState((s) => {
            const ps = s.playerSkaters.map((sk) => sk.uniqueId === targetUniqueId ? ({ ...(sk as any), __bailImmune: true }) : sk);
            return { ...s, playerSkaters: ps } as GameState;
          });
          appendLog(`Quick Bandage: Protected ${targetSk.name} from the incoming bail (discard paid)`);
        } else {
          // opponent AI: only usable when they have a bailContext targeting opponent skater(s)
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'opponent')) { return; }
          if (state.opponentHand.length === 0) { appendLog('Opponent Quick Bandage: no card to discard — effect cancelled'); return; }
          const toDiscardCard = state.opponentHand.find((c) => c.type !== 'skater') ?? state.opponentHand[0];
          if (toDiscardCard) {
            setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => c.uniqueId !== toDiscardCard.uniqueId), opponentDiscard: [...s.opponentDiscard, toDiscardCard] } as GameState));
            appendLog(`Opponent discarded ${toDiscardCard.name}`);
          }
          const targetUniqueId = bailContextRef.current.uniqueId;
          setState((s) => ({ ...s, opponentSkaters: s.opponentSkaters.map((sk) => sk.uniqueId === targetUniqueId ? ({ ...(sk as any), __bailImmune: true }) : sk) } as GameState));
          appendLog('Opponent used Quick Bandage');
        }
        return;
      }

      if (card.name === "Wrist Guards") {
        // New behavior: Unsearchable. Reduce all of your current skaters' bail by 2, then draw 1 card.
        if (owner === 'player') {
          if (!state.playerSkaters.length) { appendLog('Wrist Guards: No your skaters to affect'); restoreToHand('player', card); return; }
          setState((s) => ({ ...s, playerSkaters: s.playerSkaters.map((sk) => ({ ...(sk as any), currentBail: Math.max(0, (sk.currentBail ?? 0) - 2) })) } as GameState));
          drawCard();
          appendLog('Wrist Guards: Reduced all your skaters bail by 2 and drew 1 card');
        } else {
          if (state.opponentSkaters.length) {
            setState((s) => ({ ...s, opponentSkaters: s.opponentSkaters.map((sk) => ({ ...(sk as any), currentBail: Math.max(0, (sk.currentBail ?? 0) - 2) })) } as GameState));
            setTimeout(() => opponentDraw(), 0);
            appendLog('Opponent used Wrist Guards (simulated)');
          }
        }
        return;
      }

      if (card.name === "Reinforced Helmet") {
        if (owner === 'player') {
          // Only usable as an instant in response to an incoming bail targeting one of your skaters
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
            appendLog('Reinforced Helmet can only be played in response to an incoming bail to one of your skaters');
            await showCenterAlert('Reinforced Helmet can only be played when an opponent is about to inflict bail damage to one of your skaters.', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }
          const targetUniqueId = bailContextRef.current.uniqueId;
          // Mark the targeted skater to reduce the incoming bail by 3 (consistent with preemptive use)
          setState((s) => ({ ...s, playerSkaters: s.playerSkaters.map((sk) => sk.uniqueId === targetUniqueId ? ({ ...(sk as any), __reduceNextBail: ((sk as any).__reduceNextBail ?? 0) + 3 }) : sk) } as GameState));
          const sk = state.playerSkaters.find(sk => sk.uniqueId === targetUniqueId);
          appendLog(`Reinforced Helmet: Will reduce incoming bail to ${sk ? sk.name : 'selected skater'} by up to 3`);
        } else {
          // Opponent using Reinforced Helmet: only in response to incoming bail to its skater
          if (!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'opponent')) { return; }
          const targetUniqueId = bailContextRef.current.uniqueId;
          setState((s) => ({ ...s, opponentSkaters: s.opponentSkaters.map((sk) => sk.uniqueId === targetUniqueId ? ({ ...(sk as any), __reduceNextBail: ((sk as any).__reduceNextBail ?? 0) + 3 }) : sk) } as GameState));
          appendLog('Opponent used Reinforced Helmet (simulated)');
        }
        return;
      }

      // handle named bail cards per image text
      if (card.name === "Collision") {
        if (owner === 'player') {
          if (!state.opponentSkaters.length) {
            appendLog('Cannot play Collision: no Opponent Skaters to Target');
            await showCenterAlert('No Opponent Skaters to Target for Collision', 'No target');
            restoreToHand('player', card);
            return;
          }
          const rolled = await rollDie();
          appendLog(`Rolled a ${rolled} for Collision`);
          {
            const selected: string[] = [];
            for (let i = 1; i <= 2; i++) {
              if (!state.opponentSkaters.length) break;
              const target = await openSkaterTarget('opponent', `Select Opponent Skater #${i} to Take ${rolled} Bail (or Cancel)`, selected);
              if (target) {
                // allow choosing your own skater as well
                if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, rolled);
                else applyBailToSkaterById('opponent', target, rolled);
                selected.push(target);
              } else break;
              await delay(120);
            }
          }
        } else {
          const picks = Math.min(2, state.playerSkaters.length);
          if (picks <= 0) {
            appendLog('Opponent played Collision but you have no skaters to target');
            return;
          }

          // Before applying multiple bails, give the player a one-time opportunity to use Bail Shield (discard 1) to protect one of their skaters
          if (picks >= 2 && state.playerHand.some(c => String(c.name).toUpperCase() === 'BAIL SHIELD')) {
            try {
              const useShield = await openConfirm('Opponent is about to inflict bail to multiple of your skaters. Discard 1 and use Bail Shield to protect one of your skaters from one of the hits?', 'Bail Shield', 'Use', 'No');
              if (useShield) {
                // require discard
                if ((state.playerHand?.length ?? 0) < 1) {
                  appendLog('Bail Shield: Cannot activate, no cards to discard');
                } else {
                  const picked = await openHandDiscardPicker(1, 'Bail Shield (Collision): Discard 1 card to protect one of your skaters');
                  if (picked && picked.length >= 1) {
                    moveToPlayerDiscard(picked);
                    const protect = await openSkaterTarget('player', 'Select one of your skaters to protect from one of the incoming Bail hits');
                    if (protect) {
                      setState((s) => ({ ...s, playerSkaters: s.playerSkaters.map(sk => sk.uniqueId === protect ? ({ ...(sk as any), __bailImmune: true }) : sk) } as GameState));
                      appendLog('Bail Shield (Collision): Protected selected skater from one incoming bail');
                    }
                  }
                }
              }
            } catch (e) { console.warn('Collision bail shield prompt error', e); }
          }

          // pick up to 2 distinct player skaters at random
          const indices = Array.from({ length: state.playerSkaters.length }, (_, i) => i);
          for (let i = indices.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [indices[i], indices[j]] = [indices[j], indices[i]]; }
          const chosen = indices.slice(0, picks);
          for (let i = 0; i < chosen.length; i++) {
            const rolled = await rollDie();
            const idx = chosen[i];
            const uniqueId = state.playerSkaters[idx].uniqueId;
            appendLog(`Opponent rolled a ${rolled} for Collision`);
            // apply by uniqueId so modals and triggers work consistently
            applyBailToSkaterById('player', uniqueId, rolled);
            await delay(80);
          }
        }
        return;
      }

      if (card.name === "Broken Femur") {
        // New behavior: must discard 1 card from hand to activate. Then inflict 5 bail to ANY one skater (player or opponent).
        const damage = (card as any).bailDamage ?? 5;
        if (owner === 'player') {
          // ensure player has >=1 card to discard
          if (!state.playerHand || state.playerHand.length < 1) {
            appendLog('Cannot play Broken Femur: not enough cards to discard');
            await showCenterAlert('Broken Femur requires discarding 1 card to activate', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }
          const discardPicked = await openHandDiscardPicker(1, 'Broken Femur: Discard 1 card to activate');
          if (!discardPicked || discardPicked.length < 1) {
            appendLog('Broken Femur: Activation cancelled (no discard)');
            restoreToHand('player', card);
            return;
          }
          // move chosen to discard and remove from hand
          moveToPlayerDiscard(discardPicked);
          setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !discardPicked.find((p) => p.uniqueId === c.uniqueId)) } as GameState));
          appendLog(`Broken Femur: discarded ${discardPicked.map(d => d.name).join(', ')} to activate`);

          const canTargetPlayer = state.playerSkaters.length > 0;
          const canTargetOpp = state.opponentSkaters.length > 0;
          if (!canTargetPlayer && !canTargetOpp) {
            appendLog('Broken Femur: No skaters available to target');
            return;
          }
          const viewOwner: 'player'|'opponent' = canTargetOpp ? 'opponent' : 'player';
          const target = await openSkaterTarget(viewOwner, `Select a skater to take ${damage} bail (or Cancel to abort)`);
          if (!target) {
            // restore discarded card and card to hand
            try { restoreToHand('player', card); } catch (e) {}
            try { setState((s) => ({ ...s, playerDiscard: s.playerDiscard.filter((d) => !discardPicked.find((p) => p.uniqueId === d.uniqueId)), playerHand: [...s.playerHand, ...discardPicked] } as GameState)); } catch(e) { console.warn('Broken Femur restore error', e); }
            appendLog('Broken Femur: Activation cancelled — discarded card returned to hand');
            return;
          }
          // apply to selected skater (determine owner)
          if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, damage);
          else applyBailToSkaterById('opponent', target, damage);
        } else {
          // opponent plays: require they have >=1 hand card to discard
          if (state.opponentHand.length < 1) {
            appendLog('Opponent could not pay Broken Femur discard cost; play cancelled');
            restoreToHand('opponent', card);
            return;
          }
          // opponent discards one random card
          const idx = Math.floor(Math.random() * state.opponentHand.length);
          const picked = state.opponentHand[idx];
          moveToOpponentDiscard([picked]);
          appendLog('Opponent discarded a card to activate Broken Femur');

          // target preference: hit player's skater if available, otherwise opponent's
          if (state.playerSkaters.length > 0) {
            const tidx = Math.floor(Math.random() * state.playerSkaters.length);
            applyBailToSkater('player', tidx, damage);
          } else if (state.opponentSkaters.length > 0) {
            const tidx = Math.floor(Math.random() * state.opponentSkaters.length);
            applyBailToSkater('opponent', tidx, damage);
          } else {
            appendLog('Opponent Broken Femur: no skaters to target');
          }
        }
        return;
      }

      if (card.name === "Hospital Trip") {
        if (owner === 'player') {
          // add 3 bail to up to 2 opponent skaters; require selection for the first pick and (if available) the second
          if (state.opponentSkaters.length === 0) {
            appendLog('Cannot play Hospital Trip: no Opponent Skaters to Target');
            await showCenterAlert('No Opponent Skaters to Target for Hospital Trip', 'No target');
            restoreToHand('player', card);
            return;
          }
          const selected: string[] = [];
          const maxPicks = Math.min(2, state.opponentSkaters.length);
          for (let i = 1; i <= maxPicks; i++) {
            // keep prompting until a selection is made or the player cancels the entire play
            while (true) {
              const target = await openSkaterTarget('opponent', `Select Opponent Skater #${i} to Take 3 Bail`, selected);
              if (target) {
                // apply to the correct owner based on where the skater exists
                if (state.opponentSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('opponent', target, 3);
                else if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 3);
                selected.push(target);
                break;
              } else {
                // ask player if they want to cancel the whole play or retry selection
                const cancel = await openConfirm('No skater selected. Cancel Hospital Trip or try again?', 'Hospital Trip', 'Cancel', 'Try Again');
                if (cancel) {
                  appendLog('Hospital Trip: player cancelled selection');
                  restoreToHand('player', card);
                  return;
                }
                // else loop to prompt again
              }
            }
            await delay(120);
          }
        } else {
          const picks = Math.min(2, state.playerSkaters.length);
          const indices = Array.from({ length: state.playerSkaters.length }, (_, i) => i);
          for (let i = indices.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [indices[i], indices[j]] = [indices[j], indices[i]]; }
          for (let i = 0; i < picks; i++) {
            const idx = indices[i];
            applyBailToSkater('player', idx, 3);
            await delay(80);
          }
        }
        return;
      }

      if (card.name === "Shinner") {
        if (owner === 'player') {
          // Cannot activate Shinner if opponent has no skaters
          if (!state.opponentSkaters.length) {
            appendLog('Cannot play Shinner: no Opponent Skaters to Target');
            await showCenterAlert('No Opponent Skaters to Target for Shinner', 'No target');
            restoreToHand('player', card);
            return;
          }

          // Prevent using more than one Shinner effect per turn
          if ((state as any).__shinnerUsedThisTurn) {
            appendLog('Shinner has already been used this turn');
            await showCenterAlert('Shinner can only be used once per turn', 'Cannot Play');
            restoreToHand('player', card);
            return;
          }

          // Choose up to two opponent skaters to apply 4 bail each
          const selected: string[] = [];
          for (let i = 1; i <= 2; i++) {
            if (!state.opponentSkaters.length) break;
            const target = await openSkaterTarget('opponent', `Select Opponent Skater #${i} to Take 4 Bail (or Cancel)`, selected);
            if (target) {
              if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 4);
              else applyBailToSkaterById('opponent', target, 4);
              selected.push(target);
              await delay(80);
            } else {
              if (i === 1) { restoreToHand('player', card); return; } else break;
            }
          }

          // mark shinner used for this turn
          setState((s) => ({ ...s, __shinnerUsedThisTurn: true } as any));
        } else {
          // Opponent AI: pick up to two player skaters if available
          const picks = Math.min(2, state.playerSkaters.length);
          const indices = Array.from({ length: state.playerSkaters.length }, (_, i) => i);
          for (let i = indices.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [indices[i], indices[j]] = [indices[j], indices[i]]; }
          for (let i = 0; i < picks; i++) applyBailToSkater('player', indices[i], 4);
        }
        return;
      }

      if (card.name === "Speed Wobbles") {
        if (owner === 'player') {
          const canTargetPlayer = state.playerSkaters.length > 0;
          const canTargetOpp = state.opponentSkaters.length > 0;
          if (!canTargetPlayer && !canTargetOpp) {
            appendLog('Speed Wobbles: No skaters to target — play cancelled');
            restoreToHand('player', card);
            return;
          }

          // Require discard 1 card to activate
          if (!state.playerHand || state.playerHand.length < 1) {
            appendLog('Speed Wobbles: Not enough cards to discard — activation cancelled');
            await showCenterAlert('Speed Wobbles requires discarding 1 card to activate.', 'Cannot Activate');
            restoreToHand('player', card);
            return;
          }
          const picked = await openHandDiscardPicker(1, 'Speed Wobbles: Discard 1 card to activate');
          if (!picked || picked.length < 1) { appendLog('Speed Wobbles: Discard cancelled ��� play returned to hand'); restoreToHand('player', card); return; }
          moveToPlayerDiscard(picked);
          appendLog(`Speed Wobbles: discarded ${picked.map(p => p.name).join(', ')} to activate`);

          const viewOwner: 'player' | 'opponent' = canTargetOpp ? 'opponent' : 'player';
          const t = await openSkaterTarget(viewOwner, `Select a skater to take 5 bail (or Cancel)`);
          if (!t) { appendLog('Speed Wobbles: No target selected — play cancelled'); restoreToHand('player', card); return; }
          if (t) {
            if (state.playerSkaters.find((s) => s.uniqueId === t)) applyBailToSkaterById('player', t, 5);
            else applyBailToSkaterById('opponent', t, 5);
          }
        } else {
          // Opponent: simulate discard then inflict 5 to a player skater (AI chooses first available)
          if (state.opponentHand && state.opponentHand.length > 0) {
            const idx = Math.floor(Math.random() * state.opponentHand.length);
            const oppPicked = state.opponentHand[idx];
            setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c, i) => i !== idx), opponentDiscard: [...s.opponentDiscard, oppPicked] } as GameState));
            appendLog('Opponent discarded a card to activate Speed Wobbles');
          }
          setTimeout(() => opponentDraw(), 0);
          if (state.playerSkaters.length) applyBailToSkater('player', 0, 5);
        }
        appendLog('Resolved Speed Wobbles');
        return;
      }

      // Swelbow: inflict 2 bail damage (per skater on owner's field) to a chosen skater
      if (card.name === "Swelbow") {
        if (owner === 'player') {
          const rosterCount = state.playerSkaters.length;
          if (rosterCount <= 0) {
            appendLog('Swelbow: No skaters on your field to determine damage — no effect');
            restoreToHand('player', card);
            return;
          }
          const amount = rosterCount * 2;
          const canTargetPlayer = state.playerSkaters.length > 0;
          const canTargetOpp = state.opponentSkaters.length > 0;
          if (!canTargetPlayer && !canTargetOpp) {
            appendLog('Swelbow: No skaters to target');
            restoreToHand('player', card);
            return;
          }
          const viewOwner: 'player' | 'opponent' = canTargetOpp ? 'opponent' : 'player';
          const t = await openSkaterTarget(viewOwner, `Select a skater to take ${amount} bail damage`);
          if (t) {
            if (state.playerSkaters.find((s) => s.uniqueId === t)) applyBailToSkaterById('player', t, amount);
            else applyBailToSkaterById('opponent', t, amount);
          } else {
            appendLog('Swelbow: No skater selected — play cancelled');
            restoreToHand('player', card);
            return;
          }
        } else {
          const rosterCount = state.opponentSkaters.length;
          if (rosterCount <= 0) { appendLog('Swelbow (opponent): no skaters on opponent field'); restoreToHand('opponent', card); return; }
          const amount = rosterCount * 2;
          if (state.playerSkaters.length) {
            // target player's first skater
            applyBailToSkater('player', 0, amount);
          } else {
            appendLog('Swelbow (opponent): no player skaters to target');
          }
        }
        appendLog('Resolved Swelbow');
        return;
      }

      if (card.name === "Hit Up The Homie") {
        if (owner === 'player') {
          // Require discard to activate
          const discardPicked = await openHandDiscardPicker(1, 'Hit Up The Homie: Discard 1 card to activate');
          if (!discardPicked || discardPicked.length < 1) {
            appendLog('Hit Up The Homie: Activation cancelled (no discard)');
            restoreToHand('player', card);
            return;
          }
          // move chosen to discard and remove from hand
          moveToPlayerDiscard(discardPicked);
          setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !discardPicked.find((p) => p.uniqueId === c.uniqueId)) }));
          appendLog(`Hit Up The Homie: discarded ${discardPicked[0].name} to activate`);

          // search for a skater from deck or discard
          const pickedSkater = await openPicker('both', 'skater', 'Select a SKATER to add to your hand');
          if (pickedSkater && pickedSkater.type === 'skater') {
            setState((s) => ({ ...s, playerHand: [...s.playerHand, pickedSkater], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== pickedSkater.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== pickedSkater.uniqueId) }));
            appendLog(`Hit Up The Homie: Added ${pickedSkater.name} to hand from deck/discard`);
          } else {
            appendLog('Hit Up The Homie: No skater selected');
          }

          // Bail damage is optional: allow player to pick any skater (yours or opponent's) or Cancel to skip
          const dmg = 2;
          const canTargetPlayer = state.playerSkaters.length > 0;
          const canTargetOpp = state.opponentSkaters.length > 0;
          if (!canTargetPlayer && !canTargetOpp) {
            appendLog('Hit Up The Homie: No skaters available to target for bail');
            return;
          }

          // Use opponent as default viewOwner but allow switching so player can pick either side if available
          const viewOwner: 'player' | 'opponent' = canTargetOpp ? 'opponent' : 'player';
          const target = await openSkaterTarget(viewOwner, `Select a skater to take ${dmg} bail (or Cancel to skip)`);
          if (target) {
            // determine actual owner of selected skater
            if (state.playerSkaters.find((s) => s.uniqueId === target)) {
              applyBailToSkaterById('player', target, dmg);
            } else {
              applyBailToSkaterById('opponent', target, dmg);
            }
            appendLog(`Hit Up The Homie: Applied ${dmg} bail to selected skater`);
          } else {
            appendLog('Hit Up The Homie: Bail skipped by player');
          }
        } else {
          // Opponent behavior approximation: discard a random card if possible, fetch a skater from deck/discard if available, then deal 2 bail to a player's skater (prefer opponent AI targeting player)
          if (state.opponentHand.length > 0) {
            const idx = Math.floor(Math.random() * state.opponentHand.length);
            const picked = state.opponentHand[idx];
            // use helper to ensure proper discard handling
            moveToOpponentDiscard([picked]);
            appendLog('Opponent discarded a card to activate Hit Up The Homie');
          }
          // try to find a skater in opponent deck or discard and add to hand
          let found: RuntimeCard | null = null;
          setState((s) => {
            const deckIdx = s.opponentDeck.findIndex((c) => c.type === 'skater');
            if (deckIdx !== -1) { found = s.opponentDeck[deckIdx]; const newDeck = [...s.opponentDeck]; newDeck.splice(deckIdx, 1); return { ...s, opponentDeck: newDeck, opponentHand: [...s.opponentHand, found] } as GameState; }
            const discIdx = s.opponentDiscard.findIndex((c) => c.type === 'skater');
            if (discIdx !== -1) { found = s.opponentDiscard[discIdx]; const newDisc = [...s.opponentDiscard]; newDisc.splice(discIdx, 1); return { ...s, opponentDiscard: newDisc, opponentHand: [...s.opponentHand, found] } as GameState; }
            return s;
          });
          if (found) appendLog(`Opponent added ${found.name} to hand from deck/discard (Hit Up The Homie)`);
          // opponent inflicts 2 bail to player's skater if possible, otherwise to its own
          if (state.playerSkaters.length > 0) {
            // pick random player skater
            const idx = Math.floor(Math.random() * state.playerSkaters.length);
            applyBailToSkater('player', idx, 2);
          } else if (state.opponentSkaters.length > 0) {
            const idx = Math.floor(Math.random() * state.opponentSkaters.length);
            applyBailToSkater('opponent', idx, 2);
          } else {
            appendLog('Opponent Hit Up The Homie: no skaters to target for bail');
          }
        }
        return;
      }

      if (card.name === "Chipped Board") {
    const heads = await coinFlip();
    appendLog(`Chipped Board flipped ${heads ? 'HEADS' : 'TAILS'}`);

    // If played by player in response to opponent performing, target opponent's trick line
    if (owner === 'player') {
      if (state.currentPlayer !== 'opponent') {
        appendLog('Chipped Board has no effect: opponent is not performing');
        return;
      }
      if (!state.trickLine || state.trickLine.length === 0) {
        appendLog('Chipped Board: No tricks to target');
        return;
      }

      if (heads) {
        // remove only the last trick from opponent's trick line and move it to opponent discard
        const lastCard = state.trickLine[state.trickLine.length - 1] ?? null;
        const lastTrickName = lastCard?.name ?? 'Unnamed Trick';
        setState((s) => {
          const tl = Array.isArray(s.trickLine) ? [...s.trickLine] : [];
          tl.pop();
          return { ...s, trickLine: tl } as GameState;
        });
        if (lastCard) moveToOpponentDiscard([lastCard]);
        appendLog(`Chipped Board discarded '${lastTrickName}' from opponent line`);
      } else {
        appendLog('Chipped Board: TAILS — no effect');
      }

      return;
    }

    // If opponent played Chipped Board (interrupting player's performing), mirror effect on player's trick line
    if (owner === 'opponent') {
      if (state.currentPlayer !== 'player') {
        appendLog('Chipped Board (opponent) has no effect: player is not performing');
        return;
      }
      if (!state.trickLine || state.trickLine.length === 0) {
        appendLog('Chipped Board (opponent): No tricks to target');
        return;
      }

      if (heads) {
        const lastCard = state.trickLine[state.trickLine.length - 1] ?? null;
        const lastTrickName = lastCard?.name ?? 'Unnamed Trick';
        setState((s) => {
          const tl = Array.isArray(s.trickLine) ? [...s.trickLine] : [];
          tl.pop();
          return { ...s, trickLine: tl } as GameState;
        });
        if (lastCard) moveToPlayerDiscard([lastCard]);
        appendLog(`Chipped Board (opponent) discarded '${lastTrickName}' from your line`);
      } else {
        appendLog('Chipped Board (opponent): TAILS — no effect');
      }

      return;
    }

    return;
  }

  if (card.name === "Broken Axel") {
    // Broken Axel: INSTANT\nDISCARD 1 CARD: CHOOSE 1 TRICK FROM YOUR OPPONENT'S CURRENT LINE AND REMOVE IT.
    if (owner === 'player') {
      // only usable as an interrupt when opponent is performing
      if (state.currentPlayer !== 'opponent') {
        appendLog('Broken Axel has no effect: opponent is not performing');
        await showCenterAlert('Broken Axel can only be played at the start of an opponent\'s line', 'Cannot Play');
        restoreToHand('player', card);
        return;
      }
      if (!state.trickLine || state.trickLine.length === 0) {
        appendLog('Broken Axel: No tricks to target');
        await showCenterAlert('Broken Axel requires an opponent trick line to target', 'No target');
        restoreToHand('player', card);
        return;
      }
      // require a discard as cost
      if (!state.playerHand || state.playerHand.length < 1) {
        appendLog('Broken Axel: Not enough cards to discard');
        await showCenterAlert('Cannot play Broken Axel: you must discard 1 card to use this card', 'Cannot Play');
        restoreToHand('player', card);
        return;
      }
      const picked = await openHandDiscardPicker(1, 'Broken Axel: Discard 1 card to activate');
      if (!picked || picked.length < 1) {
        appendLog('Broken Axel: Discard cancelled');
        restoreToHand('player', card);
        return;
      }
      // move chosen discard to discard pile
      setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)), playerDiscard: [...s.playerDiscard, ...picked] } as GameState));
      appendLog(`Broken Axel: Discarded ${picked.map(p => p.name).join(', ')} to activate`);

      // let player choose which trick from opponent line to remove
      const drivePick = await openDrivePicker(1, 'Broken Axel - Select a trick from opponent line to remove');
      if (!drivePick || drivePick.length < 1) {
        appendLog('Broken Axel: No trick selected');
        return;
      }
      const target = drivePick[0];
      // mark that an instant intentionally modified the trick line so it is not treated as "no effect"
      instantModifiedTrickLineRef.current = true;
      setState((s) => ({ ...s, trickLine: Array.isArray(s.trickLine) ? s.trickLine.filter((t) => t.uniqueId !== target.uniqueId) : s.trickLine } as GameState));
      moveToOpponentDiscard([target]);
      appendLog(`Broken Axel removed '${target.name}' from opponent line`);
      return;
    } else {
      // opponent AI: simulate discard cost then randomly remove one trick from player's line if available
      if (!state.opponentHand || state.opponentHand.length === 0) {
        appendLog('Opponent Broken Axel: no card to discard — effect cancelled');
        restoreToHand('opponent', card);
        return;
      }
      const idx = Math.floor(Math.random() * state.opponentHand.length);
      const oppPicked = state.opponentHand[idx];
      setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c, i) => i !== idx), opponentDiscard: [...s.opponentDiscard, oppPicked] } as GameState));
      appendLog('Opponent discarded a card to activate Broken Axel');

      if (!state.trickLine || state.trickLine.length === 0) {
        appendLog('Opponent Broken Axel: No tricks to target');
        return;
      }
      const rIdx = Math.floor(Math.random() * state.trickLine.length);
      const target = state.trickLine[rIdx];
      // mark that an instant intentionally modified the trick line so it is not treated as "no effect"
      instantModifiedTrickLineRef.current = true;
      setState((s) => ({ ...s, trickLine: Array.isArray(s.trickLine) ? s.trickLine.filter((t) => t.uniqueId !== target.uniqueId) : s.trickLine } as GameState));
      moveToPlayerDiscard([target]);
      appendLog(`Opponent Broken Axel removed '${target.name}' from your line`);
      return;
    }
  }

  if (card.name === "Broken Teeth") {
    // Require the caster to discard 1 card in order to apply 4 bail points to a skater.
    if (owner === 'player') {
      if (state.playerHand.length === 0) {
        appendLog('Broken Teeth: No cards in hand to discard — activation cancelled');
        await showCenterAlert('Broken Teeth requires discarding 1 card to activate.', 'Cannot Activate');
        restoreToHand('player', card);
        return;
      }
      const picked = await openHandDiscardPicker(1, 'Broken Teeth: Discard 1 card to activate');
      if (!picked || picked.length < 1) {
        appendLog('Broken Teeth: Discard cancelled — activation cancelled');
        restoreToHand('player', card);
        return;
      }
      moveToPlayerDiscard(picked);
      appendLog(`Broken Teeth: Discarded ${picked.map(p => p.name).join(', ')} to activate`);
      // now choose target: prefer opponent skaters
      if (state.opponentSkaters.length > 0) {
        const target = await openSkaterTarget('opponent', 'Select Opponent Skater to Take 4 Bail');
        if (target) {
          if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 4);
          else applyBailToSkaterById('opponent', target, 4);
        } else {
          appendLog('Broken Teeth: No target selected');
        }
      } else if (state.playerSkaters.length > 0) {
        const target = await openSkaterTarget('player', 'Select one of your skaters to Take 4 Bail');
        if (target) applyBailToSkaterById('player', target, 4);
        else appendLog('Broken Teeth: No target selected');
      } else {
        appendLog('Broken Teeth: No skaters to target');
      }
    } else {
      // opponent playing Broken Teeth: require opponent to discard 1 if possible, otherwise cancel
      if (state.opponentHand.length === 0) {
        appendLog('Opponent Broken Teeth: no card to discard — effect cancelled');
        return;
      }
      // discard a random card from opponent hand to simulate cost
      const idx = Math.floor(Math.random() * state.opponentHand.length);
      const oppDiscard = state.opponentHand[idx];
      setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c, i) => i !== idx), opponentDiscard: [...s.opponentDiscard, oppDiscard] } as GameState));
      appendLog(`Opponent discarded a card to activate Broken Teeth`);
      if (state.playerSkaters.length) applyBailToSkater('player', 0, 4);
    }
    return;
  }

  if (card.name === "Cracked Coping") {
        if (owner === 'player') {
          const yourSk = await openSkaterTarget('player', 'Select one of your skaters to take 3 bail');
          if (yourSk) {
            // apply bail and wait for its queued resolution so we can verify it actually landed
            await applyBailToSkaterById('player', yourSk, 3);
            // check latest state to see if the selected skater actually has at least 3 bail (wasn't prevented)
            const latestSk = lastStateRef.current.playerSkaters.find((s) => s.uniqueId === yourSk) as any | undefined;
            if (latestSk && (latestSk.currentBail ?? 0) >= 3) {
              const oppSk = await openSkaterTarget('opponent', 'Select an Opponent Skater to Take 6 Bail');
              if (oppSk) {
                if (lastStateRef.current.playerSkaters.find((s) => s.uniqueId === oppSk)) applyBailToSkaterById('player', oppSk, 6);
                else applyBailToSkaterById('opponent', oppSk, 6);
              }
            } else {
              appendLog('Cracked Coping: Second effect unavailable because your skater did not receive the initial bail');
            }
          } else {
            appendLog('Cracked Coping: No your skater selected; second effect skipped');
          }
        } else {
          if (state.playerSkaters.length) applyBailToSkater('player', 0, 6);
        }
        return;
      }


      // default bail handling (single target using bailDamage)
      if (owner === 'player') {
        if (state.opponentSkaters.length > 0) {
          const target = await openSkaterTarget('opponent', `Select Opponent Skater for ${card.name}`);
          if (target) {
            if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, (card as any).bailDamage ?? 0);
            else applyBailToSkaterById('opponent', target, (card as any).bailDamage ?? 0);
          }
          else { appendLog('No target selected for bail'); await showCenterAlert('No target selected for this bail', 'No target'); restoreToHand('player', card); return; }
        } else {
          appendLog(`Cannot play ${card.name}: no Opponent Skaters to Target`);
          await showCenterAlert('No Opponent Skaters to Target for This Bail', 'No target');
          restoreToHand('player', card);
          return;
        }
      } else {
        if (state.playerSkaters.length) applyBailToSkater('player', 0, (card as any).bailDamage ?? 0);
      }
      return;
    }

    if (card.type === "search") {
      // SEARCH cards from images
      if (card.name === "New Trucks") {
        if (owner === 'player') {
          const n1 = drawCard(); const n2 = drawCard(); const n3 = drawCard();
          appendLog(`Played New Trucks: drew 3 cards: ${getCardName(n1)}, ${getCardName(n2)}, ${getCardName(n3)}`);
          // require player to discard 2: keep prompting until selection is made
          try {
            let picked: RuntimeCard[] | null = null;
            while (true) {
              picked = await openHandDiscardPicker(2, 'New Trucks: Choose 2 cards to discard');
              if (picked && picked.length === 2) break;
              await showCenterAlert('You must discard 2 cards after playing New Trucks.', 'Selection required');
            }
            moveToPlayerDiscard(picked);
            setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)) }));
            appendLog(`Discarded ${picked.map((p) => p.name).join(', ')}`);
          } catch (e) {
            console.warn('New Trucks discard error', e);
            // fallback: discard 2 random
            setTimeout(() => {
              setState((s) => {
                const hand = [...s.playerHand];
                const disc: RuntimeCard[] = [];
                for (let i = 0; i < 2 && hand.length; i++) {
                  const idx = Math.floor(Math.random() * hand.length);
                  disc.push(hand.splice(idx, 1)[0]);
                }
                return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, ...disc] } as GameState;
              });
              appendLog('New Trucks: Discard fallback executed');
            }, 120);
          }
        } else {
          // Opponent: ensure the played card is removed from their hand, draw up to 3, then discard 2 random immediately
          setTimeout(() => {
            setState((s) => {
              // remove the played card from opponent hand if still present
              const handWithoutPlayed = s.opponentHand.filter((c) => c.uniqueId !== card.uniqueId);
              const deck = [...s.opponentDeck];
              const hand = [...handWithoutPlayed];
              // draw up to 3 from deck
              for (let i = 0; i < 3 && deck.length; i++) hand.push(deck.pop()!);
              // discard up to 2 random cards from hand
              const disc: RuntimeCard[] = [];
              for (let i = 0; i < 2 && hand.length; i++) {
                const idx = Math.floor(Math.random() * hand.length);
                const [p] = hand.splice(idx, 1);
                if (p) disc.push(p);
              }
              return { ...s, opponentHand: hand, opponentDeck: deck, opponentDiscard: [...s.opponentDiscard, ...disc] } as GameState;
            });
            appendLog('Opponent discarded 2 random cards (New Trucks)');
          }, 40);
        }
        return;
      }

      if (card.name === "Slam!") {
        if (owner === 'player') {
          // Slam!: search your DECK and DISCARD for 1 bail and 1 trick, add both to hand (can pick from either)
          pickActivatorRef.current = card;
          setPickActivator(card);
          const bailPicked = await openPicker('both', 'bail', 'Slam! - Select a BAIL card from deck or discard to add');
          if (bailPicked) {
            setState((s) => ({ ...s, playerHand: [...s.playerHand, bailPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== bailPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== bailPicked.uniqueId) }));
            appendLog(`Added bail ${bailPicked.name} to hand (Slam!)`);
          } else {
            appendLog('Slam!: No bail selected from deck or discard');
          }
          const trickPicked = await openPicker('both', 'trick', 'Slam! - Select a TRICK card from deck or discard to add');
          pickActivatorRef.current = null;
          setPickActivator(null);
          if (trickPicked) {
            setState((s) => ({ ...s, playerHand: [...s.playerHand, trickPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== trickPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== trickPicked.uniqueId) }));
            appendLog(`Added trick ${trickPicked.name} to hand (Slam!)`);
          } else {
            appendLog('Slam!: No trick selected from deck or discard');
          }
        } else {
          // Opponent AI: attempt to fetch a bail and a trick from opponent deck/discard
          setTimeout(() => {
            setState((s) => {
              const nd = [...s.opponentDeck];
              let bail: RuntimeCard | undefined = undefined;
              let trick: RuntimeCard | undefined = undefined;
              const bailIdx = nd.findIndex((c) => c.type === 'bail');
              if (bailIdx !== -1) { bail = nd.splice(bailIdx, 1)[0]; }
              const trickIdx = nd.findIndex((c) => c.type === 'trick');
              if (trickIdx !== -1) { trick = nd.splice(trickIdx, 1)[0]; }
              // fallback to discard if missing
              let od = [...s.opponentDiscard];
              if (!bail) {
                const bIdx = od.findIndex((c) => c.type === 'bail');
                if (bIdx !== -1) { bail = od.splice(bIdx,1)[0]; }
              }
              if (!trick) {
                const tIdx = od.findIndex((c) => c.type === 'trick');
                if (tIdx !== -1) { trick = od.splice(tIdx,1)[0]; }
              }
              const handAdd: RuntimeCard[] = [];
              if (bail) handAdd.push(bail);
              if (trick) handAdd.push(trick);
              if (handAdd.length === 0) return s;
              return { ...s, opponentDeck: nd, opponentDiscard: od, opponentHand: [...s.opponentHand, ...handAdd] } as GameState;
            });
            appendLog('Opponent played Slam!: fetched up to a bail and a trick');
          }, 40);
        }
        return;
      }

      if (card.name === "Recharge") {
        if (owner === 'player') {
          const bailPicked = await openPicker('both', 'bail', 'Select a bail card to add');
          if (bailPicked) setState((s) => ({ ...s, playerHand: [...s.playerHand, bailPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== bailPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== bailPicked.uniqueId) }));
          const trickPicked = await openPicker('both', 'trick', 'Select a trick card to add');
          if (trickPicked) setState((s) => ({ ...s, playerHand: [...s.playerHand, trickPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== trickPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== trickPicked.uniqueId) }));
          appendLog('Played Recharge: fetched bail and trick');
        } else {
          setTimeout(() => opponentDraw(), 0);
        }
        return;
      }

      if (card.name === "Close Call") {
        if (owner === 'player') {
          drawCard();
          const c1 = drawCard(); const c2 = drawCard();
          appendLog(`Played Close Call: drew 2 cards: ${getCardName(c1)}, ${getCardName(c2)}`);
        } else {
          setTimeout(() => opponentDraw(), 0);
          setTimeout(() => opponentDraw(), 50);
        }
        return;
      }

      if (card.name === "Water Break") {
        if (owner === 'player') {
          // draw but reveal before adding to hand; allow swap with top card
          if (!state.playerDeck.length) {
            drawCard();
            appendLog('Played Water Break: deck empty, drew from deck');
            return;
          }
          // take top card (peek/draw)
          const deckBefore = [...state.playerDeck];
          const drawnCard = deckBefore[deckBefore.length - 1];
          // remove it from deck temporarily
          setState((s) => ({ ...s, playerDeck: s.playerDeck.slice(0, -1) } as GameState));
          appendLog('Played Water Break: revealed a card');
          const swap = await openCardReveal(drawnCard, 'Water Break - Reveal');
          // resolve swap
          if (swap === true) {
            setState((s) => {
              const deck = [...s.playerDeck];
              if (!deck.length) {
                // no top to swap with, just add drawn to hand
                return { ...s, playerHand: [...s.playerHand, drawnCard] } as GameState;
              }
              const top = deck.pop()!;
              return { ...s, playerHand: [...s.playerHand, top], playerDeck: [...deck, drawnCard] } as GameState;
            });
            appendLog('Swapped drawn card with deck top (Water Break)');
          } else {
            // keep drawn card
            setState((s) => ({ ...s, playerHand: [...s.playerHand, drawnCard] } as GameState));
            appendLog('Kept drawn card (Water Break)');
          }
        } else {
          setTimeout(() => opponentDraw(), 0);
        }
        return;
      }

      if (card.name === "I'm Done For The Day") {
        if (owner === 'player') {
          // Player discards 1 card from their hand (they choose)
          if (!state.playerHand.length) {
            appendLog("No cards in hand to discard");
            restoreToHand('player', card);
            return;
          }
          const picked = await openHandDiscardPicker(1, 'Choose 1 card from your hand to discard');
          if (!picked || !picked.length) {
            // player cancelled discard -> restore instant and do nothing
            appendLog("I'm Done For The Day: cancelled by player");
            restoreToHand('player', card);
            return;
          }
          // perform the discard
          const discardedCard = picked[0];
          setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== discardedCard.uniqueId), playerDiscard: [...s.playerDiscard, discardedCard] }));
          appendLog(`You discarded ${discardedCard.name}`);

          // Then allow the player to choose an opponent card face-down to discard (like Jonny Geiger)
          // If the player cancels this selection, revert the prior discard and restore the instant to hand
          setTimeout(async () => {
            try {
              if ((state.opponentHand ?? []).length === 0) {
                appendLog('Opponent has no cards to discard');
                // no opponent card to pick; keep the effect as-is (discard already happened)
                return;
              }
              const pickedId = await openOpponentFaceDownPicker('Select an opponent card to discard');
              if (pickedId === null) {
                // player explicitly cancelled opponent selection -> revert everything
                appendLog("I'm Done For The Day: cancelled during opponent selection");
                // restore the discarded card back to player's hand
                try {
                  setState((s) => ({ ...s, playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== discardedCard.uniqueId), playerHand: [...s.playerHand, discardedCard] } as GameState));
                } catch (e) {}
                // restore the instant card
                restoreToHand('player', card);
                return;
              }
              if (pickedId) {
                setState((s) => {
                  const hand = s.opponentHand.filter((c) => c.uniqueId !== pickedId);
                  const discarded = s.opponentHand.find((c) => c.uniqueId === pickedId) ?? null;
                  const newDiscard = discarded ? [...s.opponentDiscard, discarded] : [...s.opponentDiscard];
                  if (discarded) appendLog(`Opponent discarded ${discarded.name}`);
                  return { ...s, opponentHand: hand, opponentDiscard: newDiscard } as GameState;
                });
              } else {
                // fallback: random discard
                setState((s) => {
                  const hand = [...s.opponentHand];
                  if (!hand.length) return s;
                  const idx = Math.floor(Math.random() * hand.length);
                  const [picked] = hand.splice(idx, 1);
                  appendLog(`Opponent discarded ${picked.name}`);
                  return { ...s, opponentHand: hand, opponentDiscard: [...s.opponentDiscard, picked] } as GameState;
                });
              }
            } catch (e) { console.warn('openOpponentFaceDownPicker error', e); }
          }, 200);
        } else {
          // Opponent played it: opponent discards one of their own cards (random or chosen by AI), then player discards random
          setTimeout(() => {
            setState((s) => {
              const hand = [...s.opponentHand];
              if (!hand.length) return s;
              const idx = Math.floor(Math.random() * hand.length);
              const [picked] = hand.splice(idx, 1);
              return { ...s, opponentHand: hand, opponentDiscard: [...s.opponentDiscard, picked] } as GameState;
            });
            appendLog('Opponent discarded one of their cards');
          }, 50);

          // then player discards random
          setTimeout(() => {
            setState((s) => {
              const hand = [...s.playerHand];
              if (!hand.length) return s;
              const idx = Math.floor(Math.random() * hand.length);
              const [picked] = hand.splice(idx, 1);
              return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, picked] } as GameState;
            });
            appendLog('You discarded a random card');
          }, 260);
        }
        return;
      }

      if (card.name === "New Deck") {
        if (owner === 'player') {
          const picked = await openPicker('deck', 'any', 'Search your deck for 1 card', false);
          if (picked) {
            setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId) }));
            appendLog(`Found ${picked.name} with New Deck`);
          }
        } else {
          setTimeout(() => opponentDraw(), 0);
        }
        return;
      }

      if (card.name === "New Trucks") {
        // handled above earlier, kept for safety
        if (owner === 'player') {
          drawCard(); drawCard(); drawCard();
          // After drawing, require player to discard 2 cards (they choose which)
          try {
            let picked: RuntimeCard[] | null = null;
            while (true) {
              picked = await openHandDiscardPicker(2, 'New Trucks: Discard 2 cards');
              if (picked && picked.length === 2) break;
              await showCenterAlert('You must discard 2 cards after playing New Trucks.', 'Selection required');
            }
            moveToPlayerDiscard(picked);
            // remove from hand to keep state consistent
            setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => !picked.find((p) => p.uniqueId === c.uniqueId)) }));
            appendLog('New Trucks: You discarded 2 cards');
          } catch (e) { console.warn('New Trucks discard error', e);
            // fallback to random discard
            setTimeout(() => {
              setState((s) => {
                const hand = [...s.playerHand];
                const toDiscard: RuntimeCard[] = [];
                for (let i = 0; i < 2 && hand.length; i++) {
                  const idx = Math.floor(Math.random() * hand.length);
                  const [p] = hand.splice(idx, 1);
                  if (p) toDiscard.push(p);
                }
                return { ...s, playerHand: hand, playerDiscard: [...s.playerDiscard, ...toDiscard] } as GameState;
              });
              appendLog('New Trucks: Discard fallback executed');
            }, 120);
          }
        } else {
          setTimeout(() => opponentDraw(), 0);
          setTimeout(() => opponentDraw(), 50);
          setTimeout(() => opponentDraw(), 100);
          // opponent discards 2 random cards if possible
          setTimeout(() => {
            setState((s) => {
              const hand = [...s.opponentHand];
              const toDiscard: RuntimeCard[] = [];
              for (let i = 0; i < 2 && hand.length; i++) {
                const idx = Math.floor(Math.random() * hand.length);
                const [p] = hand.splice(idx, 1);
                if (p) toDiscard.push(p);
              }
              return { ...s, opponentHand: hand, opponentDiscard: [...s.opponentDiscard, ...toDiscard] } as GameState;
            });
            appendLog('Opponent discarded 2 random cards (New Trucks)');
          }, 300);
        }
        return;
      }

      if (card.name === "New Trick Unlocked") {
        if (owner === 'player') {
          const chooseTricks = await openConfirm('Choose effect:', 'New Trick Unlocked', '2 Tricks', '1 Obstacle + 1 Skater');
          if (chooseTricks) {
            const t1 = await openPicker('deck', 'trick', 'Select trick 1');
            if (t1) setState((s) => ({ ...s, playerHand: [...s.playerHand, t1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t1.uniqueId) }));
            const t2 = await openPicker('deck', 'trick', 'Select trick 2');
            if (t2) setState((s) => ({ ...s, playerHand: [...s.playerHand, t2], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t2.uniqueId) }));
          } else {
            // Restrict the pickers to obstacle and skater respectively so other card types won't appear
            const ob = await openPicker('deck', 'obstacle', 'Select an obstacle');
            if (ob) setState((s) => ({ ...s, playerHand: [...s.playerHand, ob], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== ob.uniqueId) }));
            const sk = await openPicker('deck', 'skater', 'Select a skater');
            if (sk && sk.type === 'skater') setState((s) => ({ ...s, playerHand: [...s.playerHand, sk], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== sk.uniqueId) }));
          }
        } else {
          setTimeout(() => opponentDraw(), 0);
        }
        return;
      }

      // Mid Life Crisis: return a skater KO'd by bail from your discard to the field with 5 bail and 10 trick points
      if (card.name === "Mid Life Crisis") {
        if (owner === 'player') {
          // ensure there's at least one eligible skater in player's discard knocked out by bail
          const hasEligible = state.playerDiscard.some((c) => c.type === 'skater' && ((c as any).currentBail ?? 0) >= 15);
          if (!hasEligible) {
            await showCenterAlert('No eligible skater in your discard was knocked out by bail', 'No effect');
            appendLog('Mid Life Crisis: no eligible skater in player discard');
            restoreToHand('player', card);
            return;
          }

          const picked = await openPicker('discard', 'skater', 'Select a knocked-out skater from your discard');
          if (picked) {
            if ((picked as any).currentBail >= 15) {
              setState((s) => {
                const newDisc = s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId);
                const sk = { ...(picked as any), currentBail: 5, currentPoints: 10 } as any;
                return { ...s, playerDiscard: newDisc, playerSkaters: [sk, ...(s.playerSkaters || [])] } as GameState;
              });
              appendLog(`Mid Life Crisis: Returned ${picked.name} to the field with 5 bail and 10 trick points`);
            } else {
              await showCenterAlert('Selected skater was not knocked out by bail', 'No effect');
              appendLog('Mid Life Crisis: selected skater not eligible');
              restoreToHand('player', card);
            }
          } else { appendLog('Mid Life Crisis: no skater selected'); restoreToHand('player', card); }
        } else {
          let found: RuntimeCard | null = null;
          setState((s) => {
            const idx = s.opponentDiscard.findIndex((c) => c.type === 'skater' && ((c as any).currentBail ?? 0) >= 15);
            if (idx !== -1) { found = s.opponentDiscard[idx]; const newDisc = [...s.opponentDiscard]; newDisc.splice(idx, 1); const sk = { ...(found as any), currentBail: 5, currentPoints: 10 } as any; return { ...s, opponentDiscard: newDisc, opponentSkaters: [sk, ...(s.opponentSkaters || [])] } as GameState; }
            return s;
          });
          if (found) appendLog(`Opponent Mid Life Crisis: returned ${found.name} to field`);
          else { appendLog('Opponent Mid Life Crisis: no eligible skater in discard'); restoreToHand('opponent', card); }
        }
        return;
      }

      // fallback: simple draw
      if (owner === 'player') drawCard(); else setTimeout(() => opponentDraw(), 0);
      appendLog(`Played ${card.name}: drew 1 card (${owner})`);
      return;
    }
  }

  const delay = (ms: number) => new Promise(async (res) => {
    // Only add the large pacing extra when running bot-vs-bot demonstrations.
    // For normal bot AI (singleplayer) keep timings fast so turns don't stall.
    const extra = (botVsBot ? 2000 : 0);
    const end = Date.now() + ms + extra;
    while (Date.now() < end) {
      const to = Math.min(200, Math.max(16, end - Date.now()));
      await new Promise((r) => setTimeout(r, to));
      if (pausedRef.current) {
        await new Promise<void>((resolve) => { pauseListenersRef.current.push(resolve); });
      }
    }
    res();
  });

  function openPicker(which: 'deck' | 'discard' | 'both', filterType: 'trick' | 'bail' | 'search' | 'obstacle' | 'skater' | 'any' = 'any', title?: string, allowUnsearchable: boolean = false, requireUnsearchable: boolean = false, grindOnly: boolean = false, requireSelection: boolean = false) {
  return new Promise<RuntimeCard | null>(async (resolve) => {
    // If bot mode is running, auto-select a card from deck/discard without showing the picker UI
    try {
      if (botRunningRef.current) {
        const matches = (c: RuntimeCard) => {
          try {
            if (filterType && filterType !== 'any' && c.type !== filterType) return false;
            const hasUn = String(c.effect || '').toUpperCase().includes('UNSEARCHABLE');
            if (requireUnsearchable && !hasUn) return false;
            if (!allowUnsearchable && hasUn) return false;
            const hayUp = (String(c.name || '') + ' ' + String(c.effect || '')).toUpperCase();
            const isGrind = isGrindText(hayUp);
            if (grindOnly && c.type === 'trick' && !isGrind) return false;
            if (pickShowNonGrind && c.type === 'trick' && isGrind) return false;
            // apply effect filter in bot mode too
            const eff = String(c.effect || '').trim();
            const effNorm = eff.toLowerCase();
            const isNoEffect = effNorm === '' || effNorm === 'vanilla' || effNorm === 'no effect' || effNorm === 'none' || effNorm === 'no-effect';
            if (pickEffectFilter === 'with' && isNoEffect) return false;
            if (pickEffectFilter === 'without' && !isNoEffect) return false;
            return true;
          } catch (e) { return false; }
        };

        // attempt to pick from deck/discard depending on 'which'
        let picked: RuntimeCard | null = null;
        const tryPickFrom = (from: 'deck' | 'discard') => {
          let found: RuntimeCard | null = null;
          setState((s) => {
            const copy: any = { ...s } as any;
            const pool = from === 'deck' ? [...s.playerDeck] : [...s.playerDiscard];
            const idx = pool.findIndex((c: RuntimeCard) => matches(c));
            if (idx !== -1) {
              found = pool.splice(idx, 1)[0];
              if (from === 'deck') copy.playerDeck = pool; else copy.playerDiscard = pool;
              return copy as GameState;
            }
            return s;
          });
          return found;
        };

        if (which === 'deck') picked = tryPickFrom('deck');
        else if (which === 'discard') picked = tryPickFrom('discard');
        else {
          picked = tryPickFrom('deck');
          if (!picked) picked = tryPickFrom('discard');
        }

        // small pacing to mimic decision-making
        await new Promise((r) => setTimeout(r, Math.max(60, Math.floor(aiMoveDelay / 6))));
        resolve(picked);
        return;
      }
    } catch (e) { console.warn('auto-picker error', e); }

    // Fallback: interactive picker
  pickerResolveRef.current = resolve;
  setPickActivator(pickActivatorRef.current || null);
  // If the picker was opened programmatically with a pickActivator, preserve activator filters.
  // Otherwise, reset filters to defaults and apply the requested filterType so the UI shows the relevant cards.
  try {
    if (!pickActivatorRef.current) {
      clearPickFilters();
      try { setPickEffectFilter('any'); } catch (e) {}
      try { setPickSelectedSkaterStyles([]); } catch (e) {}
      try { setPickShowUnsearchable(false); } catch (e) {}
      try { setPickShowGrindOnly(false); } catch (e) {}
      try { setPickShowNonGrind(false); } catch (e) {}
      try { setPickSelectedFlips([]); } catch (e) {}
      try { setPickSelectedPoints([]); } catch (e) {}
    }
    // Apply explicit filterType if provided so the UI only shows the requested card types.
    if (filterType && filterType !== 'any') {
      try { setPickSelectedTypes([filterType]); } catch (e) {}
    } else {
      try { setPickSelectedTypes([]); } catch (e) {}
    }
  } catch (e) {}
  setPickModal({ open: true, which, filterType, title, allowUnsearchable, requireUnsearchable, grindOnly, requireSelection });
  // No auto-resolve watchdog for pick modal - user must make a selection or explicitly cancel. This avoids premature closure of pickers.
  });
}

  function openChooser(title?: string) {
    return new Promise<{ skaterId: string | null; obstacleId: string | null } | null>((resolve) => {
      chooserResolveRef.current = resolve;
      setChooserSelection({ skaterId: null, obstacleId: null });
      setChooserModal({ open: true, title });
    });
  }

  function openSkaterTarget(owner: 'player' | 'opponent', title?: string, exclude?: string[], pro: boolean = false) {
    return new Promise<string | null>((resolve) => {
      // Auto-resolve for AI opponent in single-player mode to avoid showing a modal
      try {
        const isAIOpponentActing = !multiplayerActive && state.currentPlayer === 'opponent';
        if (isAIOpponentActing) {
          const excludes = new Set<string>(exclude ?? []);
          let pool = owner === 'player' ? state.playerSkaters : state.opponentSkaters;
          if (pro) pool = pool.filter((s: any) => s.isPro);
          pool = pool.filter((s: any) => !excludes.has(s.uniqueId));
          if (pool.length) {
            const pick = pool[Math.floor(Math.random() * pool.length)].uniqueId;
            // small delay to mimic bot thinking time
            setTimeout(() => resolve(pick), botDelay(450));
            return;
          }
          setTimeout(() => resolve(null), 0);
          return;
        }
      } catch (e) { console.warn('openSkaterTarget auto-select error', e); }

      skaterTargetResolveRef.current = resolve;
      setSkaterTargetSelection(null);
      // allow player to switch to their own skaters when owner requested is 'opponent' and player has skaters
      const allowYourChoice = owner === 'opponent' && state.playerSkaters.length > 0;
      setSkaterTargetModal({ open: true, owner, title, exclude: exclude ?? [], pro, allowYourChoice, viewOwner: allowYourChoice ? 'opponent' : owner });
    });
  }

  // helper used both by the instant prompt and instant modal UI to determine if a given card is playable as an instant
  function cardPlayableInInstant(card: RuntimeCard, forOwnerPerforming: 'player' | 'opponent') {
    const nameUpper = String(card.name).toUpperCase();
    // Session Ender is only valid at the specific start-of-line instant window when an opponent begins their trick line
    if (nameUpper === 'SESSION ENDER') {
      return forOwnerPerforming === 'opponent' && !!(state as any).__sessionEnderWindow;
    }
    if (nameUpper === 'PEBBLE') {
      // Pebble is only playable as an instant at the start-of-line instant window
      return forOwnerPerforming === 'opponent' && (pebbleWindowRef.current || !!(state as any).__pebbleWindow);
    }
    // Only specific named cards are playable as instants
    const instantNames = new Set([
      'YOU WERE IN MY WAY',
      'PEBBLE',
      'SACKED',
      'CHIPPED BOARD',
      'BROKEN AXEL',
      'BAIL SHIELD',
      'BOARD!',
      'QUICK BANDAGE',
      'ANKLE ROLL',
      // 'SESSION ENDER' intentionally handled above
      'SLEDGE HAMMER',
    ]);
    if (instantNames.has(nameUpper)) {
      // Explicitly exclude Hospital Trip from instant eligibility (only playable on its owner's turn)
      if (nameUpper === 'HOSPITAL TRIP') return false;
      // Special-case: Broken Axel is usable only at the very start of the opponent's trick line (session ender window)
      if (nameUpper === 'BROKEN AXEL') {
        // Offer Broken Axel only when the opponent is beginning their trick line (session ender window) and a trick line exists
        try {
          const sessionWindow = !!(state as any).__sessionEnderWindow;
          const hasLine = Array.isArray(state.trickLine) && state.trickLine.length > 0;
          return forOwnerPerforming === 'opponent' && sessionWindow && hasLine;
        } catch (e) {
          return false;
        }
      }
      // Special-case: Chipped Board should only be playable at the specific start-of-line instant window
      if (nameUpper === 'CHIPPED BOARD') {
        return forOwnerPerforming === 'opponent' && !!(state as any).__sessionEnderWindow;
      }
      // Special-case: Sacked should be offered as an interrupt at the start of the opponent's line (like Chipped Board)
      if (nameUpper === 'SACKED') {
        // Allow Sacked only at the start-of-line instant window, the pebble window, or while a coin flip modal is active
        return forOwnerPerforming === 'opponent' && (!!(state as any).__sessionEnderWindow || pebbleWindowRef.current || coinModal.open);
      }
      // Special-case: Bail Shield should only be offered as an interrupt when a bail is actively about to be inflicted to your skater(s)
      if (nameUpper === 'BAIL SHIELD') {
        return forOwnerPerforming === 'opponent' && !!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player');
      }
      // Special-case: Quick Bandage should only be offered as an interrupt when a bail is actively about to be inflicted to one of your skaters
      if (nameUpper === 'QUICK BANDAGE') {
        return forOwnerPerforming === 'opponent' && !!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player');
      }
          // Special-case: Ankle Roll should only be offered as an interrupt when a bail of 3+ is actively about to be inflicted to one of your skaters
      if (nameUpper === 'ANKLE ROLL') {
        return !!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player' && (bailContextRef.current.amount ?? 0) >= 3);
      }
      // Special-case: Board! should only be playable when a bail is actively about to be applied to the player (incoming bail context)
      if (nameUpper === 'BOARD!') {
        // Only allow Board! as an instant when the opponent is performing and the current bail context indicates an incoming bail to the player
        return forOwnerPerforming === 'opponent' && !!(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player');
      }
      // For other bails, ensure there's a valid target or trick line when required
      if (card.type === 'bail') {
        // Special-case: Sledge Hammer targets obstacles, allow playable when obstacles exist
        if (nameUpper === 'SLEDGE HAMMER') {
          if (forOwnerPerforming === 'opponent') {
            // player would play Sledge Hammer against opponent performing: require opponent obstacles
            return state.opponentObstacles.length > 0;
          } else {
            // opponent would play Sledge Hammer against player performing: require player obstacles
            return state.playerObstacles.length > 0;
          }
        }
        if (forOwnerPerforming === 'opponent') {
          return state.opponentSkaters.length > 0 || state.trickLine.length > 0;
        } else {
          return state.playerSkaters.length > 0 || state.trickLine.length > 0;
        }
      }
      // search-type instants (if any) are allowed by name
      return true;
    }
    return false;
  }

  async function openInstantPrompt(ownerPerforming: 'player' | 'opponent', contextCard: RuntimeCard | null = null, contextMessage?: string) {
    // Only prompt if the opposing player has an instant in hand that is actually playable.
    // We'll evaluate per-card playability so cards like Chipped Board (which target the trick line)
    // can be offered even if there are no skaters on the board.

    let playable = false;
    if (ownerPerforming === 'opponent') {
      // opponent performing: check player's hand for playable instants
      playable = state.playerHand.some((c) => cardPlayableInInstant(c, 'opponent'));
    } else {
      // player performing: check opponent's hand for playable instants
      playable = state.opponentHand.some((c) => cardPlayableInInstant(c, 'player'));
    }

    if (!playable) return false;

    // Determine context: prefer explicit contextCard, otherwise use lastInstantRef or a generic message
    try {
      if (!contextCard && lastInstantRef.current) contextCard = lastInstantRef.current.card;
    } catch (e) {}

    const ctxTitle = contextCard ? `Triggered by ${contextCard.name}` : (contextMessage ? 'Instant Opportunity' : (ownerPerforming === 'opponent' ? "Opponent's line" : "Your line"));
    const ctxMsg = contextMessage ?? (contextCard ? String(contextCard.effect || '') : (ownerPerforming === 'opponent' ? 'Opponent is performing a line — you may play an instant.' : 'Your opponent is performing a line �� play an instant if you wish.'));

    // context will be shown inline inside the instant modal (instantModal.contextCard/contextMessage)

    // If bot-vs-bot, have the relevant bot play an instant automatically without prompting the user
    if (botVsBot) {
      try {
        if (ownerPerforming === 'player') {
          // player is performing, so allow player bot to play from playerHand
          const instants = state.playerHand.filter((c) => cardPlayableInInstant(c, 'opponent')).filter((c) => !(state.usedCardNamesThisTurn || []).map(n => String(n).toUpperCase()).includes(String(c.name).toUpperCase()));
          if (!instants.length) return false;
          const priorityNames = ['SESSION ENDER', 'SLEDGE HAMMER', 'CHIPPED BOARD', 'BROKEN AXEL'];
          let pick: RuntimeCard | undefined = instants.find((c) => priorityNames.includes(String(c.name).toUpperCase()));
          if (!pick) pick = instants.find((c) => c.type === 'bail') || instants[0];
          if (pick) {
            setState((s) => ({ ...s, playerHand: s.playerHand.filter((x) => x.uniqueId !== pick!.uniqueId) } as GameState));
            await delay(botDelay(80));
            await enqueueEffect(() => executeInstant(pick!, 'player'), { bypassInstantPause: true });
            return true;
          }
        } else {
          // opponent is performing, so allow opponent bot to play from opponentHand
          const instants = state.opponentHand.filter((c) => cardPlayableInInstant(c, 'player')).filter((c) => !(state.usedCardNamesThisTurn || []).map(n => String(n).toUpperCase()).includes(String(c.name).toUpperCase()));
          if (!instants.length) return false;
          const priorityNames = ['SESSION ENDER', 'SLEDGE HAMMER', 'CHIPPED BOARD', 'BROKEN AXEL'];
          let pick: RuntimeCard | undefined = instants.find((c) => priorityNames.includes(String(c.name).toUpperCase()));
          if (!pick) pick = instants.find((c) => c.type === 'bail') || instants[0];
          if (pick) {
            setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((x) => x.uniqueId !== pick!.uniqueId) } as GameState));
            await delay(botDelay(80));
            await enqueueEffect(() => executeInstant(pick!, 'opponent'), { bypassInstantPause: true });
            return true;
          }
        }
      } catch (e) { console.warn('Bot-vs-bot instant error', e); return false; }
    }

    // If singleplayer (no multiplayer) and the opponent is AI, auto-resolve and let the bot play an instant
    if (ownerPerforming === 'player' && !multiplayerActive) {
      try {
        let instants = state.opponentHand.filter((c) => cardPlayableInInstant(c, 'player'));
        // prevent immediate replay of the same named instant
        instants = instants.filter((c) => !(state.usedCardNamesThisTurn || []).map(n => String(n).toUpperCase()).includes(String(c.name).toUpperCase()));
        if (!instants.length) return false;
        // Heuristic: prefer game-ending or disruptive instants, then highest-damage bails, then any instant
        const priorityNames = ['SESSION ENDER', 'SLEDGE HAMMER', 'CHIPPED BOARD', 'BROKEN AXEL'];
        let pick: RuntimeCard | undefined = instants.find((c) => priorityNames.includes(String(c.name).toUpperCase()));
        if (!pick) {
          const bails = instants.filter((c) => c.type === 'bail').sort((a, b) => ((b as any).bailDamage || 0) - ((a as any).bailDamage || 0));
          if (bails.length) pick = bails[0];
        }
        if (!pick) pick = instants[0];
        if (pick) {
          // remove from opponent hand immediately and execute as opponent
          setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((x) => x.uniqueId !== pick!.uniqueId) } as GameState));
          // small delay to allow UI to update and match timing, then resolve
          try {
            await delay(80);
            await enqueueEffect(() => executeInstant(pick!, 'opponent'), { bypassInstantPause: true });
            return true;
          } catch (e) {
            console.warn('Bot instant execution error', e);
            return false;
          }
        }
      } catch (e) {
        console.warn('Bot instant prompt error', e);
        return false;
      }
    }

    // For interactive prompts, pause the game loop/animations so nothing proceeds until the instant window resolves.
    return await new Promise<boolean>((resolve) => {
      // fallback timer to auto-close the instant modal if it gets stuck (prevents freezes)
      let autoTimer: any = null;
      // set a resolver that will unpause when called
      instantResolveRef.current = (played: boolean) => {
        try { if (autoTimer) { window.clearTimeout(autoTimer); autoTimer = null; } } catch(e) {}
        try {
          resolve(played);
        } catch (e) {}
        try {
          // ensure UI closed and unpause the game afterwards
          setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined });
        } catch (e) {}
        try {
          pausedByInstantRef.current = false;
              try { setAwaitingInstantInput(false); } catch (e) {}
        } catch (e) {}
        // clear reference
        instantResolveRef.current = null;
      };
      // Decide whether to auto-pause the game while showing the instant modal.
  // For bail-related prompts we SHOULD pause so the player can complete nested pickers (prevents premature continuation)
  const isBailContext = (contextMessage && String(contextMessage).toLowerCase().includes('bail'))
    || (contextCard && contextCard.type === 'bail')
    || (bailContextRef.current != null)
    || (lastInstantRef.current && lastInstantRef.current.card && lastInstantRef.current.card.type === 'bail');
  try {
    // Pause the game when opponent is performing OR when it's a bail-related instant so player can interact
    if (ownerPerforming === 'opponent' || isBailContext) {
      pausedByInstantRef.current = true;
      try { setAwaitingInstantInput(true); } catch (e) {}
    }
  } catch (e) {}
  setInstantModal({ open: true, ownerPerforming, contextCard, contextMessage: ctxMsg });
      // auto-close after 3s if the modal is still open (treat as Pass) -- but DO NOT auto-pass when player is being prompted during opponent's line
      try {
        // Do not auto-pass when player is being prompted during an opponent's action (bail or start-of-line),
        // otherwise we might prematurely resume the opponent's sequence before nested pickers are completed.
        if (!(ownerPerforming === 'player' && isBailContext) && ownerPerforming !== 'opponent') {
          autoTimer = window.setTimeout(() => {
            try {
              if (instantResolveRef.current) instantResolveRef.current(false);
            } catch (e) {
              try { setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined }); } catch (e) {}
              try { pausedByInstantRef.current = false; try { setAwaitingInstantInput(false); } catch (e) {} } catch (e) {}
              instantResolveRef.current = null;
            }
          }, 3000);
        }
      } catch (e) {}
    });
  }

  // roll a six-sided die with a small modal animation
  function rollDie() {
    return new Promise<number>((resolve) => {
      const result = Math.floor(Math.random() * 6) + 1;
      diceResolveRef.current = resolve;
      setDiceModal({ open: true, result });
      // auto-close after animation (longer in bot mode)
      setTimeout(() => {
        setDiceModal({ open: false, result });
        if (diceResolveRef.current) {
          diceResolveRef.current(result);
          diceResolveRef.current = null;
        }
      }, botDelay(900));
    });
  }

  // flip a coin with modal display
  function coinFlip() {
    return new Promise<boolean>((resolve) => {
      const result = Math.random() < 0.5; // true = heads, false = tails
      coinResolveRef.current = resolve;
      // play coin sfx
      try { playSfx('coin'); } catch {}
      setCoinModal({ open: true, result });
          // close modal after the flip duration; if using large modal (board flip), hold the final face for 1s longer so player can see result
      const extraHold = coinModalLarge ? 1000 : 0;
      setTimeout(() => {
        setCoinModal({ open: false, result });
        if (coinResolveRef.current) {
          coinResolveRef.current(result);
          coinResolveRef.current = null;
        }
      }, botDelay(COIN_FLIP_DURATION_MS + extraHold));
    });
  }

  // let the player pick one card from the opponent's hand shown face-down in random order
  function openOpponentFaceDownPicker(title?: string) {
    return new Promise<string | null>((resolve) => {
      // create a randomized order of uniqueIds to present face-down
      const order = [...state.opponentHand.map((c) => c.uniqueId)];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      opponentHandPickerResolveRef.current = resolve;
      setOpponentHandPickOrder(order);
      setOpponentHandPickModal({ open: true, title, order });
    });
  }

  // show a centered card reveal modal and ask yes/no (returns true for swap, false for keep, null if cancelled)
  function openCardReveal(card: RuntimeCard, title?: string) {
    return new Promise<boolean | null>((resolve) => {
      cardRevealResolveRef.current = resolve;
      setCardRevealModal({ open: true, card, title });
    });
  }

  function applyBailToSkaterById(owner: 'player' | 'opponent', uniqueId: string, amount: number) {
    // find index in current state's array
    const idx = owner === 'player' ? state.playerSkaters.findIndex((s) => s.uniqueId === uniqueId) : state.opponentSkaters.findIndex((s) => s.uniqueId === uniqueId);
    if (idx === -1) return Promise.resolve();
    // enqueue the bail application so multiple bail effects trigger one at a time
    try {
      bailQueueRef.current = bailQueueRef.current.then(async () => {
        try {
          await applyBailToSkater(owner, idx, amount);
        } catch (e) {
          console.warn('applyBailToSkater queued error', e);
        }
        // small delay between sequential bail hits to allow UI and interrupts to display clearly
        await new Promise((res) => setTimeout(res, 80));
      }).catch((e) => { console.warn('bailQueue chain error', e); });
    } catch (e) {
      // fallback: call directly
      try { applyBailToSkater(owner, idx, amount); } catch (err) { console.warn('applyBailToSkater direct call failed', err); }
    }
    return bailQueueRef.current;
  }

  async function activateObstacle(uniqueId: string) {
    const obs = state.playerObstacles.find((o) => o.uniqueId === uniqueId);
    if (!obs) return;
    // Allow Small Ledge to be armed multiple times; do not block by usedObstaclesThisTurn
    if (obs.name !== 'Small Ledge' && state.usedObstaclesThisTurn.includes(uniqueId)) return appendLog(`${obs.name} already used this turn`);
    await applyObstacleEffect(obs);
  }

  // Activate all your obstacles sequentially (respects per-turn usage flags)
  async function activateAllObstacles() {
    if (state.currentPlayer !== 'player') {
      try { await showCenterAlert('You can only activate obstacles on your turn', 'Cannot Activate'); } catch(e) {}
      return;
    }
    const available = state.playerObstacles.filter((o) => o && (o.name === 'Small Ledge' || !state.usedObstaclesThisTurn.includes(o.uniqueId)));
    if (!available.length) {
      try { await showCenterAlert('No available obstacles to activate', 'Nothing to Activate'); } catch(e) {}
      appendLog('Activate All Obstacles: none available');
      return;
    }
    appendLog(`Activating ${available.length} obstacle${available.length>1?'s':''} sequentially`);
    for (const ob of available) {
      try {
        // apply each effect and wait for resolution before moving on
        await applyObstacleEffect(ob);
        // small breathing room to allow UI updates
        await new Promise((r) => setTimeout(r, 100));
      } catch (e) {
        console.warn('activateAllObstacles error', e);
      }
    }
    appendLog('Finished activating obstacles');
  }

  async function applyObstacleEffect(ob: RuntimeCard) {
    // when activated via activateObstacle, owner is the player
    const owner: 'player' | 'opponent' = 'player';
    // helper to resolve pick modal selection
    function selectPickCardHandler(card: RuntimeCard | null, source: 'deck' | 'discard' | null) {
      if (!pickerResolveRef.current) return;
      // remove card from source and resolve
      if (card && source) {
        setState((s) => {
          if (source === 'deck') {
            // when searching deck, shuffle remaining cards after removing the picked card
            const remaining = s.playerDeck.filter((c) => c.uniqueId !== card.uniqueId);
            return { ...s, playerDeck: shuffle(remaining) } as GameState;
          }
          return { ...s, playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== card.uniqueId) } as GameState;
        });
      }
      try { if (pickerTimeoutRef.current) { window.clearTimeout(pickerTimeoutRef.current); pickerTimeoutRef.current = null; } } catch(e) {}
  const r = pickerResolveRef.current;
  pickerResolveRef.current = null;
  r(card);
  setPickModal({ open: false, which: null });
    }


    const name = ob.name;
    const uniqueId = ob.uniqueId;
    const markUsed = () => {
      try { setState((s) => ({ ...s, usedObstaclesThisTurn: [...s.usedObstaclesThisTurn, uniqueId] } as any)); } catch (e) {}
      try { appendLog(`Activated ${ob.name}`); } catch (e) {}
    };
    const pullFromDeckOrDiscard = async (type: string, grindOnly: boolean = false) => {
      const t: any = (['trick','bail','search','obstacle'].includes(type) ? type : 'any');
      // mark activator
      pickActivatorRef.current = ob;
      setPickActivator(ob);
      const title = type === 'any' ? 'Choose Any 1 Card' : `Select a ${type}`;
      const picked = await openPicker('both', t, title, false, false, grindOnly);
      pickActivatorRef.current = null;
      setPickActivator(null);
      if (picked) {
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] }));
        appendLog(`${ob.name} effect: Fetched ${picked.name} from deck/discard to hand`);
        await delay(120);
        try { markUsed(); } catch (e) {}
        return true;
      }
      appendLog(`${ob.name} effect: No ${type} selected from deck or discard`);
      await delay(80);
      return false;
    };

    // Perform effects sequentially, awaiting between steps so multi-effect obstacles run in order
    if (name === 'Flatground') {
      // add 1 card from deck to hand (deck search) - cannot fetch UNSEARCHABLE
      const picked = await openPicker('deck', 'any', 'Select a card from deck to add to hand', false);
      if (picked) {
        setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] }));
        appendLog(`${ob.name} effect: Fetched ${picked.name} from deck to hand`);
        try { markUsed(); } catch (e) {}
      } else appendLog(`${ob.name} effect: No card selected`);
      return;
    }

    if (name === 'Mega Ramp') {
      // Mega Ramp: X4 multiplier (text) and once per turn: search your deck OR discard for 1 card and add it to your hand
      try {
        pickActivatorRef.current = ob;
        setPickActivator(ob);
        const picked = await openPicker('both', 'any', 'Mega Ramp — Select 1 card from DECK or DISCARD to add to your hand', false);
        pickActivatorRef.current = null;
        setPickActivator(null);
        if (picked) {
          setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
          appendLog(`${name} effect: Fetched ${picked.name} from deck/discard to hand`);
          try { markUsed(); } catch (e) {}
        } else {
          appendLog(`${name} effect: No card selected`);
        }
      } catch (e) { console.warn('Mega Ramp pick error', e); }
      return;
    }

    if (name === 'Vert' || name === 'Hubba') {
      // Vert/Hubba: simply draw 1 card (no return from discard)
      try {
        const d = drawCard();
        appendLog(`${name} effect: Drew 1 card${d ? `: ${getCardName(d)}` : ''}`);
        try { markUsed(); } catch (e) {}
        await delay(120);
      } catch (e) { console.warn(`${name} effect error`, e); }
      return;
    }

    if (name === 'Mini Ramp') {
      // Once per turn: add 2 TRICKS from Deck or Discard to hand
      try {
        const t1 = await openPicker('both', 'trick', 'Mini Ramp — Select trick 1 from deck or discard');
        if (t1) setState((s) => ({ ...s, playerHand: [...s.playerHand, t1], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t1.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t1.uniqueId) } as GameState));
        const t2 = await openPicker('both', 'trick', 'Mini Ramp — Select trick 2 from deck or discard');
        if (t2) setState((s) => ({ ...s, playerHand: [...s.playerHand, t2], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== t2.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== t2.uniqueId) } as GameState));
        if (t1 || t2) try { markUsed(); } catch (e) {}
      } catch (e) { console.warn('Mini Ramp pick error', e); }
      return;
    }

    if (name === 'Flat on a Vert Ramp' || name === 'Flatground on a Vert Ramp') {
      try {
        const d = drawCard();
        appendLog(`${name} effect: Drew 1 card: ${getCardName(d)}`);
        try {
          for (let i = 0; i < 5; i++) {
            const pick = await openPicker('discard', 'any', `Flat on a Vert Ramp — Select a card from your DISCARD to RETURN to your DECK (Cancel to stop)`, false);
            if (!pick) break;
            setState((s) => {
          const newDisc = s.playerDiscard.filter((c) => c.uniqueId !== pick.uniqueId);
          const already = s.playerDeck.some((c) => c.uniqueId === pick.uniqueId);
          const newDeck = already ? s.playerDeck : shuffle([...(s.playerDeck || []), pick]);
          return { ...s, playerDiscard: newDisc, playerDeck: newDeck } as GameState;
        });
            appendLog(`Flat on a Vert Ramp: Returned ${pick.name} from discard and shuffled into deck`);
          }
        } catch (e) { console.warn('Flat on a Vert Ramp picker error', e); }
        try { markUsed(); } catch (e) {}
      } catch (e) { console.warn('Flat on a Vert Ramp effect error', e); }
      return;
    }

    if (name === 'Flatbar') {
      // Flatbar should only allow selecting grind tricks
      const ok = await pullFromDeckOrDiscard('trick', true);
      if (ok) try { markUsed(); } catch (e) {}
      return;
    }

    if (name === 'Kicker') {
      // Kicker: allow selecting any TRICK from deck or discard (but not UNSEARCHABLE ones)
      const okk = await pullFromDeckOrDiscard('trick', false);
      if (okk) try { markUsed(); } catch (e) {}
      return;
    }

    if (name === 'The Hip') {
      if (owner === 'player') {
        try {
          const prevTypes = pickSelectedTypes.slice();
          // Mark a pick activator so openPicker preserves our programmatic filters immediately
          try { pickActivatorRef.current = ob; setPickActivator(ob); } catch (e) {}
          try { setPickSelectedTypes(['bail','search']); } catch (e) {}
          const picked = await openPicker('both', 'any', 'The Hip — Select 1 BAIL or SEARCH card', false);
          // clear activator and restore previous filters
          try { pickActivatorRef.current = null; setPickActivator(null); } catch (e) {}
          try { setPickSelectedTypes(prevTypes); } catch (e) {}
          if (picked) {
            if (picked.type === 'bail' || picked.type === 'search') {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand`);
              try { markUsed(); } catch (e) {}
            } else {
              appendLog(`${name} effect: Selected card was not bail or search`);
            }
          } else appendLog(`${name} effect: No card selected`);
        } catch (e) { console.warn('The Hip pick error', e); }
      } else {
        let ok = pickCardFromOpponentDeckOrDiscard('bail');
        if (!ok) ok = pickCardFromOpponentDeckOrDiscard('search');
        if (!ok) appendLog(`${name} (opponent) effect: No bail or search available`);
      }
      return;
    }

    if (name === 'Small Ledge') {
      // Arm the Small Ledge: when activated, it registers to trigger whenever 3+ tricks land on it
      try {
        setState((s) => {
          const armed = (s as any).__armedObstacles || [];
          if (!armed.includes(uniqueId)) return { ...s, __armedObstacles: [...armed, uniqueId] } as GameState;
          return s;
        });
        appendLog(`${name} armed: will trigger when 3+ tricks land on it`);
      } catch (e) {
        console.warn('Small Ledge arm error', e);
      }
      return;
    }

    if (name === '12 Stair with a Rail') {
      // Once per turn: add 1 card from Deck or Discard to hand
      try {
        pickActivatorRef.current = ob;
        setPickActivator(ob);
        const picked = await openPicker('both', 'any', '12 Stair with a Rail — Select any card from deck or discard');
        pickActivatorRef.current = null;
        setPickActivator(null);
        if (picked) {
          setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
          appendLog(`${name} effect: Fetched ${picked.name} from deck/discard to hand`);
          try { markUsed(); } catch (e) {}
        } else {
          appendLog(`${name} effect: No card selected`);
        }
      } catch (e) {
        console.warn('12 Stair pick error', e);
      }
      return;
    }

    if (name === 'Jenky Street Spot') {
      if (!state.opponentSkaters.length) {
        await showCenterAlert('No Opponent Skaters to Target', 'No target');
        appendLog(`${name} effect: No Opponent Skater to Target`);
        await delay(80);
      } else {
        const target = await openSkaterTarget('opponent', `Select Opponent Skater to Take 3 Bail`);
        if (target) {
          if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 3);
          else applyBailToSkaterById('opponent', target, 3);
          appendLog(`${name} effect: Applied 3 Bail to Selected Opponent Skater`);
          try { markUsed(); } catch (e) {}
        } else {
          appendLog(`${name} effect: No target selected`);
        }
        await delay(120);
      }
      return;
    }

    if (name === 'Flatground on a Vert Ramp') {
      if (owner === 'player') {
        if (!state.playerSkaters.length) {
          appendLog(`${name} effect: No your skater to remove bail from`);
          await delay(80);
        } else {
          const skWithBail = state.playerSkaters.some((sk) => (sk.currentBail ?? 0) > 0);
          if (!skWithBail) {
            // popup to inform player
            await showCenterAlert('No skater has bail points to remove', 'No effect');
            appendLog(`${name} effect: No skater had bail to remove`);
            await delay(80);
          } else {
            const target = await openSkaterTarget('player', 'Select one of your skaters to remove 1 bail point');
            if (target) {
              setState((s) => {
                const ps = [...s.playerSkaters];
                const idx = ps.findIndex((p) => p.uniqueId === target);
                if (idx !== -1) {
                  const copy: any = { ...ps[idx] };
                  copy.currentBail = Math.max(0, (copy.currentBail ?? 0) - 1);
                  ps[idx] = copy;
                }
                return { ...s, playerSkaters: ps } as GameState;
              });
              appendLog(`${name} effect: Removed 1 bail from selected skater`);
              await delay(120);
            } else {
              appendLog(`${name} effect: No skater selected`);
              await delay(80);
            }
          }
        }
        // then draw 1 card
        drawCard();
        appendLog(`${name} effect: Drew 1 card`);
        try { markUsed(); } catch (e) {}
        await delay(120);
        return;
      } else {
        // opponent: remove bail from their first skater if exists, then draw
        setState((s) => {
          const ps = [...s.opponentSkaters];
          if (ps.length) {
            const sk = { ...(ps[0] as any) };
            sk.currentBail = Math.max(0, (sk.currentBail ?? 0) - 1);
            ps[0] = sk;
            appendLog(`${name} (opponent) effect: Removed 1 bail from ${sk.name}`);
          }
          return { ...s, opponentSkaters: ps } as GameState;
        });
        opponentDraw();
      }
      return;
    }

    if (name === 'El Toro') {
      const ok = await pullFromDeckOrDiscard('any');
      if (ok) try { markUsed(); } catch (e) {}
      return;
    }

    if (name === 'Love Park') {
      // retrieve bail and trick from deck OR discard (player chooses)
      let anyPicked = false;
      const bailPicked = await openPicker('both', 'bail', 'Love Park — Select 1 bail from deck or discard');
      if (bailPicked) {
        anyPicked = true;
        setState((s) => ({ ...s, playerHand: [...s.playerHand, bailPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== bailPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== bailPicked.uniqueId) } as GameState));
        appendLog(`${name} effect: Retrieved ${bailPicked.name} from deck/discard to hand`);
        await delay(120);
      } else {
        appendLog(`${name} effect: No bail selected`);
        await delay(80);
      }
      const trickPicked = await openPicker('both', 'trick', 'Love Park — Select 1 trick from deck or discard');
      if (trickPicked) {
        anyPicked = true;
        setState((s) => ({ ...s, playerHand: [...s.playerHand, trickPicked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== trickPicked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== trickPicked.uniqueId) } as GameState));
        appendLog(`${name} effect: Retrieved ${trickPicked.name} from deck/discard to hand`);
        await delay(120);
      } else {
        appendLog(`${name} effect: No trick selected`);
        await delay(80);
      }
      if (anyPicked) try { markUsed(); } catch (e) {}
      return;
    }

    if (name === 'FDR Park') {
      setState((s) => ({ ...s, __fdrExtraFlip: true } as any));
      appendLog(`${name} effect: Next trick this turn gains +1 flip`);
      try { markUsed(); } catch (e) {}
      await delay(80);
      return;
    }


    if (name === 'The Lyon 25') {
      // New effect: X3 multiplier (set in card text) and add +1 point after multipliers for every trick landed on this obstacle
      // We'll mark the obstacle as used for the turn but the actual scoring effect is applied during finalization when usedObstacle is present
      try { markUsed(); } catch (e) {}
      appendLog(`${name} effect armed: will add +1 post-multiplier point per landed trick on this obstacle`);
      await delay(80);
      return;
    }

    appendLog(`${ob.name} has no defined effect`);
    await delay(80);
  }

  // Opponent-specific obstacle activation helper (simplified, non-interactive)
  async function applyOpponentObstacleEffect(ob: RuntimeCard) {
    const name = ob.name;
    const pullOpponent = (type: string, allowUnsearchable: boolean = false) => {
      let found: RuntimeCard | null = null;
      setState((s) => {
        const deck = [...s.opponentDeck];
        const idx = deck.findIndex((c) => (type === 'any' || c.type === type) && (allowUnsearchable || !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE')));
        if (idx !== -1) {
          found = deck.splice(idx, 1)[0];
          return { ...s, opponentDeck: deck, opponentHand: [...s.opponentHand, found] } as GameState;
        }
        const discard = [...s.opponentDiscard];
        const dIdx = discard.findIndex((c) => (type === 'any' || c.type === type) && (allowUnsearchable || !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE')));
        if (dIdx !== -1) {
          found = discard.splice(dIdx, 1)[0];
          return { ...s, opponentDiscard: discard, opponentHand: [...s.opponentHand, found] } as GameState;
        }
        return s;
      });
      if (found) appendLog(`${name} (opponent) effect: Fetched ${found.name} to opponent hand`);
      return !!found;
    };

    try {
      if (name === 'Flatground') {
        pullOpponent('any');
        return;
      }
      if (name === 'Mega Ramp') {
        // Opponent: fetch one card from deck or discard (AI picks first available)
        pullOpponent('any');
        return;
      }
      if (name === 'Vert' || name === 'Hubba') {
        // Opponent: simply draw 1 card (no return from discard)
        opponentDraw();
        appendLog(`${name} (opponent) effect: Drew 1 card`);
        await delay(120);
        return;
      }
      if (name === 'Mini Ramp') {
        // Opponent: add 2 tricks from deck or discard to hand
        pullOpponent('trick');
        pullOpponent('trick');
        return;
      }
      if (name === 'Flatbar') {
        // for opponent, fetch a grind trick if possible (avoid UNSEARCHABLE)
        let found: RuntimeCard | null = null;
        setState((s) => {
          const combined = [...s.opponentDeck, ...s.opponentDiscard];
                    const candidates = combined.filter((c) => c.type === 'trick' && isGrindText((String(c.name) + ' ' + String(c.effect)).toUpperCase()) && !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE'));
          const idxInCombined = candidates.length ? combined.findIndex((c) => c.uniqueId === candidates[0].uniqueId) : -1;
          if (idxInCombined !== -1) {
            const deckIdx = s.opponentDeck.findIndex((c) => c.uniqueId === combined[idxInCombined].uniqueId);
            if (deckIdx !== -1) {
              found = s.opponentDeck[deckIdx];
              const nd = [...s.opponentDeck]; nd.splice(deckIdx, 1);
              return { ...s, opponentDeck: nd, opponentHand: [...s.opponentHand, found] } as GameState;
            }
            const discIdx = s.opponentDiscard.findIndex((c) => c.uniqueId === combined[idxInCombined].uniqueId);
            if (discIdx !== -1) {
              found = s.opponentDiscard[discIdx];
              const nd = [...s.opponentDiscard]; nd.splice(discIdx, 1);
              return { ...s, opponentDiscard: nd, opponentHand: [...s.opponentHand, found] } as GameState;
            }
          }
          return s;
        });
        if (found) appendLog(`${name} (opponent) effect: Fetched ${found.name} to opponent hand`);
        else pullOpponent('trick');
        return;
      }

      if (name === 'Kicker') {
        // opponent: fetch any trick that is not UNSEARCHABLE if possible
        let found: RuntimeCard | null = null;
        setState((s) => {
          const combined = [...s.opponentDeck, ...s.opponentDiscard];
          const idx = combined.findIndex((c) => c.type === 'trick' && !String(c.effect || '').toUpperCase().includes('UNSEARCHABLE'));
          if (idx !== -1) {
            const deckIdx = s.opponentDeck.findIndex((c) => c.uniqueId === combined[idx].uniqueId);
            if (deckIdx !== -1) {
              found = s.opponentDeck[deckIdx];
              const nd = [...s.opponentDeck]; nd.splice(deckIdx, 1);
              return { ...s, opponentDeck: nd, opponentHand: [...s.opponentHand, found] } as GameState;
            }
            const discIdx = s.opponentDiscard.findIndex((c) => c.uniqueId === combined[idx].uniqueId);
            if (discIdx !== -1) {
              found = s.opponentDiscard[discIdx];
              const nd = [...s.opponentDiscard]; nd.splice(discIdx, 1);
              return { ...s, opponentDiscard: nd, opponentHand: [...s.opponentHand, found] } as GameState;
            }
          }
          return s;
        });
        if (found) appendLog(`${name} (opponent) effect: Fetched ${found.name} to opponent hand`);
        else pullOpponent('trick');
        return;
      }
      if (name === 'The Hip') {
        if (pullOpponent('bail')) return;
        pullOpponent('search');
        return;
      }
      if (name === 'Small Ledge') {
        try {
          setState((s) => {
            const armed = (s as any).__armedObstacles || [];
            if (!armed.includes(ob.uniqueId)) return { ...s, __armedObstacles: [...armed, ob.uniqueId] } as GameState;
            return s;
          });
          appendLog(`${name} (opponent) armed: will trigger when 3+ tricks land on it`);
        } catch (e) { console.warn('Opponent Small Ledge arm error', e); }
        return;
      }
      if (name === '12 Stair with a Rail') {
        pullOpponent('any');
        return;
      }
      if (name === 'Jenky Street Spot') {
        if (state.playerSkaters.length) applyBailToSkater('player', 0, 2);
        return;
      }
      if (name === 'Flatground on a Vert Ramp' || name === 'Flat on a Vert Ramp') {
        // Opponent: draw 1 then return up to 5 cards from opponent discard to their deck (AI chooses)
        opponentDraw();
        try {
          setState((s) => {
            const toReturn = Math.min(5, s.opponentDiscard.length);
            if (toReturn <= 0) return s;
            const ret = s.opponentDiscard.slice(0, toReturn);
            const newDisc = s.opponentDiscard.slice(toReturn);
            const existing = new Set((s.opponentDeck || []).map((c) => c.uniqueId));
            const toAdd = ret.filter((r) => !existing.has(r.uniqueId));
            const newDeck = toAdd.length ? shuffle([...(s.opponentDeck || []), ...toAdd]) : s.opponentDeck;
            appendLog(`${name} (opponent) effect: Returned ${ret.map(r => r.name).join(', ')} from discard and shuffled into deck`);
            return { ...s, opponentDiscard: newDisc, opponentDeck: newDeck } as GameState;
          });
        } catch (e) { console.warn('Opponent Flat on a Vert Ramp return-to-deck error', e); }
        return;
      }
      if (name === 'El Toro') {
        pullOpponent('any');
        return;
      }
      if (name === 'Love Park') {
        pullOpponent('bail');
        pullOpponent('trick');
        return;
      }
      if (name === 'FDR Park') {
        setState((s) => ({ ...s, __fdrExtraFlipOpp: true } as any));
        appendLog(`${name} (opponent) effect: Next trick gains +1 flip`);
        return;
      }
    } catch (err) {
      console.error('applyOpponentObstacleEffect error', err);
    }
  }

  /* ---------- clear line ---------- */
  function clearLine() {
    if (state.currentPlayer !== "player") return;
    setState((s) => ({ ...s, playerHand: [...s.playerHand, ...s.trickLine], trickLine: [] }));
    appendLog("Cleared trick line - cards returned to hand");
  }

  /* ---------- add tricks from hand (up to 5) ---------- */
  function addTricksFromHand() {
    try {
      if (state.currentPlayer !== 'player') return;
      // Determine if any grindable obstacle exists on player's field
      let hasGrindable = false;
      try {
        hasGrindable = (state.playerObstacles || []).some((o) => cardIsGrindable(o));
      } catch (e) { hasGrindable = false; }

      setState((s) => {
        const hand = [...(s.playerHand || [])];
        // filter trick cards
        let candidates = hand.filter((c) => c.type === 'trick');
        // exclude grind tricks if no grindable obstacle
        if (!hasGrindable) {
          candidates = candidates.filter((c) => !isGrindText((String(c.name || '') + ' ' + String(c.effect || '')).toUpperCase()));
        }
        if (!candidates.length) return s;
        // sort by flips desc
        candidates.sort((a: any, b: any) => (Number(b.flips ?? 0) - Number(a.flips ?? 0)) || String(b.name).localeCompare(String(a.name)));
        const chosen = candidates.slice(0, 5);
        // remove chosen from hand
        const chosenIds = new Set(chosen.map((c) => c.uniqueId));
        const newHand = hand.filter((c) => !chosenIds.has(c.uniqueId));
        // Enforce overall maximum of 5 tricks on the line
        const overallAllowed = Math.max(0, 5 - ((s.trickLine || []).length));
        if (overallAllowed <= 0) {
          appendLog(`Trick line is full! ${chosen.length} trick${chosen.length !== 1 ? 's' : ''} returned to hand`);
          return { ...s, playerHand: [...newHand, ...chosen] } as GameState;
        }
        if (chosen.length > overallAllowed) {
          const keep = chosen.slice(0, overallAllowed);
          const extras = chosen.slice(overallAllowed);
          appendLog(`Added ${keep.length} trick${keep.length !== 1 ? 's' : ''} to trick line; ${extras.length} returned to hand due to line size limit`);
          const newTrickLine = [...(s.trickLine || []), ...keep];
          return { ...s, playerHand: [...newHand, ...extras], trickLine: newTrickLine } as GameState;
        }
        const newTrickLine = [...(s.trickLine || []), ...chosen];
        appendLog(`Added ${chosen.length} trick${chosen.length !== 1 ? 's' : ''} to trick line`);
        return { ...s, playerHand: newHand, trickLine: newTrickLine } as GameState;
      });
    } catch (e) {
      console.warn('addTricksFromHand error', e);
    }
  }

  function checkKOs() {
    setState((s) => {
      let changed = false;
      let opp = [...s.opponentSkaters];
      let pl = [...s.playerSkaters];
      if (opp.length && (opp[0].currentBail ?? 0) >= 15) {
        appendLog(`${opp[0].name} is knocked out!`);
        moveToOpponentDiscard([opp[0]]);
        opp.shift();
        changed = true;
      }
      if (pl.length && (pl[0].currentBail ?? 0) >= 15) {
        appendLog(`Your ${pl[0].name} is knocked out!`);
        moveToPlayerDiscard([pl[0]]);
        pl.shift();
        changed = true;
      }
      if (!changed) return s;
      return { ...s, opponentSkaters: opp, playerSkaters: pl };
    });
  }

  /* ---------- perform tricks (flips) ---------- */
  const performSequence = useCallback(() => {
    if (!state.trickLine.length || resolving) return;
    setResolving(true);

    (async () => {
      try {
        // speed up music when the trick sequence is starting (use track 1 for trick music)
        try { speedUpMusicForTricks(1); } catch (e) {}
        // open chooser to pick skater & obstacle
        const choice = await openChooser('Choose Skater and Obstacle for This Line');
        if (!choice || !choice.skaterId) {
          appendLog('No skater selected - sequence cancelled');
          setResolving(false);
          try { restoreMusicAfterTricks(); } catch (e) {}
          return;
        }
        // verify skater exists and hasn't been used
        const sk = state.playerSkaters.find((s) => s.uniqueId === choice.skaterId);
        if (!sk) {
          appendLog('Selected skater not found');
          setResolving(false);
          try { restoreMusicAfterTricks(); } catch (e) {}
          return;
        }
        if (state.skatersUsedThisTurn.includes(choice.skaterId)) {
          appendLog(`${sk.name} already performed a line this turn`);
          setResolving(false);
          try { restoreMusicAfterTricks(); } catch (e) {}
          return;
        }

        // capture original chosen obstacle so we can detect if it was destroyed by an instant during the start-of-line window
        const originalChosenObstacleId: string | null = choice.obstacleId ?? null;
        const originalChosenObstacle = originalChosenObstacleId ? state.playerObstacles.find((o) => o.uniqueId === originalChosenObstacleId) ?? null : null;

        // If FDR Park extra flip is active for player, ask which trick to boost
        let chosenFdrId: string | null = null;
        if ((state as any).__fdrExtraFlip) {
          const pickId = await openFDRChooser('Select a trick in the line to gain +1 flip');
          if (pickId) {
            // set state so other parts know, but we will also pass the pick directly to doTrick to avoid async race
            setState((s) => ({ ...s, __fdrExtraFlip: false, __fdrExtraFlipChoice: pickId } as any));
            appendLog('FDR Park: granted +1 flip to selected trick');
            chosenFdrId = pickId;
          } else {
            // clear flag if cancelled and abort sequence: restore state so player can continue adding tricks
            try { setState((s) => ({ ...s, __fdrExtraFlip: false, skatersUsedThisTurn: (s.skatersUsedThisTurn || []).filter(id => id !== choice.skaterId) } as any)); } catch (e) {}
            appendLog('FDR Park: selection cancelled — sequence aborted');
            // restore resolving and music state so player can continue building the line
            setResolving(false);
            try { restoreMusicAfterTricks(); } catch (e) {}
            return;
          }
        }

        // start trick resolution with selected performer (player)
        let playerTricks = [...state.trickLine];
        // expose player's trick line in state so the UI shows the running line summary just like when opponent performs
        setState((s) => ({ ...s, trickLine: playerTricks } as GameState));
        // show performing skater in center to match opponent UX
        try { setActiveCardModal({ open: true, card: sk }); setActiveCardDescription(`${sk.name} is performing`); setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS); } catch (e) {}

        // BEFORE flipping, give opponent a chance to play instants (Session Ender, Chipped Board, etc.)
        let originalPlayerTricks = Array.isArray(playerTricks) ? [...playerTricks] : (Array.isArray(state.trickLine) ? [...state.trickLine] : []);
        {
          let playedInstantOpp;
          do { playedInstantOpp = await openInstantPrompt('player'); } while (playedInstantOpp);
        }
        // If instants like Sacked modified the trick line, refresh local snapshot
        try { playerTricks = [...state.trickLine]; } catch(e) {}
        // If instant flow accidentally cleared the line but nothing actually changed, restore original so player can continue
        try {
          if ((!Array.isArray(state.trickLine) || state.trickLine.length === 0) && originalPlayerTricks && originalPlayerTricks.length > 0 && !interruptRef.current && !sessionEnderRestartRef.current?.requested && !pebbleInterruptRef.current && !instantModifiedTrickLineRef.current) {
            setState((s) => ({ ...s, trickLine: originalPlayerTricks } as GameState));
            playerTricks = [...originalPlayerTricks];
            appendLog('Instant resolved with no effect — restoring trick line and continuing');
          }
          // reset the instant-modified flag after the instant window handling
          instantModifiedTrickLineRef.current = false;
        } catch (e) {}
        if (interruptRef.current) {
          appendLog('Session Ender: interrupted before flipping. Tricks returned to player hand.');
          setState((s) => ({ ...s, playerHand: [...s.playerHand, ...playerTricks], trickLine: [], skatersUsedThisTurn: choice.skaterId ? [...s.skatersUsedThisTurn, choice.skaterId] : s.skatersUsedThisTurn } as any));
          interruptRef.current = false;
          setResolving(false);
          return;
        }
        // If pebble targeted this skater, treat as interrupt and return tricks to player's hand
        if (pebbleInterruptRef.current && pebbleInterruptRef.current === choice.skaterId) {
          appendLog('Pebble: interrupted before flipping. Returned tricks to your hand.');
          setState((s) => ({ ...s, playerHand: [...s.playerHand, ...playerTricks], trickLine: [], skatersUsedThisTurn: choice.skaterId ? [...s.skatersUsedThisTurn, choice.skaterId] : s.skatersUsedThisTurn } as any));
          pebbleInterruptRef.current = null;
          setResolving(false);
          return;
        }

        // Check for The Driveway or Mega Ramp obstacle limiting tricks to a maximum per obstacle
        let usedObs: RuntimeCard | null = null;
        if (choice.obstacleId) usedObs = state.playerObstacles.find((o) => o.uniqueId === choice.obstacleId) ?? null;
        if (!usedObs) {
          const obsArr = state.playerObstacles;
          if (obsArr.length) usedObs = obsArr[obsArr.length - 1];
        }

        // If the player had explicitly chosen an obstacle but it was destroyed by an instant (e.g., Sledge Hammer), allow the player to pick a replacement or continue without an obstacle
        try {
          if (originalChosenObstacleId && originalChosenObstacle && !state.playerObstacles.find((o) => o.uniqueId === originalChosenObstacleId)) {
            // obstacle was destroyed
            appendLog(`${originalChosenObstacle.name} was destroyed before flipping.`);
            const pickReplacement = await openConfirm(`${originalChosenObstacle.name} was destroyed. Pick a different obstacle? (OK = pick; Cancel = proceed without obstacle)`, 'Obstacle Destroyed', 'Pick', 'Continue');
            if (pickReplacement) {
              const newObsId = await openObstacleTarget('player', 'Select replacement obstacle');
              if (newObsId) {
                choice.obstacleId = newObsId;
                usedObs = state.playerObstacles.find((o) => o.uniqueId === newObsId) ?? null;
                appendLog(`Selected replacement obstacle for line: ${usedObs ? usedObs.name : 'none'}`);
              } else {
                appendLog('No replacement selected — proceeding without obstacle');
                usedObs = null;
                choice.obstacleId = null;
              }
            } else {
              appendLog('Proceeding without obstacle');
              usedObs = null;
              choice.obstacleId = null;
            }
          }
        } catch (e) { console.warn('obstacle replacement handling error', e); }

        if (usedObs && String(usedObs.name).toUpperCase().includes('DRIVEWAY') && playerTricks.length > 3) {
          const toReturn = playerTricks.length - 3;
          await showCenterAlert(`The Driveway only allows 3 tricks per turn. Please select ${toReturn} trick${toReturn>1?'s':''} to return to your hand before flipping.`, 'The Driveway');
          const picked = await openDrivePicker(toReturn, `The Driveway - select ${toReturn} trick${toReturn>1?'s':''} to return to hand`);
          if (!picked) {
            appendLog('Driveway selection cancelled — sequence aborted');
            setResolving(false);
            try { restoreMusicAfterTricks(); } catch (e) {}
            return;
          }
          // move picked back to player's hand and remove from playerTricks/trickLine
          const pickedIds = new Set(picked.map((p) => p.uniqueId));
          playerTricks = playerTricks.filter((t) => !pickedIds.has(t.uniqueId));
          setState((s) => ({ ...s, playerHand: [...s.playerHand, ...picked], trickLine: s.trickLine.filter((t) => !pickedIds.has(t.uniqueId)) } as GameState));
        } else if (usedObs && String(usedObs.name).toUpperCase().includes('MEGA RAMP') && playerTricks.length > 2) {
          const toReturn = playerTricks.length - 2;
          await showCenterAlert(`Mega Ramp only allows 2 tricks per turn. Please select ${toReturn} trick${toReturn>1?'s':''} to return to your hand before flipping.`, 'Mega Ramp');
          const picked = await openDrivePicker(toReturn, `Mega Ramp - select ${toReturn} trick${toReturn>1?'s':''} to return to hand`);
          if (!picked) {
            appendLog('Mega Ramp selection cancelled — sequence aborted');
            setResolving(false);
            try { restoreMusicAfterTricks(); } catch (e) {}
            return;
          }
          // move picked back to player's hand and remove from playerTricks/trickLine
          const pickedIds = new Set(picked.map((p) => p.uniqueId));
          playerTricks = playerTricks.filter((t) => !pickedIds.has(t.uniqueId));
          setState((s) => ({ ...s, playerHand: [...s.playerHand, ...picked], trickLine: s.trickLine.filter((t) => !pickedIds.has(t.uniqueId)) } as GameState));
        }

        // mark skater as used (do this after instant windows and obstacle replacement handling so player can retry if needed)
        try { setState((s) => ({ ...s, skatersUsedThisTurn: [...s.skatersUsedThisTurn, choice.skaterId!] } as any)); } catch (e) {}
        await doTrick(0, choice.skaterId, choice.obstacleId ?? null, 'player', playerTricks, chosenFdrId);
      } catch (err) {
        console.error('performSequence error', err);
      } finally {
        setResolving(false);
        try { if (!lineScoreModal.open) restoreMusicAfterTricks(); } catch (e) {}
      }
    })();
  }, [state.trickLine.length, resolving, state.playerSkaters, state.skatersUsedThisTurn, (state as any).__fdrExtraFlip]);

  // Helper to let opponent perform a trick sequence using their own cards/skaters
  async function opponentPerformSequence(chosenSkaterId: string | null, chosenObstacleId: string | null, tricks: RuntimeCard[]) {
    if (resolving) return;
    // increment pending sequences so turn transitions will wait for this to finish
    try { pendingOpponentSequencesRef.current = (pendingOpponentSequencesRef.current || 0) + 1; } catch(e) {}
    const localResetVersion = gameResetVersionRef.current;
    const abortIfReset = () => { if (gameResetVersionRef.current !== localResetVersion) { try { setResolving(false); } catch(e){} return true; } return false; };
    if (abortIfReset()) {
      try { if (pendingOpponentSequencesRef.current && pendingOpponentSequencesRef.current > 0) pendingOpponentSequencesRef.current = Math.max(0, pendingOpponentSequencesRef.current - 1); } catch(e) {}
      return;
    }
    setResolving(true);
    // speed up music when opponent performs tricks as well (use track 1 for trick music)
  try { speedUpMusicForTricks(1); } catch (e) {}
  try {
      // ensure opponent hasn't used the skater this turn
      if (chosenSkaterId && state.skatersUsedThisTurn.includes(chosenSkaterId)) {
        appendLog('Opponent Skater already used this turn');
        setResolving(false);
        return;
      }
      // mark skater as used
      if (chosenSkaterId) setState((s) => ({ ...s, skatersUsedThisTurn: [...s.skatersUsedThisTurn, chosenSkaterId!] }));

      // show the performing skater in center
      if (chosenSkaterId) {
        const sk = state.opponentSkaters.find((s) => s.uniqueId === chosenSkaterId) ?? null;
        if (sk) {
          setActiveCardModal({ open: true, card: sk });
          setActiveCardDescription(`${sk.name} is performing`);
          // close after short reveal (longer for opponent)
          setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
        }
      }

      // Put the opponent's chosen tricks into the shared trickLine so the player can see them and play interrupts like Chipped Board
      // Animate adding them one-by-one to match the player's pacing when laying down tricks.
      {
        const list = Array.isArray(tricks) ? [...tricks] : tricks;
        const capped = Array.isArray(list) && list.length > 5 ? list.slice(0, 5) : list;
        if (Array.isArray(list) && list.length > 5) appendLog(`Opponent selected ${list.length} tricks — only the first 5 are shown`);
        // start with an empty trickLine then append each card with a short delay
        setState((s) => ({ ...s, trickLine: [] } as GameState));
        for (let ti = 0; ti < capped.length; ti++) {
          if (abortIfReset()) return;
          const cardToAdd = capped[ti];
          setState((s) => ({ ...s, trickLine: [...(s.trickLine || []), cardToAdd] } as GameState));
          // small delay between placing each trick so the player can follow visually
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      // brief extra tick to ensure UI settled
      await new Promise((r) => setTimeout(r, 80));
      if (abortIfReset()) return;

      // BEFORE flipping, give player a chance to play instants (Session Ender, Chipped Board, etc.) once
      // Open a brief window that allows Session Ender to be played at the very start of the opponent's trick line
      let originalTricks = Array.isArray(tricks) ? [...tricks] : (Array.isArray(state.trickLine) ? [...state.trickLine] : []);
      try { setState((s) => ({ ...s, __sessionEnderWindow: true, __pebbleWindow: true } as any)); pebbleWindowRef.current = true; } catch (e) {}
      {
        let playedInstant;
        do {
          if (abortIfReset()) return;
          playedInstant = await openInstantPrompt('opponent');
        } while (playedInstant);
      }
      try { setState((s) => ({ ...s, __sessionEnderWindow: false, __pebbleWindow: false } as any)); pebbleWindowRef.current = false; } catch (e) {}
      // If an instant (e.g., Sacked) modified the shared trickLine, refresh the local tricks snapshot
      try { tricks = Array.isArray(state.trickLine) ? [...state.trickLine] : tricks; } catch(e) {}
      // If the instant flow accidentally cleared the shared trickLine but nothing actually changed, restore the original tricks so the opponent can continue
      try {
        if ((!Array.isArray(state.trickLine) || state.trickLine.length === 0) && originalTricks && originalTricks.length > 0 && !interruptRef.current && !sessionEnderRestartRef.current?.requested && !pebbleInterruptRef.current && !instantModifiedTrickLineRef.current) {
          setState((s) => ({ ...s, trickLine: originalTricks } as GameState));
          tricks = [...originalTricks];
          appendLog('Instant resolved with no effect — restoring trick line and continuing');
        }
      } catch (e) {}
      // reset instant-modified flag after instant handling
      instantModifiedTrickLineRef.current = false;
      // if Session Ender caused an interrupt before flips, return all tricks to opponent hand and mark skater used
      if (interruptRef.current) {
        const returnedCount = Array.isArray(tricks) ? tricks.length : 0;
        const skName = chosenSkaterId ? (state.opponentSkaters.find((s) => s.uniqueId === chosenSkaterId)?.name || 'skater') : 'skater';
        appendLog(`Session Ender: interrupted before flipping. Returned ${returnedCount} trick${returnedCount !== 1 ? 's' : ''} to opponent hand. ${skName} marked used this turn.`);
        setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...tricks], skatersUsedThisTurn: chosenSkaterId ? [...s.skatersUsedThisTurn, chosenSkaterId] : s.skatersUsedThisTurn }));
        interruptRef.current = false;
        setResolving(false);
        return;
      }

      // If Pebble targeted the performing opponent skater, treat as interrupt and return tricks to opponent hand
      if (pebbleInterruptRef.current && pebbleInterruptRef.current === chosenSkaterId) {
        const returnedCount = Array.isArray(tricks) ? tricks.length : 0;
        const skName = chosenSkaterId ? (state.opponentSkaters.find((s) => s.uniqueId === chosenSkaterId)?.name || 'skater') : 'skater';
        appendLog(`Pebble: interrupted before flipping. Returned ${returnedCount} trick${returnedCount !== 1 ? 's' : ''} to opponent hand. ${skName} marked used this turn.`);
        setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...tricks], skatersUsedThisTurn: chosenSkaterId ? [...s.skatersUsedThisTurn, chosenSkaterId] : s.skatersUsedThisTurn } as any));
        pebbleInterruptRef.current = null;
        setResolving(false);
        return;
      }

      // If a recent Session Ender failed and the player had no other instants, request the opponent to restart their line
      if (sessionEnderRestartRef.current && sessionEnderRestartRef.current.requested && owner === 'opponent') {
        sessionEnderRestartRef.current.requested = false;
        appendLog('Session Ender failed: restarting opponent line');
        // briefly clear resolving and restart the sequence so opponent gets to perform from the beginning
        setResolving(false);
        setTimeout(() => {
          try { opponentPerformSequence(chosenSkaterId, chosenObstacleId, Array.isArray(tricks) ? [...tricks] : tricks); } catch (e) {}
        }, botDelay(400));
        return;
      }

      // If The Driveway or Mega Ramp is used by opponent, enforce max tricks per obstacle: return extras to opponent hand
      try {
        let usedObsOpp: RuntimeCard | null = null;
        if (chosenObstacleId) usedObsOpp = state.opponentObstacles.find((o) => o.uniqueId === chosenObstacleId) ?? null;
        if (!usedObsOpp) {
          const obsArr = state.opponentObstacles;
          if (obsArr.length) usedObsOpp = obsArr[obsArr.length - 1];
        }
        if (usedObsOpp) {
          const nm = String(usedObsOpp.name).toUpperCase();
          if (nm.includes('DRIVEWAY') && tricks.length > 3) {
            const extras = tricks.slice(3);
            const kept = tricks.slice(0, 3);
            // return extras to opponent hand
            setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...extras] } as GameState));
            appendLog(`Opponent returned ${extras.length} trick${extras.length>1 ? 's' : ''} to hand due to The Driveway`);
            tricks = kept;
          } else if (nm.includes('MEGA RAMP') && tricks.length > 2) {
            const extras = tricks.slice(2);
            const kept = tricks.slice(0, 2);
            setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...extras] } as GameState));
            appendLog(`Opponent returned ${extras.length} trick${extras.length>1 ? 's' : ''} to hand due to Mega Ramp`);
            tricks = kept;
          }
        }
      } catch (err) {}

      // give React a tick to ensure any UI updates have rendered, then resolve using the explicit tricks array
      await delay(20);
      if (abortIfReset()) return;
      await doTrick(0, chosenSkaterId, chosenObstacleId ?? null, 'opponent', tricks);
    } catch (err) {
      console.error('opponentPerformSequence error', err);
    } finally {
      setResolving(false);
      // clear trickLine after opponent done
      setState((s) => ({ ...s, trickLine: [] }));
      // restore music if no line summary will be shown
      try { if (!lineScoreModal.open) restoreMusicAfterTricks(); } catch (e) {}
      try {
        if (pendingOpponentSequencesRef.current && pendingOpponentSequencesRef.current > 0) pendingOpponentSequencesRef.current = Math.max(0, pendingOpponentSequencesRef.current - 1);
      } catch (e) {}
    }
  }

  async function doTrick(indexStart = 0, performerId: string | null = null, obstacleId: string | null = null, owner: 'player' | 'opponent' = 'player', tricksSnapshotParam?: RuntimeCard[], fdrChoiceUniqueId?: string | null) {
    try {
      const sequenceResults: { name: string; result: string; heads?: number; flips?: number; points?: number }[] = [];
      const localResetVersion = gameResetVersionRef.current;
      const abortIfReset = () => { if (gameResetVersionRef.current !== localResetVersion) { try { performingTricksRef.current = null; setResolving(false); } catch(e){} return true; } return false; };
      // snapshot the trickLine at the start to avoid closures over mutating state
      const tricksSnapshot = tricksSnapshotParam ? [...tricksSnapshotParam] : [...state.trickLine];
      // expose snapshot to immediate effect handlers so they can append tricks to be performed immediately
      performingTricksRef.current = tricksSnapshot;
      if (abortIfReset()) return;
      if (!tricksSnapshot.length) {
        performingTricksRef.current = null;
        try {
          const entries = sequenceResults.map((r:any) => ({ name: r.name, base: r.points ?? 0, after: r.points ?? 0 }));
          const totalBefore = entries.reduce((acc:any, e:any) => acc + (e.base || 0), 0);
          const totalAfter = totalBefore;
          const perf = performerId ? (owner === 'player' ? state.playerSkaters.find(s=>s.uniqueId===performerId) ?? null : state.opponentSkaters.find(s=>s.uniqueId===performerId) ?? null) : null;
          // collect pending bail actions for this owner (if any) to include in the line summary
          let extraActions1: string[] = [];
          try {
            const pending1 = (pendingLineBailActionsRef.current || []).filter((p) => p.owner === owner);
            if (pending1 && pending1.length) {
              for (const p of pending1) {
                if (p.cardName) extraActions1.push(`Card: ${p.cardName}`);
                if (p.target) extraActions1.push(`Target: ${p.target}`);
                if (typeof p.amount !== 'undefined') extraActions1.push(`Amount: ${p.amount ?? 0}`);
                if (p.instant) extraActions1.push(`Type: Instant`);
                if (p.actions && p.actions.length) extraActions1.push(...p.actions.map((a) => `${a}`));
              }
              pendingLineBailActionsRef.current = (pendingLineBailActionsRef.current || []).filter((p) => p.owner !== owner);
            }
          } catch (e) { console.warn('collect pending bail actions error', e); }
          setLineScoreModal({ open: true, entries, multiplier: 1, totalBefore, totalAfter, performer: perf ? { name: (perf as any).name, imageUrl: (perf as any).imageUrl } : undefined, actions: extraActions1.length ? extraActions1 : undefined });
        } catch(e) {}
        return finalizeSequence(performerId, obstacleId, owner);
      }
      // track if Massive Toe Drag has been used during this trick sequence so it cannot be re-used
      let massiveToeDragUsed = false;

      // running subtotal for this sequence (use local running number to avoid stale state issues)
      let runningSubtotal = (state.landedTricks ?? []).reduce((acc, t) => acc + ((t as any).points ?? 0), 0);

      // iterate sequentially instead of recursion to avoid stack growth
      let fdrUsedLocal = false;
      for (let i = indexStart; i < tricksSnapshot.length; i++) {
        if (abortIfReset()) return;
        const trick = tricksSnapshot[i] as RuntimeCard & TrickCard;
        // If a Session Ender interrupt was triggered, stop opponent sequence and return remaining tricks
        if (interruptRef.current && owner === 'opponent') {
          const remaining = tricksSnapshot.slice(i);
          const returnedCount = remaining.length;
          const performerName = performerId ? (state.opponentSkaters.find((s) => s.uniqueId === performerId)?.name || 'skater') : 'skater';
          appendLog(`Session Ender: opponent sequence interrupted. Returned ${returnedCount} trick${returnedCount !== 1 ? 's' : ''} to hand. ${performerName} marked used this turn.`);
          setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...remaining], trickLine: [], skatersUsedThisTurn: performerId ? [...s.skatersUsedThisTurn, performerId] : s.skatersUsedThisTurn }));
          interruptRef.current = false;
          finalizeSequence(performerId, obstacleId, owner);
          return;
        }
        // per-trick try/catch to avoid leaving UI stuck
        try {
          // determine used obstacle for this sequence (fallback to last obstacle if none selected)
          let usedObstacle: RuntimeCard | null = null;
          if (obstacleId) {
            usedObstacle = owner === 'player' ? state.playerObstacles.find((o) => o.uniqueId === obstacleId) ?? null : state.opponentObstacles.find((o) => o.uniqueId === obstacleId) ?? null;
          }
          if (!usedObstacle) {
            const obsArr = owner === 'player' ? state.playerObstacles : state.opponentObstacles;
            if (obsArr.length) usedObstacle = obsArr[obsArr.length - 1];
          }

          const isGrind = (tr: RuntimeCard) => isGrindText(String(tr.name ?? '') + ' ' + String(tr.effect ?? ''));
          const obstacleIsGrindable = (ob: RuntimeCard | null) => ob ? cardIsGrindable(ob) : false;

          // If this trick is a grind, ensure the used obstacle is grindable. If there is NO obstacle present, allow the trick
          // to be attempted but it will simply yield no obstacle multiplier/effects.
          if (isGrind(trick) && usedObstacle && !obstacleIsGrindable(usedObstacle)) {
            const obsName = usedObstacle ? usedObstacle.name : 'this obstacle';
            appendLog(`${trick.name} is a grind trick and cannot be performed on ${obsName}.`);

            if (owner === 'player') {
              // Inform player and offer to replace the trick or return it
              try {
                const replace = await openConfirm(
                  `${String(trick.name)} is a grind trick and ${String(obsName)} is not grindable. Replace this trick with another selection or return it to your hand?`,
                  'Incompatible Trick',
                  'Replace',
                  'Return'
                );
                if (replace) {
                  // open picker to select a replacement trick
                  try {
                    pickActivatorRef.current = trick;
                    setPickActivator(trick);
                    const picked = await openPicker('both', 'trick', 'Select replacement trick', false);
                    pickActivatorRef.current = null;
                    setPickActivator(null);
                    if (picked) {
                      // replace trick in trickLine at current index and return old trick to hand
                      setState((s) => {
                        const tl = (s.trickLine || []).slice();
                        // find index of offending trick in current state trickLine
                        const idx = tl.findIndex((c) => c.uniqueId === trick.uniqueId);
                        if (idx !== -1) tl[idx] = picked;
                        else tl.splice(i, 0, picked);
                        return { ...s, playerHand: [...s.playerHand, trick], trickLine: tl } as GameState;
                      });
                      // update performing snapshot so the loop will process the new trick
                      try { if (performingTricksRef.current && performingTricksRef.current.length) performingTricksRef.current[i] = picked; } catch (e) {}
                      appendLog(`Replaced incompatible trick ${trick.name} with ${picked.name}`);
                      // re-run this index to attempt the newly selected trick
                      i = i - 1;
                      continue;
                    } else {
                      // user cancelled replacement: fallthrough to return behavior
                    }
                  } catch (e) {
                    console.warn('Replacement pick error', e);
                  } finally {
                    pickActivatorRef.current = null;
                    setPickActivator(null);
                  }
                }
              } catch (e) {
                console.warn('Incompatible trick choice error', e);
              }

              // Default: Return only the offending trick to the player's hand and remove it from the trickLine
              setState((s) => ({ ...s, playerHand: [...s.playerHand, trick], trickLine: s.trickLine.filter((c) => c.uniqueId !== trick.uniqueId) }));

              // If this was the first trick attempted in the sequence and the performer was already marked used,
              // allow them to perform again this turn by clearing their used flag.
              try {
                if (performerId) {
                  setState((s) => {
                    if (!s.skatersUsedThisTurn.includes(performerId)) return s;
                    // if this was the first trick in the sequence (no prior attempts), unmark the skater
                    if (i === 0) {
                      return { ...s, skatersUsedThisTurn: s.skatersUsedThisTurn.filter((id) => id !== performerId) } as GameState;
                    }
                    return s;
                  });
                }
              } catch (e) {}

              // skip attempting this trick but continue resolving the rest of the line
              continue;
            } else {
              // For opponent, return the offending trick to their hand and remove it from the line
              setState((s) => ({ ...s, opponentHand: [...s.opponentHand, trick], trickLine: s.trickLine.filter((c) => c.uniqueId !== trick.uniqueId) }));
              // skip attempting this trick for opponent
              continue;
            }
          }

          const flipModifier = getFlipModifier(owner);
          let flips = Math.max(0, (trick.flips ?? 0) + flipModifier);
          // Apply FDR Park selected-trick extra flip (granted via chooser)
          try {
            // Prefer an explicitly passed FDR choice (from performSequence) to avoid setState race.
            const fdrChoice = (!fdrUsedLocal && fdrChoiceUniqueId) ? fdrChoiceUniqueId : (owner === 'player' ? (state as any).__fdrExtraFlipChoice : (state as any).__fdrExtraFlipChoiceOpp);
            if (fdrChoice && fdrChoice === trick.uniqueId) {
              flips = Math.max(0, flips + 1);
              fdrUsedLocal = true;
              // clear the choice so it only applies once
              if (owner === 'player') setState((s) => ({ ...s, __fdrExtraFlipChoice: undefined } as any));
              else setState((s) => ({ ...s, __fdrExtraFlipChoiceOpp: undefined } as any));
            }
          } catch (err) {
            // defensive: if state shape unexpected, ignore
          }

          // Enforce Big Air rule: Big Air cannot gain extra flips beyond its printed flips.
          try {
            if (String(trick.name).toUpperCase() === 'BIG AIR' || (trick.id === 97)) {
              // Allow effects to reduce the number of flips but never increase above printed value
              const baseFlips = Number(trick.flips ?? 0);
              flips = Math.max(0, Math.min(flips, baseFlips));
            }
          } catch (e) { }

          // If flips is zero or less, treat as immediate bail on this trick
          if (flips <= 0) {
            appendLog(`${trick.name}: BAILED! (0/${trick.flips ?? 0} Heads) Sequence ended.`);
            const bailDuration = ACTIVE_CARD_LINGER_MS;
            try { setBailAnim({ open: true, owner, instant: false }); setTimeout(() => setBailAnim({ open: false }), bailDuration); } catch (err) { }
            await new Promise((r) => setTimeout(r, bailDuration));
            // close flip modal if open
            setFlipModal({ open: false });
            // return remaining tricks (those after the failed one) to appropriate owner's hand and clear trickLine
            if (owner === 'player') {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, ...tricksSnapshot.slice(i + 1)], trickLine: [] }));
              setTimeout(() => moveToPlayerDiscard([trick]), 0);
            } else {
              setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...tricksSnapshot.slice(i + 1)], trickLine: [] }));
              setTimeout(() => moveToOpponentDiscard([trick]), 0);
            }
            finalizeSequence(performerId, obstacleId, owner);
            return;
          }


          // small delay before flipping animation (slower on opponent turns)
          await new Promise((res) => setTimeout(res, 300));
          if (abortIfReset()) { finalizeSequence(performerId, obstacleId, owner); return; }

          // Make AI slightly better by biasing random for opponent based on trick difficulty: opponent gets +10% chance per flip
          // bias coin probability slightly in favor of opponent based on AI difficulty
          const baseChance = 0.5;
          if (abortIfReset()) { finalizeSequence(performerId, obstacleId, owner); return; }
          const opponentBias = owner === 'opponent' ? (aiDifficulty === 'very-hard' ? 0.12 : 0.06) : 0;
          const chance = Math.max(0.01, Math.min(0.99, baseChance + opponentBias));
          const results = Array.from({ length: flips }, () => Math.random() < chance);

          // progressive reveal: start with unknowns so we can animate flips then reveal
          const placeholder = Array.from({ length: flips }, () => null as boolean | null);
          if (abortIfReset()) { finalizeSequence(performerId, obstacleId, owner); return; }

          // safety timer to avoid modal stuck
          if (flipSafetyTimerRef.current) { try { clearTimeout(flipSafetyTimerRef.current); } catch{} }
          if (abortIfReset()) { finalizeSequence(performerId, obstacleId, owner); return; }
          flipSafetyTimerRef.current = window.setTimeout(() => {
            try {
              setFlipModal((f) => (f.open ? { open: false, trick: f.trick, results: f.results } : f));
            } catch {}
            try { flipSafetyTimerRef.current = null; } catch {}
          }, 5000);

          // If reset happened, abort
          if (abortIfReset()) { finalizeSequence(performerId, obstacleId, owner); return; }
          // If an obstacle is selected and it's a DIY Wooden Ramp, record the attempted trick name on that obstacle
          if (obstacleId) {
            if (owner === 'player') {
              setState((s) => {
                const obs = s.playerObstacles.map((o) => {
                  if (o.uniqueId !== obstacleId) return o;
                  const copy: any = { ...o };
                  if (copy.name === 'DIY Wooden Ramp') {
                    // count every attempt (including repeats) and record attempted trick names
                    copy.__attempts = (copy.__attempts ?? 0) + 1;
                    copy.__attemptList = Array.isArray(copy.__attemptList) ? [...copy.__attemptList, trick.name] : [trick.name];
                  }
                  return copy;
                });
                // check removal
                const foundObs = obs.find((o) => o.uniqueId === obstacleId) as any;
                // Do NOT remove the obstacle immediately when it reaches 5 attempts here.
                // Removal will be handled after the trick resolution so the multiplier still applies for the 5th trick.
                return { ...s, playerObstacles: obs } as GameState;
              });
            } else {
              setState((s) => {
                const obs = s.opponentObstacles.map((o) => {
                  if (o.uniqueId !== obstacleId) return o;
                  const copy: any = { ...o };
                  if (copy.name === 'DIY Wooden Ramp') {
                    // count every attempt (including repeats) and record attempted trick names
                    copy.__attempts = (copy.__attempts ?? 0) + 1;
                    copy.__attemptList = Array.isArray(copy.__attemptList) ? [...copy.__attemptList, trick.name] : [trick.name];
                  }
                  return copy;
                });
                const foundObs = obs.find((o) => o.uniqueId === obstacleId) as any;
                // Do NOT remove the obstacle immediately when it reaches 5 attempts here.
                // Removal will be handled after the trick resolution so the multiplier still applies for the 5th trick.
                return { ...s, opponentObstacles: obs } as GameState;
              });
            }
          }

          const performerCard = performerId ? (owner === 'player' ? state.playerSkaters.find(s => s.uniqueId === performerId) ?? null : state.opponentSkaters.find(s => s.uniqueId === performerId) ?? null) : null;
          setFlipModal({ open: true, trick, results: placeholder, performer: performerCard });
          playSfx('flip');

          // reveal each coin in sequence to make an animation effect
          for (let i = 0; i < results.length; i++) {
            // stagger reveals
            // small delay before revealing this coin (slower for opponent to make it readable)
            await new Promise((res) => setTimeout(res, 300));
            setFlipModal((f) => {
              if (!f.open) return f;
              const nextResults = Array.from({ length: flips }, (_, idx) => (f.results && (f.results as (boolean|null)[])[idx] !== undefined ? (f.results as (boolean|null)[])[idx] : null));
              nextResults[i] = results[i];
              return { open: true, trick, results: nextResults, performer: f.performer ?? performerCard };
            });
            // play small land sound for a revealed head
            try { if (results[i]) playSfx('land'); } catch {}
          }

          // after revealing, compute points for this trick and show them in the modal
          const heads = results.filter(Boolean).length;
          const landed = heads > 0;

          // determine obstacle multiplier (simple parse of X2/X3/X4 in usedObstacle.effect)
          const getMultiplier = (ob: RuntimeCard | null) => {
            if (!ob || !(ob as any).effect) return 1;
            const up = String((ob as any).effect).toUpperCase();
            if (up.includes('X4')) return 4;
            if (up.includes('X3')) return 3;
            if (up.includes('X2')) return 2;
            return 1;
          };
          const multiplier = getMultiplier(usedObstacle);

          const awardedBase = landed ? (trick.points ?? 0) : 0;
          const awardedWithMult = awardedBase * multiplier;

          // compute current subtotal from already landed tricks (use runningSubtotal to avoid stale state)
          const subtotal = runningSubtotal + awardedBase;

          // update modal to display points info while waiting so player sees outcome and points
          setFlipModal((f) => ({ open: true, trick, results: f.results ?? results as any, pointsAwarded: awardedBase, subtotal, performer: f.performer ?? performerCard }));

          // wait for remaining time so players can see full reveal (longer for opponent to read)
          const lingerBase = ACTIVE_CARD_LINGER_MS;
          await new Promise((res) => setTimeout(res, Math.max(0, lingerBase - results.length * (owner === 'opponent' ? 450 : 300))));

          // clear safety timer
          try { if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; } } catch {}

          setFlipModal((f) => ({ ...f, pointsAwarded: awardedBase, subtotal }));

          if (landed) {
            playSfx('land');
            appendLog(`${trick.name}: LANDED! (${heads}/${trick.flips ?? 1} Heads) (+${trick.points} pts)`);
            // record result for panel
            try { sequenceResults.push({ name: trick.name, result: 'LANDED', heads, flips, points: trick.points }); } catch(e){}
            // learn: increase AI memory of player's landed tricks
            try { if (owner === 'player' && trick && trick.name) { const n = String(trick.name); aiMemoryRef.current.playerTrickCounts[n] = (aiMemoryRef.current.playerTrickCounts[n] || 0) + 1; } } catch(e){}
            // append landed trick (store landed heads count)
            setState((s) => ({ ...s, landedTricks: [...s.landedTricks, { ...trick, __landedHeads: heads }] }));
            // update running subtotal and reflect it in modal
            runningSubtotal += awardedBase;
            setFlipModal((f) => ({ ...f, subtotal: runningSubtotal }));
            // immediate effect
            await handleTrickLandedImmediate(trick, heads, owner);
            // After the trick landed, if this was on a DIY Wooden Ramp and it reached 5 attempts, remove it now
            try {
              if (obstacleId) {
                const obsArray = lastStateRef.current ? (owner === 'player' ? lastStateRef.current.playerObstacles : lastStateRef.current.opponentObstacles) : null;
                if (obsArray) {
                  const foundLatest = obsArray.find((o) => o.uniqueId === obstacleId) as any | undefined;
                  if (foundLatest && (foundLatest.__attempts ?? 0) >= 5) {
                    // schedule removal immediately after this resolution so multiplier applied for this trick
                    setTimeout(() => {
                      try {
                        moveToPlayerDiscard([foundLatest]);
                        setState((s) => {
                          if (owner === 'player') return { ...s, playerObstacles: s.playerObstacles.filter((o) => o.uniqueId !== obstacleId) } as GameState;
                          return { ...s, opponentObstacles: s.opponentObstacles.filter((o) => o.uniqueId !== obstacleId) } as GameState;
                        });
                        appendLog(`${foundLatest.name} reached 5 attempts and was sent to discard`);
                      } catch (e) { console.warn('Error removing DIY Wooden Ramp after 5 attempts', e); }
                    }, 0);
                  }
                }
              }
            } catch (e) { console.warn('DIY removal check error', e); }
            // continue loop
            continue;
          } else {
            appendLog(`${trick.name}: BAILED! (${heads}/${trick.flips ?? 1} Heads) Sequence ended.`);
            try { sequenceResults.push({ name: trick.name, result: 'BAILED', heads, flips, points: 0 }); } catch(e){}
            // show bail fall animation while flip modal is still visible; sfx will play when bailAnim.open becomes true
            const bailDuration = ACTIVE_CARD_LINGER_MS;
            try { setBailAnim({ open: true, owner, instant: false }); setTimeout(() => setBailAnim({ open: false }), bailDuration); } catch (err) { }
            // wait for bail animation to be visible while flip modal displays
            await new Promise((r) => setTimeout(r, bailDuration));
            // close the flip modal after bail animation
            setFlipModal({ open: false });

            // Offer Massive Toe Drag if the owner bailed on their turn and has it in hand (one-time per sequence)
            // Skip offering Massive Toe Drag if Pebble ended the line or performing snapshot cleared
            if (!performingTricksRef.current || (state as any).__pebbleWindow) {
              // Pebble or similar effect ended the line — do not offer Massive Toe Drag
            } else if (!massiveToeDragUsed) {
              if (owner === 'player') {
                const mCard = (state.playerHand || []).find((c) => c.id === 101);
                if (mCard) {
                  const use = await openConfirm('You bailed a trick. Play Massive Toe Drag from hand to reflip all coins for that trick?', 'Massive Toe Drag', 'Use', 'No');
                  if (use) {
                    // mark used for this sequence immediately to prevent re-prompting
                    massiveToeDragUsed = true;
                    // remove from hand and move to discard
                    setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== mCard.uniqueId), playerDiscard: [...s.playerDiscard, mCard] }));
                    appendLog('Massive Toe Drag: re-flipping coins for failed trick');

                    // perform reflip (single immediate reveal without full animation to keep code compact)
                    const reflipResults = Array.from({ length: flips }, () => Math.random() < 0.5);
                    setFlipModal({ open: true, trick, results: reflipResults as any, performer: performerCard });
                    try { playSfx('flip'); } catch {}
                    await new Promise((res) => setTimeout(res, 300 * reflipResults.length + 200));
                    setFlipModal((f) => ({ open: true, trick, results: reflipResults as any, performer: f.performer ?? performerCard }));

                    const reheads = reflipResults.filter(Boolean).length;
                    setFlipModal({ open: false });
                    try { if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; } } catch {}
                    // small pause to ensure UI state updates/render cycle completes before continuing
                    await new Promise((r) => setTimeout(r, 120));
                    if (reheads > 0) {
                      // treat as landed
                      appendLog(`${trick.name}: LANDED on reflip! (${reheads}/${flips} Heads) (+${trick.points} pts)`);
                      try { sequenceResults.push({ name: trick.name, result: 'LANDED (reflip)', heads: reheads, flips, points: trick.points }); } catch(e){}
                      // learn from player's reflip land
                      try { if (owner === 'player' && trick && trick.name) { const n = String(trick.name); aiMemoryRef.current.playerTrickCounts[n] = (aiMemoryRef.current.playerTrickCounts[n] || 0) + 1; } } catch(e){}
                      setState((s) => ({ ...s, landedTricks: [...s.landedTricks, { ...trick, __landedHeads: reheads }] }));
                      await handleTrickLandedImmediate(trick, reheads, owner);
                      // continue loop to next trick
                      continue;
                    } else {
                      appendLog(`${trick.name}: Still BAILED after reflip. (${reheads}/${flips} Heads) Sequence ended.`);
                      try { sequenceResults.push({ name: trick.name, result: 'BAILED (reflip)', heads: reheads, flips, points: 0 }); } catch(e){}
                      // fall through to normal bail outcome below
                    }
                  }
                }
              } else if (owner === 'opponent') {
                const mCardOpp = (state.opponentHand || []).find((c) => c.id === 101);
                if (mCardOpp) {
                  // Aggressive AI: automatically use Massive Toe Drag when available to try to save the sequence
                  if (aiDifficulty === 'very-hard' || (aiDifficulty === 'standard' && Math.random() < 0.6)) {
                    massiveToeDragUsed = true;
                    setState((s) => ({ ...s, opponentHand: s.opponentHand.filter((c) => c.uniqueId !== mCardOpp.uniqueId), opponentDiscard: [...s.opponentDiscard, mCardOpp] }));
                    appendLog('Opponent used Massive Toe Drag: re-flipping coins for failed trick');
                    const reflipResults = Array.from({ length: flips }, () => Math.random() < 0.6); // slightly better chance for opponent
                    setFlipModal({ open: true, trick, results: reflipResults as any, performer: performerCard });
                    try { playSfx('flip'); } catch {}
                    await new Promise((res) => setTimeout(res, 300 * reflipResults.length + 200));
                    setFlipModal((f) => ({ open: true, trick, results: reflipResults as any, performer: f.performer ?? performerCard }));
                    const reheads = reflipResults.filter(Boolean).length;
                    setFlipModal({ open: false });
                    try { if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; } } catch {}
                    // small pause to ensure UI state updates/render cycle completes before continuing
                    await new Promise((r) => setTimeout(r, 120));
                    if (reheads > 0) {
                      appendLog(`${trick.name}: Opponent LANDED on reflip! (${reheads}/${flips} Heads) (+${trick.points} pts)`);
                      setState((s) => ({ ...s, landedTricks: [...s.landedTricks, { ...trick, __landedHeads: reheads }] }));
                      await handleTrickLandedImmediate(trick, reheads, owner);
                      continue;
                    } else {
                      appendLog(`${trick.name}: Still BAILED after reflip. (${reheads}/${flips} Heads) Sequence ended.`);
                    }
                  }
                }
              }
            }

            // return remaining tricks (those after the failed one) to appropriate owner's hand and clear trickLine
            if (owner === 'player') {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, ...tricksSnapshot.slice(i + 1)], trickLine: [] }));
              // discard the failed trick
              setTimeout(() => moveToPlayerDiscard([trick]), 0);
            } else {
              setState((s) => ({ ...s, opponentHand: [...s.opponentHand, ...tricksSnapshot.slice(i + 1)], trickLine: [] }));
              setTimeout(() => moveToOpponentDiscard([trick]), 0);
            }

            // finalize scoring for already landed tricks and stop
            try {
              const entries = sequenceResults.map((r:any) => ({ name: r.name, base: r.points ?? 0, after: r.points ?? 0 }));
              const totalBefore = entries.reduce((acc:any, e:any) => acc + (e.base || 0), 0);
              // collect pending bail actions for this owner (if any) to include in the line summary
              let extraActions2: string[] = [];
              try {
                const pending2 = (pendingLineBailActionsRef.current || []).filter((p) => p.owner === owner);
                if (pending2 && pending2.length) {
                  for (const p of pending2) {
                    if (p.cardName) extraActions2.push(`Card: ${p.cardName}`);
                    if (p.target) extraActions2.push(`Target: ${p.target}`);
                    if (typeof p.amount !== 'undefined') extraActions2.push(`Amount: ${p.amount ?? 0}`);
                    if (p.instant) extraActions2.push(`Type: Instant`);
                    if (p.actions && p.actions.length) extraActions2.push(...p.actions.map((a) => `${a}`));
                  }
                  pendingLineBailActionsRef.current = (pendingLineBailActionsRef.current || []).filter((p) => p.owner !== owner);
                }
              } catch (e) { console.warn('collect pending bail actions error', e); }
              setLineScoreModal({ open: true, entries, multiplier: 1, totalBefore, totalAfter: totalBefore, performer: performerCard ? { name: performerCard.name, imageUrl: (performerCard as any).imageUrl } : undefined, actions: extraActions2.length ? extraActions2 : undefined });
            } catch(e) {}
            finalizeSequence(performerId, obstacleId, owner);
            return;
          }
        } catch (err) {
          console.error('Error during trick flip', err);
          appendLog('Error during trick resolution — sequence aborted');
          // ensure modal closed and finalize
          setFlipModal({ open: false });
          try { if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; } } catch {}
          finalizeSequence(performerId, obstacleId, owner);
          return;
        }
      }

      // if loop completes, finalize
      try {
        const entries = sequenceResults.map((r:any) => ({ name: r.name, base: r.points ?? 0, after: r.points ?? 0 }));
        const totalBefore = entries.reduce((acc:any, e:any) => acc + (e.base || 0), 0);
        // collect pending bail actions for this owner (if any) to include in the line summary
        let extraActions3: string[] = [];
        try {
          const pending3 = (pendingLineBailActionsRef.current || []).filter((p) => p.owner === owner);
          if (pending3 && pending3.length) {
            for (const p of pending3) {
              if (p.cardName) extraActions3.push(`Card: ${p.cardName}`);
              if (p.target) extraActions3.push(`Target: ${p.target}`);
              if (typeof p.amount !== 'undefined') extraActions3.push(`Amount: ${p.amount ?? 0}`);
              if (p.instant) extraActions3.push(`Type: Instant`);
              if (p.actions && p.actions.length) extraActions3.push(...p.actions.map((a) => `${a}`));
            }
            pendingLineBailActionsRef.current = (pendingLineBailActionsRef.current || []).filter((p) => p.owner !== owner);
          }
        } catch (e) { console.warn('collect pending bail actions error', e); }
        setLineScoreModal({ open: true, entries, multiplier: 1, totalBefore, totalAfter: totalBefore, performer: performerCard ? { name: performerCard.name, imageUrl: (performerCard as any).imageUrl } : undefined, actions: extraActions3.length ? extraActions3 : undefined });
      } catch(e) {}
      finalizeSequence(performerId, obstacleId, owner);
      performingTricksRef.current = null;
    } catch (err) {
      console.error("Error in doTrick:", err);
      appendLog("Error resolving trick sequence — action aborted");
      // ensure UI state is consistent
      setFlipModal({ open: false });
      setState((s) => ({ ...s, trickLine: [], landedTricks: [] }));
      performingTricksRef.current = null;
    }
  }

  async function handleTrickLandedImmediate(trick: RuntimeCard & TrickCard, heads: number, owner: 'player' | 'opponent' = 'player') {
    // For some cards, immediate landed effects are applied (draws, searching, adding to line)
    // We'll implement a mapping by name for the most important cases.
    const name = trick.name;
    if (name === "Double Lazer Flip") {
      if (owner === 'player') drawCard(); else setTimeout(() => opponentDraw(), 0);
      appendLog(`${name} effect: drew 1 card from deck (${owner})`);
    }

    // 360 Flip: if >=2 heads landed, allow player to search deck for 1 trick and add it to the END of the current line immediately
    if (name === "360 Flip") {
      if (heads >= 2) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('deck', 'trick', '360 Flip — Select a trick to add to the END of the current line');
            if (picked) {
              // Enforce Mega Ramp: if active obstacle is Mega Ramp and there are already 2 tricks, return picked to hand instead
              const activeObs = (state.playerObstacles || []).length ? state.playerObstacles[state.playerObstacles.length - 1] : null;
              if (activeObs && String(activeObs.name).toUpperCase().includes('MEGA RAMP') && state.trickLine.length >= 2) {
                // return picked to hand
                setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
                appendLog(`${name} effect: Cannot add ${picked.name} — Mega Ramp allows only 2 tricks. Returned to hand.`);
                await delay(120);
              } else {
                setState((s) => {
                  // prevent adding if trick line is already at max
                  if ((s.trickLine || []).length >= 5) {
                    // return picked to player's hand instead
                    return { ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState;
                  }
                  return { ...s, trickLine: [...s.trickLine, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState;
                });
                // if there's an active performing snapshot, push into it so this trick will be performed immediately in the current sequence
                try { if (performingTricksRef.current) performingTricksRef.current.push(picked); } catch (e) {}
                if (state.trickLine.length >= 5) appendLog(`${name} effect: Cannot add ${picked.name} �� Trick line is full. Returned to hand.`);
                else appendLog(`${name} effect: Added ${picked.name} to end of line`);
                await delay(120);
              }
            } else appendLog(`${name} effect: No trick selected`);
          } catch (e) { console.warn('360 Flip pick error', e); }
        } else {
          // opponent: simulate by picking from deck or discard
          const got = pickCardFromOpponentDeckOrDiscard('trick');
          if (!got) appendLog(`${name} (opponent) effect: No trick available`);
          else appendLog(`${name} (opponent) effect: Added ${got.name} to end of line`);
        }
      }
      return;
    }

    // Frontside Flip: if 2 heads landed, add 1 obstacle from your deck or discard to hand
    if (name === "Frontside Flip") {
      if (heads >= 2) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('both', 'obstacle', 'Frontside Flip — Select an obstacle to add');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand (${owner})`);
              await delay(120);
            } else appendLog(`${name} effect: No obstacle selected`);
          } catch (e) { console.warn('Frontside Flip pick error', e); }
        } else {
          const got = pickCardFromOpponentDeckOrDiscard('obstacle');
          if (!got) appendLog(`${name} (opponent) effect: No obstacle available`);
          else {
            setState((s) => ({ ...s, opponentHand: [...s.opponentHand, got], opponentDeck: s.opponentDeck.filter((c) => c.uniqueId !== got.uniqueId), opponentDiscard: s.opponentDiscard.filter((c) => c.uniqueId !== got.uniqueId) } as GameState));
            appendLog(`${name} (opponent) effect: Added ${got.name} to hand`);
          }
        }
      }
      return;
    }

    // Impossible: if 2 heads landed, search deck for 1 obstacle and add to hand (immediate)
    if (name === "Impossible") {
      if (heads >= 2) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('both', 'obstacle', 'Impossible - Select an obstacle to add');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId), playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand`);
              await delay(120);
            } else appendLog(`${name} effect: No obstacle selected`);
          } catch (e) { console.warn('Impossible pick error', e); }
        } else {
          const got = pickCardFromOpponentDeckOrDiscard('obstacle');
          if (!got) appendLog(`${name} (opponent) effect: No obstacle available`);
        }
      }
    }

    // Kickflip - Late Shove: immediate prompt to add Kickflip/Pop Shove It from deck/discard when landed
    if (name === "Kickflip - Late Shove") {
      if (heads > 0) {
        if (owner === 'player') {
          try {
            // prioritize discard first so players can fetch from discard pile
            const discard = state.playerDiscard ?? [];
            const deck = state.playerDeck ?? [];
            const k1 = discard.find((c) => String(c.name).toUpperCase().trim() === 'KICKFLIP') ?? deck.find((c) => String(c.name).toUpperCase().trim() === 'KICKFLIP') ?? null;
            const k2 = discard.find((c) => String(c.name).toUpperCase().trim() === 'POP SHOVE IT') ?? deck.find((c) => String(c.name).toUpperCase().trim() === 'POP SHOVE IT') ?? null;
            if (!k1 && !k2) {
              await showCenterAlert('No Kickflip or Pop Shove It found in your deck or discard', 'Not Found');
              appendLog('Kickflip - Late Shove: No matching cards');
            } else {
              if (k1) {
                const add = await openConfirm(`Add ${k1.name} to your hand from deck/discard?`, 'Kickflip - Late Shove', 'Add', 'No');
                if (add) {
                    try { if (k1.type !== 'trick') removePlayerCardByUniqueId(k1.uniqueId); } catch {}
                    setState((s) => ({ ...s, playerHand: [...s.playerHand, k1] } as GameState));
                    appendLog(`Kickflip - Late Shove: fetched ${k1.name}`);
                }
              }
              if (k2) {
                const add2 = await openConfirm(`Add ${k2.name} to your hand from deck/discard?`, 'Kickflip - Late Shove', 'Add', 'No');
                if (add2) {
                    try { if (k2.type !== 'trick') removePlayerCardByUniqueId(k2.uniqueId); } catch {}
                    setState((s) => ({ ...s, playerHand: [...s.playerHand, k2] } as GameState));
                    appendLog(`Kickflip - Late Shove: fetched ${k2.name}`);
                }
              }
            }
          } catch (err) { console.error('Kickflip immediate error', err); }
        } else {
          // opponent: simulate by drawing
          setTimeout(() => opponentDraw(), 0);
          appendLog('Kickflip - Late Shove: opponent effect simulated');
        }
      }
    }
    if (name === "Varial Kickflip") {
      // add 1 bail to opponent skater
      if (owner === 'player') {
        if (state.opponentSkaters.length) {
          const target = await openSkaterTarget('opponent', 'Select Opponent Skater to Add 1 Bail');
          if (target) {
            if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 1);
            else applyBailToSkaterById('opponent', target, 1);
          }
          else appendLog('No target selected for Varial Kickflip');
        } else {
          await showCenterAlert('No Opponent Skaters to Target for Bail Damage', 'No target');
          appendLog('Varial Kickflip: No Opponent Skaters to Target');
        }
      } else {
        if (state.playerSkaters.length) applyBailToSkater('player', 0, 1);
        else { await showCenterAlert('No Your Skaters to Target for Bail Damage', 'No target'); appendLog('Varial Kickflip: No Your Skaters to Target'); }
      }
    }
    if (name === "Backside Tailslide") {
      if (owner === 'player') {
        if (state.opponentSkaters.length) {
          const target = await openSkaterTarget('opponent', 'Select Opponent Skater to Add 2 Bail');
          if (target) {
            if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 2);
            else applyBailToSkaterById('opponent', target, 2);
          }
          else appendLog('No target selected for Backside Tailslide');
        } else {
          await showCenterAlert('No Opponent Skaters to Target for Bail Damage', 'No target');
          appendLog('Backside Tailslide: No Opponent Skaters to Target');
        }
      } else {
        if (state.playerSkaters.length) applyBailToSkater('player', 0, 2);
        else { await showCenterAlert('No Your Skaters to Target for Bail Damage', 'No target'); appendLog('Backside Tailslide: No Your Skaters to Target'); }
      }
    }
    if (name === "Bluntslide") {
      // applies to each opponent skater
      if (owner === 'player') {
        if (state.opponentSkaters.length) state.opponentSkaters.forEach((_, idx) => applyBailToSkater('opponent', idx, 1));
        else { await showCenterAlert('No Opponent Skaters to Target for Bail Damage', 'No target'); appendLog('Bluntslide: No Opponent Skaters to Target'); }
      } else {
        if (state.playerSkaters.length) state.playerSkaters.forEach((_, idx) => applyBailToSkater('player', idx, 1));
        else { await showCenterAlert('No Your Skaters to Target for Bail Damage', 'No target'); appendLog('Bluntslide: No Your Skaters to Target'); }
      }
    }
    if (name === "Japan Air") {
      // Japan Air: if any heads on the coin flip, search your deck for 1 trick card and add it to your hand.
      if (heads >= 1) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('deck', 'trick', 'Japan Air — Select a trick to add');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId) } as any));
              appendLog(`${name} effect: added ${picked.name} to hand (${owner})`);
              await delay(120);
            } else {
              appendLog(`${name} effect: No trick selected (${owner})`);
            }
          } catch (e) { console.warn('Japan Air pick error', e); }
        } else {
          // opponent: simulate by finding the first trick in opponent deck and adding it to their hand
          setState((s) => {
            const deckCopy = [...s.opponentDeck];
            const idx = deckCopy.findIndex((c) => c.type === 'trick');
            if (idx !== -1) {
              const card = deckCopy.splice(idx, 1)[0];
              return { ...s, opponentDeck: deckCopy, opponentHand: [...s.opponentHand, card] } as any;
            }
            return s;
          });
          appendLog(`${name} (opponent) effect: Opponent fetched a trick`);
        }
      } else {
        appendLog(`${name} effect: No heads rolled — no effect`);
      }
    }

    if (name === "Dark Slide") {
      // Dark Slide: If at least 1 head landed, search your deck for 1 trick and add to hand.
      if (heads >= 1) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('deck', 'trick', 'Dark Slide — Select a TRICK from your deck to add to hand', false);
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDeck: s.playerDeck.filter((c) => c.uniqueId !== picked.uniqueId) } as any));
              appendLog(`${name} effect: added ${picked.name} to hand (${owner})`);
              await delay(120);
            } else {
              appendLog(`${name} effect: No trick selected`);
            }
          } catch (e) { console.warn('Dark Slide pick error', e); }
        } else {
          // opponent: simulate by fetching first trick from opponent deck
          setState((s) => {
            const deckCopy = [...s.opponentDeck];
            const idx = deckCopy.findIndex((c) => c.type === 'trick');
            if (idx !== -1) {
              const card = deckCopy.splice(idx, 1)[0];
              return { ...s, opponentDeck: deckCopy, opponentHand: [...s.opponentHand, card] } as any;
            }
            return s;
          });
          appendLog(`${name} (opponent) effect: Opponent fetched a trick`);
        }
      } else {
        appendLog(`${name} effect: No heads - no effect`);
      }
    }

    // Inward Heelflip: if 1 head landed, add 1 bail to an opponent skater; if 2 heads, also draw 1 card
    if (name === "Inward Heelflip") {
      if (heads >= 1) {
        if (owner === 'player') {
          if (state.opponentSkaters.length) {
            const target = await openSkaterTarget('opponent', 'Select Opponent Skater to Add 1 Bail');
            if (target) {
              if (state.playerSkaters.find((s) => s.uniqueId === target)) applyBailToSkaterById('player', target, 1);
              else applyBailToSkaterById('opponent', target, 1);
            }
            else appendLog('No target selected for Inward Heelflip');
          } else {
            await showCenterAlert('No Opponent Skaters to Target for Bail Damage', 'No target');
            appendLog('Inward Heelflip: No Opponent Skaters to Target');
          }
        } else {
          // opponent landed: apply to player's first skater if exists
          if (state.playerSkaters.length) applyBailToSkater('player', 0, 1);
        }
      }
      if (heads >= 2) {
        if (owner === 'player') {
          drawCard();
          appendLog(`${name} effect: Drew 1 card (${owner})`);
        } else {
          setTimeout(() => opponentDraw(), 0);
          appendLog(`${name} (opponent) effect: Drew 1 card`);
        }
      }
    }

    // Additional trick effects added: Crooked Grind, Backside 180, 50-50, Stalefish, Boneless, Backflip to Handstand Grind, Indy Grab

    // Crooked Grind: if 2 heads landed, add 1 trick from your deck or discard pile to hand
    if (name === "Crooked Grind") {
      if (heads >= 2) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('both', 'trick', 'Crooked Grind — Select a trick to add', false, false, false);
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand`);
            } else appendLog(`${name} effect: No trick selected`);
          } catch (e) { console.warn('Crooked Grind pick error', e); }
        } else {
          // opponent: attempt to fetch a trick programmatically
          const got = pickCardFromOpponentDeckOrDiscard('trick');
          if (!got) appendLog(`${name} (opponent) effect: No trick available to fetch`);
        }
      }
    }

    // Backside 180: if 3 heads, add 1 card from your deck or discard pile to hand (can be played this turn)
    if (name === "Backside 180") {
      if (heads >= 3) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('both', 'any', 'Backside 180 ��� Select a card to add (usable this turn)');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand (playable this turn)`);
            } else appendLog(`${name} effect: No card selected`);
          } catch (e) { console.warn('Backside 180 pick error', e); }
        } else {
          const got = pickCardFromOpponentDeckOrDiscard('any');
          if (!got) appendLog(`${name} (opponent) effect: No card available to fetch`);
        }
      }
    }

    // 50-50: if 3 heads are landed, draw 2 cards
    if (name === "50-50") {
      if (heads >= 3) {
        if (owner === 'player') {
          const r1 = drawCard(); const r2 = drawCard();
          appendLog(`${name} effect: Drew 2 cards (${owner}): ${getCardName(r1)}, ${getCardName(r2)}`);
        } else {
          setTimeout(() => opponentDraw(), 0); setTimeout(() => opponentDraw(), 40);
          appendLog(`${name} (opponent) effect: Opponent drew 2 cards`);
        }
      }
    }

    // Stalefish: if landed, search your deck or discard pile for 1 bail or 1 search card
  if (name === "Stalefish") {
    // only trigger when the trick actually landed (at least one head)
    if (heads >= 1) {
      if (owner === 'player') {
        try {
          const prevTypes = pickSelectedTypes.slice();
          // Mark a pick activator so openPicker preserves our programmatic filters immediately
          try { pickActivatorRef.current = trick; setPickActivator(trick); } catch (e) {}
          try { setPickSelectedTypes(['bail','search']); } catch (e) {}
          // small delay to ensure pick modal reads the programmatic filter reliably
          try { await delay(20); } catch (e) {}
          const picked = await openPicker('both', 'any', 'Stalefish — Select 1 BAIL or SEARCH card', false);
          // clear activator and restore previous filters
          try { pickActivatorRef.current = null; setPickActivator(null); } catch (e) {}
          try { setPickSelectedTypes(prevTypes); } catch (e) {}
          if (picked) {
            // ensure picked is bail or search
            if (picked.type === 'bail' || picked.type === 'search') {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand`);
            } else {
              appendLog(`${name} effect: Selected card was not bail or search`);
            }
          } else appendLog(`${name} effect: No card selected`);
        } catch (e) { console.warn('Stalefish pick error', e); }
      } else {
        // opponent: try bail first, else search
        let ok = pickCardFromOpponentDeckOrDiscard('bail');
        if (!ok) ok = pickCardFromOpponentDeckOrDiscard('search');
        if (!ok) appendLog(`${name} (opponent) effect: No bail or search available`);
      }
    }
  }

    // Boneless: if 2 heads, add 1 card from DISCARD pile to hand
    if (name === "Boneless") {
      if (heads >= 2) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('discard', 'any', 'Boneless - Select a card from your DISCARD to add');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked], playerDiscard: s.playerDiscard.filter((c) => c.uniqueId !== picked.uniqueId) } as GameState));
              appendLog(`${name} effect: Added ${picked.name} from discard to hand`);
            } else appendLog(`${name} effect: No card selected`);
          } catch (e) { console.warn('Boneless pick error', e); }
        } else {
          // opponent: pick from opponentDiscard only
          let got: RuntimeCard | null = null;
          setState((s) => {
            const disc = [...s.opponentDiscard];
            const idx = disc.length ? 0 : -1;
            if (idx !== -1) { got = disc.splice(idx, 1)[0]; return { ...s, opponentDiscard: disc, opponentHand: [...s.opponentHand, got] } as GameState; }
            return s;
          });
          if (!got) appendLog(`${name} (opponent) effect: No card available in opponent discard`);
        }
      }
    }

    // Handstand Grind: UNSEARCHABLE trick — if landed, add 1 card from deck or discard pile to hand
  if (name === "Handstand Grind") {
    if (heads > 0) {
      if (owner === 'player') {
        try {
          const picked = await openPicker('both', 'any', 'Handstand Grind — Select a card to add', false);
          if (picked) {
            setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] } as GameState));
            appendLog(`${name} effect: Added ${picked.name} to hand`);
          } else appendLog(`${name} effect: No card selected`);
        } catch (e) { console.warn('Handstand pick error', e); }
      } else {
        const got = pickCardFromOpponentDeckOrDiscard('any');
        if (!got) appendLog(`${name} (opponent) effect: No card available to fetch`);
      }
    }
  }

    // Indy Grab: if landed, add 1 trick from deck to hand
    if (name === "Indy Grab") {
      // Indy Grab requires 3+ heads to trigger its effect
      if (heads >= 3) {
        if (owner === 'player') {
          try {
            const picked = await openPicker('both', 'trick', 'Indy Grab ��� Select a trick from deck or discard');
            if (picked) {
              setState((s) => ({ ...s, playerHand: [...s.playerHand, picked] } as GameState));
              appendLog(`${name} effect: Added ${picked.name} to hand`);
            } else appendLog(`${name} effect: No trick selected`);
          } catch (e) { console.warn('Indy Grab pick error', e); }
        } else {
          const got = pickCardFromOpponentDeckOrDiscard('trick');
          if (!got) appendLog(`${name} (opponent) effect: No trick available to fetch`);
        }
      }
    }

    // Many other effects are processed at finalizeSequence where we have landedTricks array
  }

  function finalizeSequence(performerId: string | null = null, obstacleId: string | null = null, owner: 'player' | 'opponent' = 'player') {
    // compute scoring and complex trick effects that depend on the full landedTricks array
    // collect post-effects here so the async processor outside setState can access them
    let postEffects: any[] = [];
    // manualBonusAfter needs to be visible outside setState for post-effects processing
    let manualBonusAfter = 0;
    // ensure flip modal is closed to avoid it sticking on screen
    try { setFlipModal({ open: false }); if (flipSafetyTimerRef.current) { clearTimeout(flipSafetyTimerRef.current); flipSafetyTimerRef.current = null; } } catch {}
    setState((s) => {
      let total = 0;
      const landed = s.landedTricks;

      // determine performing skater index and obstacle used based on owner
      let skIndex = -1;
      if (performerId) {
        skIndex = owner === 'player' ? s.playerSkaters.findIndex((sk) => sk.uniqueId === performerId) : s.opponentSkaters.findIndex((sk) => sk.uniqueId === performerId);
      }
      if (skIndex === -1) skIndex = 0;
      const skaterPerforming = owner === 'player' ? s.playerSkaters[skIndex] : s.opponentSkaters[skIndex];

      let usedObstacle: RuntimeCard | null = null;
      if (obstacleId) usedObstacle = owner === 'player' ? s.playerObstacles.find((o) => o.uniqueId === obstacleId) ?? null : s.opponentObstacles.find((o) => o.uniqueId === obstacleId) ?? null;
      // fallback to last obstacle if none chosen
      if (!usedObstacle) {
        const obsArr = owner === 'player' ? s.playerObstacles : s.opponentObstacles;
        if (obsArr.length) usedObstacle = obsArr[obsArr.length - 1];
      }

      // base points
      for (const t of landed) total += (t as any).points ?? 0;

      // capture total before multipliers for summary
      const totalBefore = total;

      // some trick effects need to be applied after multiplier (e.g., manual adds special points after multipliers)
      manualBonusAfter = 0;

      // handle special trick effects that modify total or cause card draws/searches
      // We'll collect any async post-effects (prompts) to run after state update
      // postEffects captured from outer scope
      // iterate landed tricks and apply name-based rules
      landed.forEach((t) => {
        const name = t.name;
        // draw / search effects - apply to respective owner

        // effects that search deck for obstacle/trick - approximate by searching owner's deck
        if (name === "Impossible") {
          const found = owner === 'player' ? searchPlayerDeckByType("obstacle") : null; // opponent searching could be implemented later
          if (found) {
            setTimeout(() => {
              setState((prev) => ({ ...prev, playerHand: [...prev.playerHand, found] }));
              appendLog(`${name} effect: found obstacle ${found.name} from deck and added to ${owner} hand`);
            }, 0);
          }
        }




        if (name === "Double Kickflip") {
          // add 1 trick point to the line (before multipliers) only if that landing had 2 heads
          const landedHeads = (t as any).__landedHeads ?? 0;
          if (landedHeads >= 2) {
            total += 1;
          }
        }

        if (name === "Bigspin Heelflip") {
          // add 1 point to the line for each trick landed, before multipliers
          total += landed.length;
        }

        if (name === "Manual") {
          // if manual had a landed trick immediately before and after it in the landed sequence, add 2 special points AFTER multipliers
          const idx = landed.findIndex((x) => x.uniqueId === t.uniqueId);
          if (idx > 0 && idx < landed.length - 1) {
            manualBonusAfter += 2;
            appendLog(`Manual effect: +2 special points will be applied after multipliers (${owner})`);
          }
        }

        // Kickflip - Late Shove handled as immediate effect in handleTrickLandedImmediate to pause the line for player prompts
      });

      // Chris Joslin bonus +1 per landed trick for team if present (owner specific)
      const hasCJ = owner === 'player' ? s.playerSkaters.some((sk) => sk.name === "Chris Joslin") : s.opponentSkaters.some((sk) => sk.name === "Chris Joslin");
      if (hasCJ && landed.length) total += landed.length;

      // Check Small Ledge trigger: if the usedObstacle is a Small Ledge and it is armed and 3+ tricks landed, enqueue draw effect for its owner
      try {
        // Small Ledge: trigger whenever 3+ tricks land on this obstacle (no longer limited to "armed" / once-per-turn)
        if (usedObstacle && (usedObstacle as any).name === 'Small Ledge' && (landed || []).length >= 3) {
          const isPlayerOwned = !!s.playerObstacles.find((o) => o.uniqueId === (usedObstacle as any).uniqueId);
          postEffects.push({ type: 'small_ledge', owner: isPlayerOwned ? 'player' : 'opponent', obstacleId: (usedObstacle as any).uniqueId });
          appendLog(`${usedObstacle.name} triggered: 3+ tricks landed — will draw 2 cards for ${isPlayerOwned ? 'player' : 'opponent'}`);
        }
      } catch (e) {}

      // multiplier from used obstacle vs performing skater style match
      let mult = 1;
      if (skaterPerforming) {
        const sk: any = skaterPerforming as any;
        if (usedObstacle) {
          const ob: any = usedObstacle as any;
          const skTypes = (String(sk.style ?? '')).split('/').map((s:any) => s.trim()).filter(Boolean);
          const obTypes = (String(ob.style ?? '')).split('/').map((s:any) => s.trim()).filter(Boolean);
          // If any skater style matches any obstacle style, apply multiplier
          if (skTypes.some((t:any) => obTypes.includes(t))) {
            if ((ob.effect ?? "").includes("X4")) mult = 4;
            else if ((ob.effect ?? "").includes("X3")) mult = 3;
            else if ((ob.effect ?? "").includes("X2")) mult = 2;
            appendLog(`${sk.name} + ${ob.name} = ${mult}x multiplier! (${owner})`);
          }
          // Rodney Mullen: +2 to all Freestyle tricks
          if (sk.name === "Rodney Mullen" && obTypes.includes("F")) {
            total += landed.length * 2;
            appendLog(`${sk.name} bonus: +2 per Freestyle trick applied`);
          }
          // Danny Way: X2 multiplier on vert
          if (sk.name === "Danny Way" && obTypes.includes("V")) {
            mult *= 2;
            appendLog(`${sk.name} bonus: X2 on vert applied`);
          }
        }
      }

      // Jamie Thomas: if his damaged flag is set, double points for his skater
      if ((owner === 'player' ? s.playerSkaters : s.opponentSkaters).some((sk) => (sk as any).__jamieDamagedMultiplier)) {
        mult *= 2;
        appendLog(`Jamie Thomas effect: X2 multiplier applied`);
        // clear flags
        if (owner === 'player') s.playerSkaters = s.playerSkaters.map((sk) => ({ ...(sk as any), __jamieDamagedMultiplier: false }));
        else s.opponentSkaters = s.opponentSkaters.map((sk) => ({ ...(sk as any), __jamieDamagedMultiplier: false }));
      }

      total *= mult;
      // Apply The Lyon 25 post-multiplier bonus: +1 after multipliers per landed trick when usedObstacle is The Lyon 25
      let lyon25Bonus = 0;
      try {
        if (usedObstacle && (usedObstacle as any).name === 'The Lyon 25') {
          lyon25Bonus = (landed || []).length;
          if (lyon25Bonus > 0) {
            manualBonusAfter += lyon25Bonus;
            appendLog(`${usedObstacle.name} effect: +${lyon25Bonus} post-multiplier point(s) applied`);
            postEffects.push({ type: 'lyon25', amount: lyon25Bonus });
          }
        }
      } catch (e) {}

      // Apply Flat on a Vert Ramp post-multiplier bonus: +1 after multipliers per landed trick when usedObstacle is Flat on a Vert Ramp
      try {
        if (usedObstacle && ((usedObstacle as any).name === 'Flat on a Vert Ramp' || (usedObstacle as any).name === 'Flatground on a Vert Ramp')) {
          const flatBonus = (landed || []).length;
          if (flatBonus > 0) {
            manualBonusAfter += flatBonus;
            appendLog(`${usedObstacle.name} effect: +${flatBonus} post-multiplier point(s) applied`);
            postEffects.push({ type: 'flat_on_vert', amount: flatBonus });
          }
        }
      } catch (e) {}

      // apply post-multiplier special points (e.g., Manual and Lyon 25)
      if (manualBonusAfter) {
        total += manualBonusAfter;
        appendLog(`Applied ${manualBonusAfter} special points after multipliers`);
      }

      // Prepare a per-trick summary for UI modal (base and after-multiplier values)
      try {
        // collect pre/post adjustments per trick and global bonuses
        const preBonusById: Record<string, number> = {};
        const postBonusById: Record<string, number> = {};
        let globalBonuses: { name: string; amount: number }[] = [];

        // Re-evaluate landed tricks to extract which added pre/post bonuses
        (landed || []).forEach((t) => {
          const name = t.name;
          const uid = (t as any).uniqueId;
          // Double Kickflip: +1 trick point before multipliers if 2 heads
          if (name === "Double Kickflip") {
            const landedHeads = (t as any).__landedHeads ?? 0;
            if (landedHeads >= 2) {
              preBonusById[uid] = (preBonusById[uid] || 0) + 1;
            }
          }
          // Bigspin Heelflip: add 1 point for each trick landed (before multipliers)
          if (name === "Bigspin Heelflip") {
            preBonusById[uid] = (preBonusById[uid] || 0) + (landed ? landed.length : 0);
          }
          // Manual handled earlier as post-multiplier; tracked in manualBonusAfter
          // Other trick-specific pre/post adjustments may be added here in future
        });

        // Capture global bonuses applied earlier (e.g., Chris Joslin, Rodney Mullen)
        const hasCJ = owner === 'player' ? s.playerSkaters.some((sk) => sk.name === "Chris Joslin") : s.opponentSkaters.some((sk) => sk.name === "Chris Joslin");
        if (hasCJ && landed.length) globalBonuses.push({ name: 'Chris Joslin bonus', amount: landed.length });
        if (skaterPerforming) {
          const sk: any = skaterPerforming as any;
          if (usedObstacle) {
            const ob: any = usedObstacle as any;
            const skType = sk.style ?? "";
            const obTypes = (ob.style ?? "").split("/");
            if (sk.name === "Rodney Mullen" && obTypes.includes("F")) {
              globalBonuses.push({ name: 'Rodney Mullen bonus', amount: landed.length * 2 });
            }
          }
        }

        // base per-trick entries
        const entries: { name: string; base: number; after: number }[] = [];
        (landed || []).forEach((t) => {
          const base = ((t as any).points ?? 0);
          const after = base * mult;
          entries.push({ name: t.name, base, after });
          const uid = (t as any).uniqueId;
          // if this trick had a pre-multiplier bonus, include as separate line item
          const pre = preBonusById[uid] ?? 0;
          if (pre > 0) entries.push({ name: `${t.name} (pre-multiplier bonus)`, base: pre, after: pre * mult });
          // if this trick had a post-multiplier bonus (rare), include it
          const post = postBonusById[uid] ?? 0;
          if (post > 0) entries.push({ name: `${t.name} (post-multiplier bonus)`, base: 0, after: post });
        });

        // include global bonuses as separate pre-multiplier entries
        for (const gb of globalBonuses) {
          entries.push({ name: gb.name, base: gb.amount, after: gb.amount * mult });
        }

        // if Manual added bonus after multipliers, include it as a separate line in the summary
        if (manualBonusAfter) entries.push({ name: 'Manual (post-multiplier)', base: 0, after: manualBonusAfter });
        // if Lyon 25 provided post-multiplier points, show them separately
        if (typeof lyon25Bonus !== 'undefined' && lyon25Bonus > 0) entries.push({ name: 'The Lyon 25 (post-multiplier)', base: 0, after: lyon25Bonus });

        lineSummaryRef.current = { entries, multiplier: mult, totalBefore, totalAfter: total, performer: skaterPerforming ? { name: (skaterPerforming as any).name, imageUrl: (skaterPerforming as any).imageUrl } : undefined };
      } catch (err) { lineSummaryRef.current = null; }

      if (skaterPerforming) {
        if (owner === 'player') {
          let playerSkaters = [...s.playerSkaters];
          // find index again (in case state mutated)
          const idx = playerSkaters.findIndex((p) => p.uniqueId === (skaterPerforming as any).uniqueId);
          const finalIdx = idx === -1 ? 0 : idx;
          const t = { ...playerSkaters[finalIdx] } as any;
          t.currentPoints = (t.currentPoints ?? 0) + total;
          playerSkaters[finalIdx] = t;
          appendLog(`${t.name} earns ${total} points! (${t.currentPoints}/25)`);

          // handle pro transition
          if ((t.currentPoints ?? 0) >= 25) {
            appendLog(`${t.name} turned PRO!`);
            try { playSfx('pro'); } catch {}
            playerSkaters.splice(finalIdx, 1);
            if (usedObstacle) {
              setTimeout(() => appendLog(`${usedObstacle.name} taken by ${t.name} as they turn pro`), 0);
              s.playerObstacles = s.playerObstacles.filter((o) => o.uniqueId !== (usedObstacle as any).uniqueId);
            }
            const proCard = { ...t, isPro: true, turnedProWith: usedObstacle ? (usedObstacle as any).name : undefined } as any;
            const newPro = [...s.playerProSkaters, proCard];
            // trigger pro popup after state updates
            setTimeout(() => { try { setProPopup({ open: true, skater: proCard, obstacle: usedObstacle }); try { playFanfare(); playSfx('pro'); } catch {} } catch {} }, 0);
            const next: GameState = {
              ...s,
              playerSkaters,
              playerObstacles: s.playerObstacles,
              playerProSkaters: newPro,
              trickLine: [],
              landedTricks: [],
            };
            const usedTricks = [...landed];
            setTimeout(() => moveToPlayerDiscard(usedTricks), 0);
            return next;
          }

          // move landed tricks to discard
          const usedTricks = [...landed];
          const next: GameState = {
            ...s,
            trickLine: [],
            landedTricks: [],
            playerSkaters,
          };
          setTimeout(() => moveToPlayerDiscard(usedTricks), 0);
          return next;
        } else {
          // opponent scoring
          let opponentSkaters = [...s.opponentSkaters];
          const idx = opponentSkaters.findIndex((p) => p.uniqueId === (skaterPerforming as any).uniqueId);
          const finalIdx = idx === -1 ? 0 : idx;
          const t = { ...opponentSkaters[finalIdx] } as any;
          t.currentPoints = (t.currentPoints ?? 0) + total;
          opponentSkaters[finalIdx] = t;
          appendLog(`Opponent ${t.name} earns ${total} points! (${t.currentPoints}/25)`);

          if ((t.currentPoints ?? 0) >= 25) {
            appendLog(`Opponent ${t.name} turned PRO!`);
            try { playSfx('pro'); } catch {}
            opponentSkaters.splice(finalIdx, 1);
            if (usedObstacle) {
              setTimeout(() => appendLog(`${usedObstacle.name} taken by ${t.name} as they turn pro`), 0);
              s.opponentObstacles = s.opponentObstacles.filter((o) => o.uniqueId !== (usedObstacle as any).uniqueId);
            }
            const proCard = { ...t, isPro: true, turnedProWith: usedObstacle ? (usedObstacle as any).name : undefined } as any;
            const newPro = [...s.opponentProSkaters, proCard];
            // show pro popup for opponent as well
            setTimeout(() => { try { setProPopup({ open: true, skater: proCard, obstacle: usedObstacle }); try { playFanfare(); playSfx('pro'); } catch {} } catch {} }, 0);
            const next: GameState = {
              ...s,
              opponentSkaters,
              opponentObstacles: s.opponentObstacles,
              opponentProSkaters: newPro,
              trickLine: [],
              landedTricks: [],
            };
            const usedTricks = [...landed];
            setTimeout(() => moveToOpponentDiscard(usedTricks), 0);
            return next;
          }

          const usedTricks = [...landed];
          const next: GameState = {
            ...s,
            trickLine: [],
            landedTricks: [],
            opponentSkaters,
          };
          setTimeout(() => moveToOpponentDiscard(usedTricks), 0);
          return next;
        }
      }

      // if no skater performing just clear landed tricks
      return { ...s, trickLine: [], landedTricks: [] } as GameState;
    });
  // if manual added bonus points after multiplier, enqueue a popup to inform player
  if (manualBonusAfter) {
    postEffects.push({ type: 'manual_popup', amount: manualBonusAfter });
  }
  // open a scoring summary modal shortly after finalization so the user can inspect the breakdown
  setTimeout(() => {
      try {
        const cur = lineSummaryRef.current;
        if (cur) {
          // gather any pending bail actions that occurred during this trick sequence for this owner
          let extraActions: string[] = [];
          try {
            const pending = (pendingLineBailActionsRef.current || []).filter((p) => p.owner === owner);
            if (pending && pending.length) {
              for (const p of pending) {
                if (p.cardName) extraActions.push(`Card: ${p.cardName}`);
                if (p.target) extraActions.push(`Target: ${p.target}`);
                if (typeof p.amount !== 'undefined') extraActions.push(`Amount: ${p.amount ?? 0}`);
                if (p.instant) extraActions.push(`Type: Instant`);
                if (p.actions && p.actions.length) extraActions.push(...p.actions.map((a) => `${a}`));
              }
              // remove consumed pending entries for this owner
              pendingLineBailActionsRef.current = (pendingLineBailActionsRef.current || []).filter((p) => p.owner !== owner);
            }
          } catch (e) { console.warn('collect pending bail actions error', e); }

          setLineScoreModal({ open: true, entries: cur.entries, multiplier: cur.multiplier, totalBefore: cur.totalBefore, totalAfter: cur.totalAfter, performer: cur.performer, actions: extraActions.length ? extraActions : undefined });
        }
      } catch (err) {}
    }, 80);

    // process any collected async post-effects (prompts) after state update
    (async () => {
      try {
        if (!postEffects || !postEffects.length) return;
        for (const pe of postEffects) {
          if (pe.type === 'manual_popup') {
            try { await showCenterAlert(`${pe.amount} points were added to the line after multipliers due to the manual.`, 'Manual'); } catch {}
          } else if (pe.type === 'lyon25') {
            try { await showCenterAlert(`${pe.amount} point(s) were added to the line after multipliers due to The Lyon 25.`, 'The Lyon 25'); } catch {}
          } else if (pe.type === 'flat_on_vert') {
            try { await showCenterAlert(`${pe.amount} point(s) were added to the line after multipliers due to ${'Flat on a Vert Ramp'}.`, 'Flat on a Vert Ramp'); } catch {}
          } else if (pe.type === 'kickflip_notify') {
            try { await showCenterAlert('No Kickflip or Pop Shove It found in your deck or discard', 'Not Found'); } catch {}
          } else if (pe.type === 'kickflip') {
            const k1 = pe.k1 as RuntimeCard | null;
            const k2 = pe.k2 as RuntimeCard | null;
            if (k1) {
              try {
                const add = await openConfirm(`Add ${k1.name} to your hand from deck/discard?`, 'Kickflip - Late Shove', 'Add', 'No');
                if (add) {
                    try { if (k1.type !== 'trick') removePlayerCardByUniqueId(k1.uniqueId); } catch {}
                    setTimeout(() => setState((s) => ({ ...s, playerHand: [...s.playerHand, k1] } as GameState)), 0);
                    appendLog(`Kickflip - Late Shove: fetched ${k1.name}`);
                }
              } catch (err) { console.error('kickflip add k1 error', err); }
            }
            if (k2) {
              try {
                const add2 = await openConfirm(`Add ${k2.name} to your hand from deck/discard?`, 'Kickflip - Late Shove', 'Add', 'No');
                if (add2) {
                    try { removePlayerCardByUniqueId(k2.uniqueId); } catch {}
                    setTimeout(() => setState((s) => ({ ...s, playerHand: [...s.playerHand, k2] } as GameState)), 0);
                    appendLog(`Kickflip - Late Shove: fetched ${k2.name}`);
                }
              } catch (err) { console.error('kickflip add k2 error', err); }
            }
          } else if (pe.type === 'small_ledge') {
            try {
              if (pe.owner === 'player') {
                // player draws 2 cards
                drawCard();
                const s1 = drawCard(); const s2 = drawCard();
                appendLog(`Small Ledge triggered: Player drew 2 cards: ${getCardName(s1)}, ${getCardName(s2)}`);
              } else {
                // opponent draw fallback
                opponentDraw();
                opponentDraw();
                appendLog('Small Ledge triggered: Opponent drew 2 cards');
              }
            } catch (e) { console.warn('small_ledge postEffect error', e); }
          }
        }
      } catch (err) { console.error('postEffects processing error', err); }
    })();

    checkWin();
  }

  function checkWin() {
    setState((s) => {
      const playerPros = (s.playerProSkaters ?? []).length;
      const oppPros = (s.opponentProSkaters ?? []).length;

      // Only the following conditions trigger game over now:
      // - player turns 3 skaters pro => YOU WIN
      // - opponent turns 3 skaters pro => YOU LOSE
      // - player's deck becomes empty => YOU LOSE
      // - opponent's deck becomes empty => YOU WIN
      if (playerPros >= 3) {
        setTimeout(() => { try { triggerEnd('win'); } catch {} setTimeout(() => { showCenterAlert('YOU WIN!', 'Game Over').catch?.(() => {}); }, 50); }, 0);
      } else if (oppPros >= 3) {
        setTimeout(() => { try { triggerEnd('lose'); } catch {} setTimeout(() => { showCenterAlert('YOU LOSE!', 'Game Over').catch?.(() => {}); }, 50); }, 0);
      } else if ((s.playerDeck?.length ?? 0) === 0) {
        setTimeout(() => { try { triggerEnd('lose'); } catch {} setTimeout(() => { showCenterAlert('YOU LOSE! (no cards)', 'Game Over').catch?.(() => {}); }, 50); }, 0);
      } else if ((s.opponentDeck?.length ?? 0) === 0) {
        setTimeout(() => { try { triggerEnd('win'); } catch {} setTimeout(() => { showCenterAlert('YOU WIN! (opponent out of cards)', 'Game Over').catch?.(() => {}); }, 50); }, 0);
      }

      return s;
    });
  }

  /* ---------- end turn and opponent AI ---------- */
  function startPlayerTurn() {
    // Clear per-turn skater and obstacle usage and any temporary bail prevention for player
    setState((s) => ({ ...s, skatersUsedThisTurn: [], usedObstaclesThisTurn: [], usedCardNamesThisTurn: [], usedCardNameCounts: {}, __preventAllBailPlayer: false, __shinnerUsedThisTurn: false, __boardOfferedThisTurn: false } as any));
  try { sledgeDestroyedOnceRef.current.clear(); } catch(e) {}
    // Draw 1 card at start of every player turn (including first)
    let drawn: RuntimeCard | null = null;
    if (suppressDrawOnInitRef.current) {
      // first game load: avoid showing animated draw (prevents random popup on refresh)
      drawn = drawCard();
      suppressDrawOnInitRef.current = false;
    } else {
      // draw animation disabled — draw silently
      drawn = drawCard();
    }
    try { setState((s) => ({ ...s, __playerDrewThisTurn: true } as any)); } catch(e) {}
    try { if (drawn) appendLog(`Player turn started - drew ${getCardName(drawn)}`); else appendLog('Player turn started - drew 1 card'); } catch(e) { appendLog('Player turn started - drew 1 card'); }
  }

  const [turnTransition, setTurnTransition] = useState<{ open: boolean; next?: 'player'|'opponent' | null; title?: string }>({ open: false });
  const [turnToast, setTurnToast] = useState<{ open: boolean; title?: string }>({ open: false });

  // Prevent duplicate cards appearing in hand due to race conditions: dedupe by uniqueId
  const _dedupingHandRef = useRef(false);
  useEffect(() => {
    try {
      if (_dedupingHandRef.current) return;
      const ph = state.playerHand || [];
      const oh = state.opponentHand || [];
      const dedupe = (arr: RuntimeCard[]) => {
        const map = new Map<string, RuntimeCard>();
        for (const c of arr) map.set(c.uniqueId, c);
        return Array.from(map.values());
      };
      const newPh = dedupe(ph);
      const newOh = dedupe(oh);
      if (newPh.length !== ph.length || newOh.length !== oh.length) {
        _dedupingHandRef.current = true;
        setState((s) => ({ ...s, playerHand: newPh, opponentHand: newOh } as GameState));
        // allow next cycle
        setTimeout(() => { _dedupingHandRef.current = false; }, 0);
      }
    } catch (e) { console.warn('hand dedupe error', e); }
  }, [state.playerHand, state.opponentHand]);

  function showTurnTransition(next: 'player'|'opponent') {
    try {
      // increment global turn counter on every transition
      try { setTurnNumber((t) => (typeof t === 'number' ? t + 1 : 1)); } catch (e) {}
      const title = next === 'player' ? 'Your Turn' : "Opponent's Turn";

      // For player's turn show a short non-blocking toast, but only switch to player after all resolving/modals are finished
      if (next === 'player') {
        setTurnToast({ open: true, title });
        (async () => {
          try {
            const start = Date.now();
            // wait for any resolving/modals to finish (up to timeout)
            await waitForTurnUnblock(start);
            // give a short moment for UI to settle, then switch
            setTimeout(() => {
              try { setTurnToast({ open: false }); } catch (e) {}
              try { setState((s) => ({ ...s, currentPlayer: 'player' } as GameState)); } catch (e) {}
              try { startPlayerTurn(); } catch (e) {}
            }, 600);
          } catch (e) {
            console.warn('player turn transition wait error', e);
            try { setTurnToast({ open: false }); } catch (e) {}
            try { setState((s) => ({ ...s, currentPlayer: 'player' } as GameState)); } catch (e) {}
            try { startPlayerTurn(); } catch (e) {}
          }
        })();
        return;
      }

      // For opponent keep the existing modal transition behaviour
      setTurnTransition({ open: true, next, title });
      // short pause for the user to read, then switch
      // Keep this extremely short for singleplayer so turns don't feel stalled; keep longer for bot-vs-bot demos
      const pauseMs = botVsBot ? 1000 : 60;
      setTimeout(() => {
        setTurnTransition({ open: false, next: null });
        if (next === 'opponent') {
          // singleplayer: perform normal opponent turn flow
          if (!multiplayerActive) {
            setState((s) => ({ ...s, currentPlayer: 'opponent', opponentPlayedSkater: s.opponentPlayedSkater ?? false, __shinnerUsedThisTurn: false } as any));
            setTimeout(() => opponentDraw(), 0);
            setState((s) => ({ ...s, usedObstaclesThisTurn: [], usedCardNamesThisTurn: [], usedCardNameCounts: {}, opponentPlayedSkater: s.opponentPlayedSkater ?? false, opponentPlayedObstacle: false, __preventAllBailOpp: false, __boardOfferedThisTurn: false } as any));
            try { sledgeDestroyedOnceRef.current.clear(); } catch(e) {}
            // schedule AI to run after a brief delay consistent with previous timing
            setTimeout(() => { try { /* start opponent AI via existing flow */ opponentTurn(); } catch(e) {} }, 120);
          }
        }
      }, pauseMs);
    } catch (e) { console.warn('showTurnTransition error', e); setTurnTransition({ open: false }); }
  }

  function endTurn() {
    // return any unperformed tricks to player's hand before ending turn
    setState((s) => ({ ...s, playerHand: [...s.playerHand, ...s.trickLine], trickLine: [], playedSkater: false, playedObstacle: false, opponentPlayedSkater: false, opponentPlayedObstacle: false }));
    appendLog("End Turn...");
    try {
      if (multiplayerActive) {
        // notify server/opponent we ended turn
        try { emitAction({ kind: 'end_turn' }); } catch (e) {}
        // show transition locally but do not run local AI for opponent
        showTurnTransition('opponent');
        return;
      }
    } catch (e) { console.warn('endTurn multiplayer emit failed', e); }

    // singleplayer: show a brief 'turn end' transition then run opponent turn
    // Stop and reset turn timer when ending the player's turn
    try { stopTurnTimer(true); } catch(e) {}
    showTurnTransition('opponent');
  }

  function opponentTurn() {
    if (multiplayerActive) {
      // In multiplayer we don't run local AI; wait for remote actions
      setState((s) => ({ ...s, currentPlayer: 'opponent', opponentPlayedSkater: s.opponentPlayedSkater ?? false, __shinnerUsedThisTurn: false } as any));
      return;
    }

  // Opponent turn: proceed with local AI
  setState((s) => ({ ...s, currentPlayer: 'opponent', opponentPlayedSkater: s.opponentPlayedSkater ?? false, __shinnerUsedThisTurn: false } as any));

  // Opponent draws at start of turn (singleplayer/bot only)
    setTimeout(() => opponentDraw(), 0);

    // clear used obstacles for opponent at start of their turn and reset opponent play flags
  setState((s) => ({ ...s, usedObstaclesThisTurn: [], usedCardNamesThisTurn: [], usedCardNameCounts: {}, opponentPlayedSkater: false, opponentPlayedObstacle: false, __preventAllBailOpp: false } as any));
  try { sledgeDestroyedOnceRef.current.clear(); } catch(e) {}

  // Auto-activate opponent obstacles (unless opponent is out of deck/cards)
  setTimeout(async () => {
      if (!state.opponentDeck.length && !state.opponentHand.length) return;
      for (const ob of state.opponentObstacles) {
        if ((state.usedObstaclesThisTurn ?? []).includes(ob.uniqueId)) continue;
        // mark used
        setState((s) => ({ ...s, usedObstaclesThisTurn: [...s.usedObstaclesThisTurn, ob.uniqueId] }));
        appendLog(`Opponent activated ${ob.name}`);
        await applyOpponentObstacleEffect(ob);
        await delay(Math.max(120, Math.floor(aiMoveDelay / 3)));
      }
    }, Math.max(120, Math.floor(aiMoveDelay / 3)));

    // Enhanced AI: supports difficulty settings. Very-hard is aggressive; Standard remains conservative but follows same rules
    const behaveHard = aiDifficulty === 'very-hard';
    const elite = aiDifficulty === 'very-hard';
    // allow very-hard AI to take many actions so it can loop searches aggressively; standard gets a modest action budget
    const maxActions = behaveHard ? 20 : 8;
    let actions = 0;

    async function decideAndAct() {
      const localResetVersion = gameResetVersionRef.current;
      const abortIfReset = () => { if (gameResetVersionRef.current !== localResetVersion) { return true; } return false; };
      // give state a moment to update after draws (AI pacing)
      // pacing depends on difficulty/behavior
      const aiDelay = behaveHard ? Math.max(300, Math.floor(aiMoveDelay / 2)) : aiMoveDelay;
      await delay(Math.max(120, aiDelay));
      if (abortIfReset()) return;
      // local snapshot helper
      let acted = false;
      // By default schedule next decision after aiMoveDelay, but if opponent just played a skater/obstacle/search/bail
      // we want to ensure the animation lingers for OPPONENT_ANIM_MS before the next AI action.
      let delayAfterAction = Math.max(300, aiMoveDelay);

      setState((s) => {
        const hand = [...s.opponentHand];
        const next: GameState = { ...s } as GameState;

        // 1) If opponent has no skater on board, try to play best skater from hand (only once per opponent turn)
        if (next.opponentSkaters.length === 0 && !s.opponentPlayedSkater) {
          const skIdx = hand.findIndex((c) => c.type === 'skater');
          if (skIdx !== -1) {
            const card = hand.splice(skIdx, 1)[0];
            next.opponentSkaters = [...next.opponentSkaters, card];
            next.opponentHadSkater = true;
            next.opponentPlayedSkater = true;
            appendLog(`Opponent played ${card.name}`);
            setActiveCardModal({ open: true, card });
            setActiveCardDescription(`Opponent played ${card.name}`);
            setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
            // trigger immediate skater effects for opponent (non-interactive)
            setTimeout(() => opponentExecuteSkaterEffect(card), 50);
            acted = true;
            // ensure next action waits the full opponent animation duration
            try { delayAfterAction = OPPONENT_ANIM_MS; } catch (e) {}
          }
        }

        // 2) If opponent has any obstacle in hand and hasn't played one this turn, play one (prefer matching skater styles).
        // This allows the AI to play an obstacle each turn if available to gain draws/searches/multipliers.
        if (!acted && !s.opponentPlayedObstacle) {
          const obIdx = hand.findIndex((c) => c.type === 'obstacle');
          if (obIdx !== -1) {
            // prefer obstacle that matches at least one skater on board
            const obstacles = hand.filter((c) => c.type === 'obstacle');
            let pick = obstacles[0];
            if (next.opponentSkaters.length) {
              const skTypes = next.opponentSkaters.map((sk) => (sk.style ?? '').split('/')).flat();
              const match = obstacles.find((o) => (o.style ?? '').split('/').some((t) => skTypes.includes(t)));
              if (match) pick = match;
            }
            // Avoid unbounded obstacle accumulation: cap opponent obstacles to 6 on field
            if ((next.opponentObstacles || []).length >= 6) {
              // If at cap, prefer activating existing obstacles (handled elsewhere) and skip playing new one
            } else {
              const idx = hand.findIndex((c) => c.uniqueId === pick.uniqueId);
              const card = hand.splice(idx, 1)[0];
              next.opponentObstacles = [...next.opponentObstacles, card];
              next.opponentPlayedObstacle = true;
              appendLog(`Opponent played ${card.name} obstacle`);
              setActiveCardModal({ open: true, card });
              setActiveCardDescription(`Opponent played obstacle ${card.name}`);
              setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
              acted = true;
              try { delayAfterAction = OPPONENT_ANIM_MS; } catch (e) {}
            }
          }
        }

        // 3) Play search cards if available to draw into tricks/answers
        if (!acted) {
          const searchIdx = hand.findIndex((c) => c.type === 'search');
          if (searchIdx !== -1) {
            const card = hand.splice(searchIdx, 1)[0];
            next.opponentHand = hand;
            appendLog(`Opponent played ${card.name}`);
            // move search-type card to opponent discard so player can inspect later
            try { moveToOpponentDiscard([card]); } catch(e){}
            setActiveCardModal({ open: true, card });
            // show description about draws that will happen
            if (card.name === 'Close Call') {
              setActiveCardDescription('Opponent will draw 3 cards');
            } else if (card.name === 'Recharge' || card.name === 'Session Start' || card.name === 'Flow State') {
              setActiveCardDescription('Opponent will draw 2 cards');
            } else {
              setActiveCardDescription('Opponent will draw 1 card');
            }
            setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
            if (card.name === 'Close Call') {
              setTimeout(() => opponentDraw(), 50);
              setTimeout(() => opponentDraw(), 100);
              setTimeout(() => opponentDraw(), 150);
            } else if (card.name === 'Recharge' || card.name === 'Session Start' || card.name === 'Flow State') {
              setTimeout(() => opponentDraw(), 50);
              setTimeout(() => opponentDraw(), 100);
            } else {
              setTimeout(() => opponentDraw(), 50);
            }
            acted = true;
            try { delayAfterAction = OPPONENT_ANIM_MS; } catch (e) {}
            return next;
          }
        }

        // Aggressive hard-AI: proactively spend search cards to draw more and snowball when available
        if (!acted && behaveHard) {
          const searches = hand.filter((c) => c.type === 'search');
          const tricksInHand = hand.filter((c) => c.type === 'trick').length;
          // very-hard will aggressively try to reach a larger hand of tricks (up to 6) and will chain searches
          if (searches.length && (tricksInHand < 6 || elite || searches.length > 1)) {
            const card = searches[0];
            const idx = hand.findIndex((c) => c.uniqueId === card.uniqueId);
            if (idx !== -1) {
              hand.splice(idx, 1);
              next.opponentHand = hand;
              appendLog(`Opponent used ${card.name} (aggressive draw)`);
              try { moveToOpponentDiscard([card]); } catch(e){}
              setActiveCardModal({ open: true, card });
              setActiveCardDescription(`Opponent used ${card.name} to draw cards`);
              setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
              // draw two cards for stronger search effect simulation; very-hard draws an extra card
              setTimeout(() => opponentDraw(), 60);
              setTimeout(() => opponentDraw(), 120);
              if (elite) setTimeout(() => opponentDraw(), 180);
              acted = true;
              try { delayAfterAction = OPPONENT_ANIM_MS; } catch (e) {}
              return next;
            }
          }
        }

        // 4) Play a bail against player's best skater if beneficial
        if (!acted && hand.some((c) => c.type === 'bail') && next.playerSkaters.length) {
          // pick highest damage bail but exclude instant-only interrupt cards (Chipped Board, Sacked, Session Ender, etc.)
          const instantOnlyNames = new Set([
            'YOU WERE IN MY WAY', 'PEBBLE', 'BROKEN FEMUR', 'SACKED', 'CHIPPED BOARD', 'BAIL SHIELD', 'BOARD!', 'QUICK BANDAGE', 'SESSION ENDER', 'REINFORCED HELMET', 'SLEDGE HAMMER', 'MASSIVE TOE DRAG'
          ]);
          const bails = hand.filter((c) => c.type === 'bail' && !instantOnlyNames.has(String(c.name).toUpperCase())).sort((a, b) => ((b as any).bailDamage ?? 0) - ((a as any).bailDamage ?? 0));
          if (bails.length === 0) {
            // No non-instant bails to play
            // fallthrough
          } else {
            const card = bails[0];
            const idx = hand.findIndex((c) => c.uniqueId === card.uniqueId);
            if (idx !== -1) {
              hand.splice(idx, 1);
              next.opponentHand = hand;
              appendLog(`Opponent played ${card.name}`);
              // move bail card to opponent discard so it is visible in game log and UI
              try { moveToOpponentDiscard([card]); } catch(e){}
              setActiveCardModal({ open: true, card });
              // compute damage and target name for description
              const damage = (card as any).bailDamage ?? 1;
              let targetIdx = 0;
              if (behaveHard) {
                const players = state.playerSkaters || [];
                if (players.length) {
                  if (elite) {
                    const koIdx = players.findIndex((sk) => ((sk.currentBail ?? 0) + damage) >= 15);
                    if (koIdx !== -1) targetIdx = koIdx;
                    else targetIdx = players.reduce((bestIdx, sk, idx) => ((sk.currentBail ?? 0) > (players[bestIdx].currentBail ?? 0) ? idx : bestIdx), 0);
                  } else {
                    targetIdx = players.reduce((bestIdx, sk, idx) => ((sk.currentBail ?? 0) > (players[bestIdx].currentBail ?? 0) ? idx : bestIdx), 0);
                  }
                }
              }
              const targetName = (state.playerSkaters && state.playerSkaters[targetIdx]) ? state.playerSkaters[targetIdx].name : 'a skater';
              setActiveCardDescription(`Opponent will add ${damage} bail point${damage!==1?'s':''} to ${targetName}`);
              setTimeout(() => { setActiveCardModal({ open: false, card: null }); setActiveCardDescription(null); }, ACTIVE_CARD_LINGER_MS);
              setTimeout(() => applyBailToSkater('player', targetIdx, damage), 0);
              acted = true;
              return next;
            }
          }
        }

        // 5) If AI has at least one skater, try to assemble trick lines for each available skater (up to 5 tricks each)
        if (!acted && next.opponentSkaters.length) {
          const tricksAvailable = hand.filter((c) => c.type === 'trick');
          if (tricksAvailable.length) {
            // For 'very-hard' AI use a smarter scoring heuristic to prefer high expected-value tricks (points weighted by flips)
            if (behaveHard) {
              tricksAvailable.sort((a, b) => {
                const aScore = ((a as any).points ?? 0) * (1 + ((a as any).flips ?? 1) * 0.18) + ((a as any).flips ?? 0) * 0.2;
                const bScore = ((b as any).points ?? 0) * (1 + ((b as any).flips ?? 1) * 0.18) + ((b as any).flips ?? 0) * 0.2;
                return bScore - aScore;
              });
            } else {
              // sort by flips desc then points desc to prefer reliable/higher value tricks
              tricksAvailable.sort((a, b) => ((b as any).flips - (a as any).flips) || ((b as any).points - (a as any).points));
            }

            // We'll build sequences for each skater until we run out of tricks in hand
            const sequences: { skaterId: string; obstacleId: string | null; chosen: RuntimeCard[] }[] = [];
            const handCopy = [...hand];

            for (const skater of next.opponentSkaters) {
              // skip skaters that already performed this turn
              if (s.skatersUsedThisTurn.includes(skater.uniqueId)) continue;
              const available = handCopy.filter((c) => c.type === 'trick');
              if (!available.length) break;

              // For very-hard, greedily pick the best subset up to 5 that maximize expected value
              let chosen: RuntimeCard[] = [];
              if (aiDifficulty === 'very-hard') {
                // take top candidates up to 5
                chosen = available.slice(0, Math.min(5, available.length));
                // Determine the obstacle that will be used for this skater (match by style or fallback to first)
                let obstacleForSkater: RuntimeCard | null = null;
                if (next.opponentObstacles.length) {
                  obstacleForSkater = next.opponentObstacles.find((o) => (o.style ?? '').split('/').includes((skater.style ?? '').split('/')[0])) ?? next.opponentObstacles[0];
                }
                // If obstacle supports grind, push grind tricks to front; if obstacle is NOT grindable, avoid grind tricks in chosen set
                if (obstacleForSkater) {
                  if (cardIsGrindable(obstacleForSkater)) {
                    chosen.sort((a,b) => { const ag = isGrindText(String(a.name+' '+(a.effect||''))) ? 1 : 0; const bg = isGrindText(String(b.name+' '+(b.effect||''))) ? 1 : 0; return bg - ag; });
                  } else {
                    // remove grind tricks from chosen so AI won't waste plays trying to grind on a non-grindable obstacle
                    chosen = chosen.filter((c) => !isGrindText(String(c.name+' '+(c.effect||''))));
                    // if filtering removed all, fall back to original slice
                    if (!chosen.length) chosen = available.slice(0, Math.min(5, available.length));
                  }
                } else {
                  // no obstacle assigned; allow grind tricks (they'll just be flat attempts)
                  chosen.sort((a,b) => { const ag = isGrindText(String(a.name+' '+(a.effect||''))) ? 1 : 0; const bg = isGrindText(String(b.name+' '+(b.effect||''))) ? 1 : 0; return bg - ag; });
                }
              } else {
                chosen = available.slice(0, Math.min(5, available.length));
              }

              // remove chosen from handCopy
              for (const t of chosen) {
                const idx = handCopy.findIndex((h) => h.uniqueId === t.uniqueId);
                if (idx !== -1) handCopy.splice(idx, 1);
              }
              const obstacle = next.opponentObstacles.length ? next.opponentObstacles.find((o) => (o.style ?? '').split('/').includes((skater.style ?? '').split('/')[0])) ?? next.opponentObstacles[0] : null;
              sequences.push({ skaterId: skater.uniqueId, obstacleId: obstacle ? obstacle.uniqueId : null, chosen });
            }

            if (sequences.length) {
              // commit reduced hand to next state
              next.opponentHand = handCopy;

              // mark pending sequences so turn transition waits for them to finish
              pendingOpponentSequencesRef.current = (pendingOpponentSequencesRef.current || 0) + sequences.length;
              sequences.forEach((seq, i) => {
                appendLog(`Opponent sets up a trick line for ${next.opponentSkaters.find(s => s.uniqueId===seq.skaterId)?.name ?? 'skater'} of ${seq.chosen.map(c => c.name).join(', ')}`);
                // stagger sequences slightly so they resolve sequentially
                // pass a shallow copy of the chosen tricks so later mutations don't affect the displayed line
                setTimeout(() => opponentPerformSequence(seq.skaterId, seq.obstacleId, Array.isArray(seq.chosen) ? [...seq.chosen] : seq.chosen), Math.max(80, Math.floor(aiMoveDelay / 8)) * (i + 1));
              });

              acted = true;
              return next;
            }
          }
        }

        next.opponentHand = hand;
        return next;
      });

      actions++;
      if (actions >= maxActions) {
        // wait for any resolving animations/modals to finish (like flips) before ending turn
        (async () => {
          const start = Date.now();
          await waitForTurnUnblock(start);
          // short final pause then transition
          setTimeout(() => showTurnTransition('player'), 80);
        })();
        return;
      }

      // if we acted, schedule another decision, otherwise finish
      if (actions < maxActions) setTimeout(() => decideAndAct(), Math.max(80, delayAfterAction));
    }

    // start AI decision loop
    decideAndAct();
  }

  /* ---------- playing cards from hand ---------- */

  // Improved player-side AI used during bot vs bot testing. Draws, ensures skater/obstacle played when sensible,
  // picks reasonable tricks (by points/flips and obstacle compatibility) and follows the same playFromHand rules.
  async function performPlayerAIActions() {
    if (botProcessingRef.current) return;
    botProcessingRef.current = true;
    const localResetVersion = gameResetVersionRef.current;
    const abortIfReset = () => { if (gameResetVersionRef.current !== localResetVersion) { botProcessingRef.current = false; return true; } return false; };
    try { if (abortIfReset()) return;
      // small pacing
      await new Promise((r) => setTimeout(r, Math.max(120, Math.floor(aiMoveDelay / 2))));
      if (gameResetVersionRef.current !== localResetVersion) return;
      // draw at start of player turn
      try { drawCard(); } catch (e) {}
      await new Promise((r) => setTimeout(r, Math.max(120, Math.floor(aiMoveDelay / 3))));
      if (gameResetVersionRef.current !== localResetVersion) return;

      // play a skater if none
      if (state.playerSkaters.length === 0 && !state.playedSkater) {
        const sk = state.playerHand.find((c) => c.type === 'skater');
        if (sk) {
          try { await playFromHand(sk); } catch (e) {}
          await new Promise((r) => setTimeout(r, Math.max(120, Math.floor(aiMoveDelay / 2))));
        }
      }

      // play an obstacle if none and we haven't played one this turn
      if ((!state.playerObstacles || state.playerObstacles.length === 0) && !state.playedObstacle) {
        const ob = state.playerHand.find((c) => c.type === 'obstacle');
        if (ob) {
          try { await playFromHand(ob); } catch (e) {}
          await new Promise((r) => setTimeout(r, Math.max(140, Math.floor(aiMoveDelay / 2))));
        }
      }

      // Select candidate tricks: sort by points desc, flips desc. Prefer grind tricks if obstacle supports grind
      let candidateTricks = state.playerHand.filter((c) => c.type === 'trick').slice();
      const activeObs = state.playerObstacles && state.playerObstacles.length ? state.playerObstacles[state.playerObstacles.length - 1] : null;
      const obsText = activeObs ? (String(activeObs.name || '') + ' ' + String(activeObs.effect || '')).toUpperCase() : '';
  const obsGrindable = activeObs ? cardIsGrindable(activeObs) : false;

      candidateTricks.sort((a,b) => {
        const ap = Number((a as any).points ?? 0); const bp = Number((b as any).points ?? 0);
        if (bp !== ap) return bp - ap;
        const af = Number((a as any).flips ?? 0); const bf = Number((b as any).flips ?? 0);
        if (bf !== af) return bf - af;
        return 0;
      });

      if (obsGrindable) {
        candidateTricks.sort((a,b) => {
            const ag = isGrindText(String(a.name + ' ' + (a.effect||''))) ? 1 : 0;
          const bg = isGrindText(String(b.name + ' ' + (b.effect||''))) ? 1 : 0;
          return bg - ag;
        });
      }

      // play up to 4 tricks, but respect playFromHand checks (it will refuse illegal plays)
      let tricksPlayed = 0;
      for (const t of candidateTricks) {
        if (tricksPlayed >= 4) break;
        // ensure card still in hand (may have changed)
        if (!state.playerHand.find((h) => h.uniqueId === t.uniqueId)) continue;
        const before = state.playerHand.length;
        try { await playFromHand(t); } catch (e) {}
        // small pacing
        await new Promise((r) => setTimeout(r, Math.max(120, Math.floor(aiMoveDelay / 2))));
        const after = state.playerHand.length;
        if (after < before) tricksPlayed++;
      }

      // end turn
      try { endTurn(); } catch (e) {}
    } finally {
      botProcessingRef.current = false;
    }
  }

  // Watch for bot mode and trigger player AI when it's the player's turn
  useEffect(() => {
    if (!botRunning) return;
    if (state.currentPlayer === 'player') {
      performPlayerAIActions();
    }
    // opponent turns are handled by existing opponentTurn AI
  }, [botRunning, state.currentPlayer]);

  // Bot summary modal state and handlers
  const [botSummaryModal, setBotSummaryModal] = useState<{ open: boolean; summary?: any }>({ open: false });

  function buildSkaterSummary(skaters: RuntimeCard[] = [], pros: RuntimeCard[] = []) {
    try {
      const sk = (skaters || []).map((s:any) => ({ name: s.name, bail: s.currentBail ?? 0, uniqueId: s.uniqueId, isPro: false }));
      const pr = (pros || []).map((p:any) => ({ name: p.name, bail: p.currentBail ?? 0, uniqueId: p.uniqueId, isPro: true, turnedProWith: (p as any).turnedProWith }));
      return { skaters: sk, pros: pr };
    } catch (e) { return { skaters: [], pros: [] }; }
  }

  function exitBotMode() {
    try {
      // capture snapshot of current state for summary
      const snapshot: any = JSON.parse(JSON.stringify(state));
      // stop bot
      setBotRunning(false);
      botProcessingRef.current = false;
      // build summary
      const playerSummary = buildSkaterSummary(snapshot.playerSkaters, snapshot.playerProSkaters);
      const opponentSummary = buildSkaterSummary(snapshot.opponentSkaters, snapshot.opponentProSkaters);

      // Reset the game to a new single-player game (you vs bot) BEFORE showing the summary modal.
      try {
        const g = initialGame();
        if (botDeckB && botDeckB.length) {
          // prepare opponent deck and hand from botDeckB
          const deckCopy = [...botDeckB].slice().reverse();
          const oppHand: RuntimeCard[] = [];
          for (let i = 0; i < 5; i++) { if (deckCopy.length) oppHand.push(deckCopy.pop()!); }
          g.opponentDeck = deckCopy;
          g.opponentHand = oppHand;
        }
        // apply new game state immediately so user sees New Game before summary
        setState(g as GameState);
        setTab('game');
        appendLog('New game started: You vs Bot');
      } catch (e) {
        console.warn('Error starting single-player game after exiting bot mode', e);
      }

      // ensure bot vs bot flag reset
      setBotVsBot(false);
      // show the match summary after resetting the UI
      setTimeout(() => {
        setBotSummaryModal({ open: true, summary: { player: playerSummary, opponent: opponentSummary } });
      }, 100);

    } catch (e) {
      console.warn('exitBotMode error', e);
      setBotRunning(false);
      setBotSummaryModal({ open: true, summary: null });
    }
  }

  function closeBotSummary() {
    try {
      setBotSummaryModal({ open: false });
      // start a fresh standard game
      resetGame();
      setTab('game');
    } catch (e) { console.warn('closeBotSummary error', e); }
  }

  const playFromHand = useCallback(
    async (card: RuntimeCard) => {
      // Allow playing during your turn as normal. During opponent's turn, only allow specific instant cards
      const instantNames = new Set([
      'YOU WERE IN MY WAY',
      'PEBBLE',
      'BROKEN FEMUR',
      'SACKED',
      'CHIPPED BOARD',
      'BAIL SHIELD',
      'BOARD!',
      'QUICK BANDAGE',
      'SESSION ENDER',
      'SLEDGE HAMMER',
    ]);

      if (state.currentPlayer !== "player") {
        // only allow these named instant bail/search cards to be played on opponent's turn
        if (!((card.type === 'bail' || card.type === 'search') && instantNames.has(String(card.name).toUpperCase()))) return;
        // Session Ender has a very specific timing requirement: only at the start of an opponent's trick line
        if (String(card.name).toUpperCase() === 'SESSION ENDER' && !(state as any).__sessionEnderWindow) {
          appendLog('Session Ender can only be played at the very start of an opponent\'s trick line');
          try { await showCenterAlert('Session Ender can only be played at the very start of an opponent\'s trick line (before any tricks are attempted).', 'Cannot Play'); } catch (e) {}
          return;
        }
        // Board! can only be played when a bail is actively about to be inflicted to your skater (incoming bail context)
        if (String(card.name).toUpperCase() === 'BOARD!' && !(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
          appendLog('Board! can only be played in response to incoming bail damage to your skater');
          try { await showCenterAlert('Board! can only be played when bail damage is about to be inflicted to one of your skaters.', 'Cannot Play'); } catch (e) {}
          return;
        }
        // Bail Shield can only be played from hand in response to incoming bail
        if (String(card.name).toUpperCase() === 'BAIL SHIELD' && !(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
          appendLog('Bail Shield can only be played in response to incoming bail damage to your skater');
          try { await showCenterAlert('Bail Shield can only be played when bail damage is about to be inflicted to one of your skaters.', 'Cannot Play'); } catch (e) {}
          return;
        }
        // Quick Bandage can only be played from hand in response to incoming bail for a specific skater
        if (String(card.name).toUpperCase() === 'QUICK BANDAGE' && !(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
          appendLog('Quick Bandage can only be played in response to an incoming bail being applied to one of your skaters');
          try { await showCenterAlert('Quick Bandage can only be played when a skater has been selected to receive bail damage.', 'Cannot Play'); } catch (e) {}
          return;
        }
        // Reinforced Helmet can only be played from hand in response to incoming bail for a specific skater
        if (String(card.name).toUpperCase() === 'REINFORCED HELMET' && !(bailInterruptActiveRef.current && bailContextRef.current && bailContextRef.current.owner === 'player')) {
          appendLog('Reinforced Helmet can only be played in response to an incoming bail being applied to one of your skaters');
          try { await showCenterAlert('Reinforced Helmet can only be played when a skater has been selected to receive bail damage.', 'Cannot Play'); } catch (e) {}
          return;
        }
      }

      // SESSION ENDER must NOT be playable on your own turn as a normal bail — it's strictly an instant interrupt
      if (String(card.name).toUpperCase() === 'SESSION ENDER' && state.currentPlayer === 'player') {
        appendLog('Session Ender is an instant interrupt and cannot be played on your own turn');
        try { await showCenterAlert('Session Ender can only be played as an instant at the start of your opponent\'s trick line.', 'Cannot Play'); } catch (e) {}
        return;
      }

      // Pebble must only be played as an instant at the start of an opponent's trick line — not on your own turn normal play
      if (String(card.name).toUpperCase() === 'PEBBLE' && state.currentPlayer === 'player') {
        appendLog('Pebble is an instant and cannot be played on your own turn');
        try { await showCenterAlert('Pebble can only be played as an instant at the start of an opponent\'s trick line.', 'Cannot Play'); } catch (e) {}
        return;
      }

      // Prevent Chipped Board from being played during your own turn; it is only an interrupt usable on opponent's performing
      if (String(card.name).toUpperCase() === 'CHIPPED BOARD') {
        if (state.currentPlayer === 'player') {
          appendLog('Chipped Board can only be played as an interrupt on your opponent\'s turn');
          try { await showCenterAlert('Chipped Board can only be played during your opponent\'s turn as an interrupt', 'Cannot Play'); } catch {}
          return;
        }
        // Only allow Chipped Board at the specific start-of-line instant window (pre-flip)
        if (!(state as any).__sessionEnderWindow) {
          appendLog('Chipped Board can only be played at the very start of your opponent\'s trick line');
          try { await showCenterAlert('Chipped Board can only be played at the very start of your opponent\'s trick line (before any tricks are attempted).', 'Cannot Play'); } catch (e) {}
          return;
        }
      }

      // Prevent "I'm Done For The Day" from being played unless the player has another card in hand to discard
      if (String(card.name).toUpperCase() === "I'M DONE FOR THE DAY" && state.currentPlayer === 'player') {
        const other = state.playerHand.filter((c) => c.uniqueId !== card.uniqueId);
        if (other.length === 0) {
          appendLog("Cannot play I'm Done For The Day: no other cards in hand to discard");
          try { await showCenterAlert("Cannot play I'm Done For The Day: you must have another card in hand to discard", 'Cannot Play'); } catch {}
          return;
        }
      }

      // Ensure the card exists in hand
      if (!state.playerHand.find((c) => c.uniqueId === card.uniqueId)) return;


      // Prevent playing Broken Femur if player does not have 2 other cards to discard (exclude the card being played)
      if (String(card.name).toUpperCase() === 'BROKEN FEMUR') {
        const otherCount = state.playerHand.filter((c) => c.uniqueId !== card.uniqueId).length;
        if (otherCount < 1) {
          appendLog('Cannot play Broken Femur: you must have 1 other card in hand to discard');
          try { await showCenterAlert('Broken Femur requires discarding 1 other card to activate.', 'Cannot Play'); } catch (e) {}
          return;
        }
      }

      if (card.type === "trick") {
        if (state.trickLine.length >= 5) return appendLog("Trick line is full!");
        // detect grind trick
        const trickText = (String(card.name || '') + ' ' + String(card.effect || '')).toUpperCase();
        const isGrind = isGrindText(trickText);
        // Determine if there is any AVAILABLE (unused) grindable obstacle on the player's field
        const obsList = state.playerObstacles || [];
        // Determine if any grindable obstacle exists on the player's field (ignore usedObstaclesThisTurn for allowing trick placement)
        const anyGrindable = obsList.some((o) => cardIsGrindable(o));
        // If trick is a grind and there is at least one grindable obstacle, allow play regardless of last obstacle
        if (isGrind) {
          if (!anyGrindable) {
            // If no grindable obstacles, fall back to checking the active (last) obstacle for compatibility
            const activeObs = obsList.length ? obsList[obsList.length - 1] : null;
            if (activeObs) {
              const obsGrindable = cardIsGrindable(activeObs);
              if (!obsGrindable) {
                appendLog(`${card.name} is incompatible with ${activeObs.name}`);
                try { await showCenterAlert('This trick is incompatible with the current obstacle and was returned to your hand', 'Incompatible'); } catch {}
                return; // do not play -- remain in hand
              }
            }
          }
        }

        // NOTE: Do not enforce Mega Ramp trick limit at add-time — allow assembling up to 5 tricks in the line.
        // Limits for obstacles like Mega Ramp / Driveway will be enforced at perform-time and will prompt player to return extras if needed.

        setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== card.uniqueId), trickLine: [...s.trickLine, card] }));
        appendLog(`Added ${card.name} to trick line`);
        try { aiMemoryRef.current.playerTrickCounts[card.name] = (aiMemoryRef.current.playerTrickCounts[card.name] || 0) + 1; } catch {}
        try { if (multiplayerActive) emitAction({ kind: 'play_card', data: { card } }); } catch (e) {}
        // do not mark tricks as used/limited this turn (unlimited plays/searches allowed)
        return;
      }

      if (card.type === "skater") {
        if (state.playedSkater) return appendLog("Already played a skater this turn!");
        // set special flags for some skaters
        const runtime = { ...card } as any;
        if (runtime.name === "Geoff Rowley") runtime.__geoffImmune = true;
        setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== card.uniqueId), playerSkaters: [...s.playerSkaters, runtime], playedSkater: true, playerHadSkater: true }));
        appendLog(`Played ${card.name}`);
        try { if (multiplayerActive) emitAction({ kind: 'play_card', data: { card: runtime } }); } catch (e) {}
        setTimeout(() => executeSkaterEffect(runtime), 0);
        return;
      }

      if (card.type === "obstacle") {
        if (state.playedObstacle) return appendLog("Already played an obstacle this turn!");
        setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== card.uniqueId), playerObstacles: [...s.playerObstacles, card], playedObstacle: true }));
        appendLog(`Played ${card.name} obstacle`);
        try { if (multiplayerActive) emitAction({ kind: 'play_card', data: { card } }); } catch (e) {}
        return;
      }

      // instants and bails
      if (card.type === 'bail') {
        // Massive Toe Drag can only be used from the bail prompt when you actually bailed a trick; block direct play from hand
        if (card.id === 101) {
          appendLog('Massive Toe Drag can only be played immediately after you bailed a trick during performing. Use it from the bail prompt.');
          try { await showCenterAlert('Massive Toe Drag can only be played immediately after you BAILED a trick during performing. Use it from the bail prompt.', 'Cannot Play'); } catch (e) {}
          return;
        }
        // Special-case Shinner: require opponent skater
        if (String(card.name).toUpperCase() === 'SHINNER' && state.currentPlayer === 'player' && state.opponentSkaters.length === 0 && state.playerSkaters.length === 0) {
          appendLog(`Cannot play ${card.name}: no skaters to target`);
          await showCenterAlert('No skaters available to target for Shinner', 'No target');
          return;
        }
        // basic heuristic: if the card's effect mentions opponent targets but opponent has no skaters, block play
        const eff = String(card.effect || '').toLowerCase();
        if ((eff.includes('opponent') || eff.includes('opposing')) && state.opponentSkaters.length === 0) {
          appendLog(`Cannot play ${card.name}: no Opponent Skaters to Target`);
          await showCenterAlert('No Opponent Skaters to Target for This Bail', 'No target');
          return;
        }
        // if effect targets your skaters but you have none, block
        if ((eff.includes('your skater') || eff.includes('your skaters') || eff.includes('your')) && state.playerSkaters.length === 0 && !eff.includes('opponent')) {
          appendLog(`Cannot play ${card.name}: no Your Skaters to Target`);
          await showCenterAlert('No Your Skaters to Target for This Bail', 'No target');
          return;
        }
        // otherwise play the bail
        setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== card.uniqueId) }));
        appendLog(`Played ${card.name}`);
        try { if (multiplayerActive) emitAction({ kind: 'play_card', data: { card } }); } catch (e) {}
        try { await enqueueEffect(() => executeInstant(card, 'player'), { bypassInstantPause: true }); } catch (e) { console.warn('executeInstant error', e); }
        return;
      }

      setState((s) => ({ ...s, playerHand: s.playerHand.filter((c) => c.uniqueId !== card.uniqueId) }));
      appendLog(`Played ${card.name}`);
      // If this instant is a search-type card, count its usage towards per-turn limits
      try {
        if (card.type === 'search') {
        }
      } catch (e) {}
      try { await enqueueEffect(() => executeInstant(card, 'player'), { bypassInstantPause: true }); } catch (e) { console.warn('executeInstant error', e); }
    },
    [state.currentPlayer, state.playedObstacle, state.playedSkater, state.playerHand, state.trickLine.length],
  );

  // Background music engine (beat-based using WebAudio)
  const musicCtxRef = useRef<AudioContext | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);
  const sfxGainRef = useRef<GainNode | null>(null);
  const musicIntervalRef = useRef<number | null>(null);
  const track2PhraseRef = useRef<number>(0);
  // timer reference for automatic song switching
  const songSwitchTimerRef = useRef<number | null>(null);
  const endVideoTimerRef = useRef<number | null>(null);
  const endVideoCloseTimerRef = useRef<number | null>(null);
  const endVideoWindowRef = useRef<Window | null>(null);
  const [showEndVideo, setShowEndVideo] = useState(false);
  const [showEndVideoClose, setShowEndVideoClose] = useState(false);
  const endVideoRef = useRef<HTMLVideoElement | null>(null);

  // End-video overlay music instances and timers
  const endVideoMusicInstRef = useRef<any>(null);
  const endVideoMusicSwitchTimerRef = useRef<number | null>(null);
  const endVideoMusicFadeMs = 1000; // ms

  useEffect(() => {
    function cleanupMusic() {
      try { if (endVideoMusicSwitchTimerRef.current) { clearTimeout(endVideoMusicSwitchTimerRef.current); endVideoMusicSwitchTimerRef.current = null; } } catch (e) {}
      try { const inst = endVideoMusicInstRef.current; if (inst) { try { if (inst.intervalId) clearInterval(inst.intervalId); } catch (e) {} try { inst.musicGain.disconnect(); } catch (e) {} try { inst.sfxGain.disconnect(); } catch (e) {} try { inst.ctx.close(); } catch (e) {} endVideoMusicInstRef.current = null; } } catch (e) {}
    }

    async function startOverlayMusic() {
      try {
        const inst1 = createMusicInstance(1, 0);
        if (!inst1) return;
        endVideoMusicInstRef.current = inst1 as any;
        try {
          const now = inst1.ctx.currentTime;
          const scale1 = 0.495;
          const targetGain = Math.max(0, Math.min(1, musicVol)) * scale1;
          try { inst1.musicGain.gain.cancelScheduledValues(now); } catch (e) {}
          inst1.musicGain.gain.setValueAtTime(0, now);
          inst1.musicGain.gain.linearRampToValueAtTime(targetGain, now + (endVideoMusicFadeMs/1000));
        } catch (e) {}

        const scheduleSwitch = (delayMs:number) => {
          try {
            if (endVideoMusicSwitchTimerRef.current) { clearTimeout(endVideoMusicSwitchTimerRef.current); endVideoMusicSwitchTimerRef.current = null; }
            endVideoMusicSwitchTimerRef.current = window.setTimeout(() => {
              try {
                const inst2 = createMusicInstance(2, 0);
                if (!inst2) return;
                try {
                  const now2 = inst2.ctx.currentTime;
                  const scale2 = 0.35;
                  const targetGain2 = Math.max(0, Math.min(1, musicVol)) * scale2;
                  try { inst2.musicGain.gain.cancelScheduledValues(now2); } catch (e) {}
                  inst2.musicGain.gain.setValueAtTime(0, now2);
                  inst2.musicGain.gain.linearRampToValueAtTime(targetGain2, now2 + (endVideoMusicFadeMs/1000));
                } catch (e) {}

                // fade out inst1
                try {
                  const prev = endVideoMusicInstRef.current;
                  if (prev && prev.ctx) {
                    const pnow = prev.ctx.currentTime;
                    try { prev.musicGain.gain.cancelScheduledValues(pnow); } catch (e) {}
                    prev.musicGain.gain.setValueAtTime(prev.musicGain.gain.value, pnow);
                    prev.musicGain.gain.linearRampToValueAtTime(0, pnow + (endVideoMusicFadeMs/1000));
                  }
                } catch (e) {}

                setTimeout(() => {
                  try {
                    const prev = endVideoMusicInstRef.current;
                    if (prev) {
                      try { if (prev.intervalId) clearInterval(prev.intervalId); } catch (e) {}
                      try { prev.musicGain.disconnect(); } catch (e) {}
                      try { prev.sfxGain.disconnect(); } catch (e) {}
                      try { prev.ctx.close(); } catch (e) {}
                    }
                    endVideoMusicInstRef.current = inst2 as any;
                  } catch (e) {}
                }, endVideoMusicFadeMs + 50);

              } catch (e) {}
            }, delayMs);
          } catch (e) {}
        };

        const v = endVideoRef.current;
        const allowSwitch = !(endOverlay && endOverlay.type === 'lose');
        if (allowSwitch) {
          if (v && v.duration && Number.isFinite(v.duration) && v.duration > 5) {
            scheduleSwitch(Math.max(0, Math.round((v.duration - 5) * 1000)));
          } else if (v) {
            const onLoaded = () => { try { const d = v.duration; if (d && Number.isFinite(d) && d > 5) scheduleSwitch(Math.max(0, Math.round((d - 5) * 1000))); else scheduleSwitch(15000); } catch (e) { scheduleSwitch(15000); } };
            v.addEventListener('loadedmetadata', onLoaded, { once: true });
            endVideoMusicSwitchTimerRef.current = window.setTimeout(() => { try { onLoaded(); } catch (e) {} }, 4000);
          } else {
            scheduleSwitch(15000);
          }
        } else {
          // For lose overlays we keep track 1 only; no switch scheduled
        }

      } catch (e) {}
    }

    if (showEndVideo) startOverlayMusic(); else cleanupMusic();
    return () => cleanupMusic();
  }, [showEndVideo]);

  useEffect(() => {
    try {
      if (endOverlay && endOverlay.visible && (endOverlay.type === 'lose' || endOverlay.type === 'win')) {
        // Wait for end animation/emojis to finish (approx max 6s). Use 4500ms as balanced delay.
        if (endVideoTimerRef.current) { clearTimeout(endVideoTimerRef.current); endVideoTimerRef.current = null; }
        endVideoTimerRef.current = window.setTimeout(() => {
          try {
            setShowEndVideo(true);
            setShowEndVideoClose(false);
            // show close button after 10s
            if (endVideoCloseTimerRef.current) { clearTimeout(endVideoCloseTimerRef.current); endVideoCloseTimerRef.current = null; }
            endVideoCloseTimerRef.current = window.setTimeout(() => { try { setShowEndVideoClose(true); } catch (e) {} }, 10000);
            // try autoplay
            try { endVideoRef.current?.play().catch(() => {}); } catch {}
          } catch (e) {}
        }, 4500);
      } else {
        if (endVideoTimerRef.current) { clearTimeout(endVideoTimerRef.current); endVideoTimerRef.current = null; }
      }
    } catch (e) {}
    return () => {
      try { if (endVideoTimerRef.current) { clearTimeout(endVideoTimerRef.current); endVideoTimerRef.current = null; } } catch (e) {}
    };
  }, [endOverlay.visible, endOverlay.type]);

  function handleEndVideoClose() {
    try { if (endVideoRef.current) { endVideoRef.current.pause(); endVideoRef.current.currentTime = 0; } } catch (e) {}
    try { if (endVideoMusicSwitchTimerRef.current) { clearTimeout(endVideoMusicSwitchTimerRef.current); endVideoMusicSwitchTimerRef.current = null; } } catch (e) {}
    try { const inst = endVideoMusicInstRef.current; if (inst) { try { if (inst.intervalId) clearInterval(inst.intervalId); } catch (e) {} try { inst.musicGain.disconnect(); } catch (e) {} try { inst.sfxGain.disconnect(); } catch (e) {} try { inst.ctx.close(); } catch (e) {} endVideoMusicInstRef.current = null; } } catch (e) {}
    try { setShowEndVideo(false); setShowEndVideoClose(false); setEndOverlay({ type: null, visible: false }); setNewGameModal({ open: true }); setTab('deck'); } catch (e) {}
  }

  const [musicOn, setMusicOn] = useState(false);
  const [musicTrack, setMusicTrack] = useState<number>(2); // default to track 2 on start
  const [disableAutoSwitch, setDisableAutoSwitch] = useState(true); // stay on track by default

  // effect text scaling: base used historically for enlarged trick detail (3), reduce by 1.8x per request
  const ENLARGED_EFFECT_BASE = 3;
  const ENLARGED_EFFECT_SCALE = ENLARGED_EFFECT_BASE / 1.8; // ~=1.6667
  const manualTrackChangeRef = useRef(false);
  const isCrossfadingRef = useRef(false);
  const [bailAnim, setBailAnim] = useState<{open:boolean; owner?: 'player'|'opponent'; uniqueId?: string; instant?: boolean}>({open:false});
  const [coinReveal, setCoinReveal] = useState(false);

  // Play distinct bail sound when the bail animation opens (so sound aligns with visual)
  useEffect(() => {
    try {
      if (bailAnim.open) {
        if ((bailAnim as any).instant) playSfx('instant-bail');
        else playSfx('bail');
      }
    } catch (e) {}
  }, [bailAnim.open]);
  // Track the last instant card played so we can show contextual UI when it applies bail damage
  const lastInstantRef = useRef<{ card: RuntimeCard; owner: 'player'|'opponent' } | null>(null);
  // bail hit modal removed: we now use bailAnim + logs for bail visual/feedback
  // start faders at max on page load
  const [musicVol, setMusicVol] = useState<number>(0.8);
  const [sfxVol, setSfxVol] = useState<number>(0.5);
  const [musicSpeed, setMusicSpeed] = useState<number>(1.0); // multiplier: 0.5 = half speed, 2.0 = double speed

  // Ref to remember previous music speed when temporarily speeding up for trick flips
  const prevMusicSpeedRef = useRef<number | null>(null);
  // Overlay instance used to temporarily play a faster version of the track while leaving the main instance intact
  const overlayMusicRef = useRef<{ ctx: AudioContext; musicGain: GainNode; sfxGain: GainNode; intervalId: number } | null>(null);
  // remember if we stopped the main music when creating overlay (so we can restart it)
  const overlayStoppedMainRef = useRef<boolean>(false);

  function speedUpMusicForTricks(trackOverride?: number) {
    try {
      if (!musicOn) return;
      if (overlayMusicRef.current) return; // already active
      // remember base music speed so we can compute target
      prevMusicSpeedRef.current = musicSpeed;
      const targetSpeed = Math.min(2.0, Math.max(0.5, (musicSpeed || 1) * (4/3)));

      const trackToUse = typeof trackOverride === 'number' ? trackOverride : musicTrack;

      // If overlay will use TRACK 1 exclusively, stop the main music instance to ensure track 2 cannot bleed through.
      try {
        if (trackToUse === 1 && musicOn && musicCtxRef.current) {
          // stop main music and remember to restart it later
          try { stopMusic(); overlayStoppedMainRef.current = true; } catch (e) { overlayStoppedMainRef.current = false; }
        } else {
          overlayStoppedMainRef.current = false;
        }
      } catch (e) { overlayStoppedMainRef.current = false; }

      // create a faster overlay instance and instantly switch volumes (no crossfade)
      const inst = createMusicInstance(trackToUse, 0, targetSpeed);
      if (!inst) return;
      const newCtx = inst.ctx;
      const newMusicGain = inst.musicGain;
      const newSfxGain = inst.sfxGain;
      const newInterval = inst.intervalId;

      // guard: if overlay already existed, don't replace
      if (overlayMusicRef.current) return;

      try {
        const now = newCtx.currentTime;
        // Make trick-line overlay quieter for track 1 by reducing its base scale by 30%
        const baseScale = trackToUse === 2 ? 0.35 : 0.495;
        const trickLineReduction = trackToUse === 1 ? 0.7 : 1.0; // 30% quieter for track 1
        const overlayTargetScale = Math.max(0, Math.min(1, musicVol)) * (baseScale * trickLineReduction);
        try { newMusicGain.gain.cancelScheduledValues(now); } catch {}
        newMusicGain.gain.setValueAtTime(overlayTargetScale, now);
        try { newSfxGain.gain.cancelScheduledValues(now); } catch {}
        newSfxGain.gain.setValueAtTime(sfxVol, now);

        // If we did not stop the main music above, instantly lower main music gain (mute main if overlay uses a different track to avoid overlap)
        if (!overlayStoppedMainRef.current && musicGainRef.current && musicCtxRef.current) {
          const mainNow = musicCtxRef.current.currentTime;
          const reduced = (trackToUse !== musicTrack) ? 0 : Math.max(0, Math.min(1, musicVol)) * (musicTrack === 2 ? 0.18 : 0.25);
          try { musicGainRef.current.gain.cancelScheduledValues(mainNow); } catch {}
          musicGainRef.current.gain.setValueAtTime(reduced, mainNow);
        }

        overlayMusicRef.current = { ctx: newCtx, musicGain: newMusicGain, sfxGain: newSfxGain, intervalId: newInterval };

        // remember overlay speed
        setMusicSpeed(targetSpeed);
      } catch (e) { console.warn('speedUpMusicForTricks overlay error', e); }

    } catch (e) { console.warn('speedUpMusicForTricks error', e); }
  }

  async function restoreMusicAfterTricks() {
    try {
      // if overlay isn't active, restore saved musicSpeed state if any
      if (!overlayMusicRef.current) {
        if (prevMusicSpeedRef.current != null) {
          setMusicSpeed(prevMusicSpeedRef.current);
          prevMusicSpeedRef.current = null;
        }
        return;
      }

      const overlay = overlayMusicRef.current;
      // Immediately stop overlay and restore main music to full volume and speed
      try {
        if (overlay) {
          if (overlay.intervalId) clearInterval(overlay.intervalId);
          try { overlay.musicGain.disconnect(); } catch {}
          try { overlay.sfxGain.disconnect(); } catch {}
          try { overlay.ctx.close(); } catch {}
          overlayMusicRef.current = null;
        }

        if (overlayStoppedMainRef.current) {
          // If we stopped the main music when starting the overlay, restart it now so track 2 resumes
          try { startMusic(); } catch (e) { console.warn('Failed to restart main music after overlay', e); }
          overlayStoppedMainRef.current = false;
        } else {
          if (musicGainRef.current && musicCtxRef.current) {
            const mainNow = musicCtxRef.current.currentTime;
            const full = Math.max(0, Math.min(1, musicVol)) * (musicTrack === 2 ? 0.35 : 0.495);
            musicGainRef.current.gain.setValueAtTime(full, mainNow);
          }
        }

        if (prevMusicSpeedRef.current != null) {
          setMusicSpeed(prevMusicSpeedRef.current);
          prevMusicSpeedRef.current = null;
        }
      } catch (e) { console.warn('restoreMusicAfterTricks error', e); }

    } catch (e) { console.warn('restoreMusicAfterTricks error', e); }
  }

  // Defensive: ensure any opponent cards removed from hand end up in opponentDiscard if they are not moved elsewhere.
  const prevOppHandRef = useRef<string[]>([]);
  useEffect(() => {
    try {
      const prev = prevOppHandRef.current || [];
      const current = (state.opponentHand || []).map((c) => c.uniqueId);
      const removed = prev.filter((id) => !current.includes(id));
      if (removed && removed.length) {
        // For each removed uniqueId, delay placeholder creation slightly to allow concurrent moves (e.g., moveToOpponentDiscard)
        removed.forEach((uid) => {
          setTimeout(() => {
            try {
              const exists = (state.opponentDiscard || []).some((c) => c.uniqueId === uid) || (state.opponentDeck || []).some((c) => c.uniqueId === uid) || (state.opponentSkaters || []).some((c) => c.uniqueId === uid) || (state.opponentObstacles || []).some((c) => c.uniqueId === uid) || (state.opponentProSkaters || []).some((c) => c.uniqueId === uid) || (state.trickLine || []).some((c) => c.uniqueId === uid) || (state.opponentHand || []).some((c) => c.uniqueId === uid);
              if (exists) return;
              // re-check combined zones (deck/discard/hand/fields) in case another async moved it
              let found: RuntimeCard | null = null;
              try {
                const combined = [...(state.opponentDeck || []), ...(state.opponentDiscard || []), ...(state.opponentSkaters || []), ...(state.opponentObstacles || []), ...(state.opponentHand || []), ...(state.trickLine || [])];
                found = combined.find((c) => c.uniqueId === uid) ?? null;
              } catch (e) { found = null; }
              if (!found) {
                // If we could not locate the removed card in any known pool, do NOT create a placeholder Unknown card —
                // creating placeholders causes 'Unknown (...)' to appear in the discard UI. Instead, log and skip.
                console.warn(`ensure opponent discard: could not locate removed opponent card uid=${uid}; skipping placeholder`);
                return;
              }
              try { moveToOpponentDiscard([found as RuntimeCard]); } catch (e) { console.warn('ensure opponent discard failed', e); }
            } catch (e) { console.warn('ensure opponent discard loop error', e); }
          }, 120);
        });
      }
      prevOppHandRef.current = current;
    } catch (e) { console.warn('prevOppHand tracking error', e); }
  }, [state.opponentHand, state.opponentDeck, state.opponentDiscard, state.opponentSkaters, state.opponentObstacles, state.opponentProSkaters, state.trickLine]);

  // Ensure opponent does not accumulate multiple copies of the same base card across opponent-only pools
  // NOTE: We intentionally exclude the shared player trickLine from this dedupe to avoid dropping player tricks
  useEffect(() => {
    try {
      setState((s) => {
        const pools: Array<{ key: keyof GameState; list: RuntimeCard[] }> = [
          { key: 'opponentSkaters', list: s.opponentSkaters },
          { key: 'opponentObstacles', list: s.opponentObstacles },
          { key: 'opponentProSkaters', list: s.opponentProSkaters },
          { key: 'opponentHand', list: s.opponentHand },
          { key: 'opponentDeck', list: s.opponentDeck },
          { key: 'opponentDiscard', list: s.opponentDiscard },
        ];
        const seenIds = new Set<number>();
        let changed = false;
        const newState: any = { ...s };
        for (const p of pools) {
          const nextArr: RuntimeCard[] = [];
          for (const c of (p.list || [])) {
            if (!c) continue;
            if (seenIds.has(c.id)) {
              // drop duplicate
              changed = true;
              continue;
            }
            seenIds.add(c.id);
            nextArr.push(c);
          }
          // only set if different
          const origIds = ((s as any)[p.key] || []).map((x:any) => x.id);
          const newIds = nextArr.map((x) => x.id);
          if (origIds.length !== newIds.length || origIds.some((v:any,i:number) => v !== newIds[i])) {
            newState[p.key] = nextArr;
            changed = true;
          }
        }
        if (changed) return newState as GameState;
        return s;
      });
    } catch (e) { console.warn('opponent pool dedupe error', e); }
  }, [state.opponentHand, state.opponentDeck, state.opponentDiscard, state.opponentSkaters, state.opponentObstacles, state.opponentProSkaters]);

  // refs for slider elements to support pointer drag to exact position
  const musicSliderRef = useRef<HTMLInputElement | null>(null);
  const sfxSliderRef = useRef<HTMLInputElement | null>(null);
  const speedSliderRef = useRef<HTMLInputElement | null>(null);

  // Helper that maps pointer position on the input to its numeric value and sets state
  function handleRangePointer(e: React.PointerEvent<HTMLInputElement>, setter: (v:number)=>void, min: number, max: number) {
    try {
      const target = e.currentTarget as HTMLInputElement;
      const rect = target.getBoundingClientRect();
      const x = e.clientX;
      let t = (x - rect.left) / Math.max(1, rect.width);
      t = Math.max(0, Math.min(1, t));
      const value = min + t * (max - min);
      setter(Number(Number(value).toFixed(2)));
    } catch (err) {}
  }

  // Ensure we also support pointer capture events so dragging outside element continues updating
  function onRangePointerDown(e: React.PointerEvent<HTMLInputElement>, setter:(v:number)=>void, min:number, max:number) {
    try { (e.currentTarget as HTMLInputElement).setPointerCapture?.(e.pointerId); } catch {}
    handleRangePointer(e, setter, min, max);
  }
  function onRangePointerMove(e: React.PointerEvent<HTMLInputElement>, setter:(v:number)=>void, min:number, max:number) {
    if ((e.buttons ?? 0) === 0) return; // only update while pressing
    handleRangePointer(e, setter, min, max);
  }
  function onRangePointerUp(e: React.PointerEvent<HTMLInputElement>, setter:(v:number)=>void, min:number, max:number) {
    try { (e.currentTarget as HTMLInputElement).releasePointerCapture?.(e.pointerId); } catch {}
    handleRangePointer(e, setter, min, max);
  }

  function playKick(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    // Layered kick: sub-bass sine + mid transient
    const sub = ctx.createOscillator(); const subG = ctx.createGain();
    sub.type = 'sine'; sub.frequency.setValueAtTime(60, now);
    subG.gain.setValueAtTime(0.0001, now);
    subG.gain.exponentialRampToValueAtTime(0.28, now + 0.01);
    subG.gain.exponentialRampToValueAtTime(0.0005, now + 0.6);
    sub.connect(subG);

    const body = ctx.createOscillator(); const bodyG = ctx.createGain();
    body.type = 'sine'; body.frequency.setValueAtTime(150, now);
    // pitch drop for punch
    body.frequency.exponentialRampToValueAtTime(55, now + 0.18);
    bodyG.gain.setValueAtTime(0.0001, now);
    bodyG.gain.exponentialRampToValueAtTime(0.9, now + 0.005);
    bodyG.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    body.connect(bodyG);

    // slight saturation emulation via very low-gain second oscillator
    const thump = ctx.createOscillator(); const thumpG = ctx.createGain();
    thump.type = 'triangle'; thump.frequency.setValueAtTime(120, now);
    thumpG.gain.setValueAtTime(0.02, now);
    thump.connect(thumpG);

    // mix and route
    const mix = ctx.createGain(); mix.gain.value = 0.8;
    subG.connect(mix);
    bodyG.connect(mix);
    thumpG.connect(mix);
    mix.connect(masterGain);

    sub.start(now); sub.stop(now + 0.6);
    body.start(now); body.stop(now + 0.35);
    thump.start(now); thump.stop(now + 0.22);
  }

  function playHat(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    // two layered hats with slight detune for width
    const o1 = ctx.createOscillator(); const g1 = ctx.createGain();
    o1.type = 'triangle'; o1.frequency.setValueAtTime(4800, now);
    g1.gain.setValueAtTime(0.0001, now); g1.gain.linearRampToValueAtTime(0.08, now + 0.002); g1.gain.exponentialRampToValueAtTime(0.0005, now + 0.09);

    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.type = 'triangle'; o2.frequency.setValueAtTime(5400, now);
    g2.gain.setValueAtTime(0.0001, now); g2.gain.linearRampToValueAtTime(0.04, now + 0.002); g2.gain.exponentialRampToValueAtTime(0.0003, now + 0.09);

    o1.connect(g1); g1.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);
    o1.start(now); o1.stop(now + 0.12);
    o2.start(now); o2.stop(now + 0.12);
  }

  function playSnare(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    // layered snare: tonal body + noise-ish triangle burst
    const body = ctx.createOscillator(); const bodyG = ctx.createGain();
    body.type = 'triangle'; body.frequency.setValueAtTime(220, now);
    bodyG.gain.setValueAtTime(0.0001, now); bodyG.gain.linearRampToValueAtTime(0.22, now + 0.003); bodyG.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    const buzz = ctx.createOscillator(); const buzzG = ctx.createGain();
    buzz.type = 'square'; buzz.frequency.setValueAtTime(360, now);
    buzzG.gain.setValueAtTime(0.02, now); buzzG.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);

    body.connect(bodyG); buzz.connect(buzzG);
    bodyG.connect(masterGain); buzzG.connect(masterGain);

    body.start(now); body.stop(now + 0.22);
    buzz.start(now); buzz.stop(now + 0.16);
  }

  // Crushed/bitcrushed snare for track 1: noise + body through waveshaper and filtering
  function playCrushedSnare(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    // noise burst
    const bufferSize = 2 * ctx.sampleRate;
    const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    const noise = ctx.createBufferSource(); noise.buffer = noiseBuf;

    const noiseG = ctx.createGain(); noiseG.gain.setValueAtTime(0.0001, now); noiseG.gain.linearRampToValueAtTime(0.06, now + 0.004); noiseG.gain.exponentialRampToValueAtTime(0.00002, now + 0.22);

    // tonal body (lowered frequency for darker snare)
    const body = ctx.createOscillator(); const bodyG = ctx.createGain();
    body.type = 'triangle'; body.frequency.setValueAtTime(90, now);
    bodyG.gain.setValueAtTime(0.0001, now); bodyG.gain.linearRampToValueAtTime(0.08, now + 0.006); bodyG.gain.exponentialRampToValueAtTime(0.00002, now + 0.28);

    // waveshaper for crunchy/bitcrush-like tone (milder)
    const shaper = ctx.createWaveShaper();
    function makeCrushCurve(amount = 50) {
      const n = 1024; const curve = new Float32Array(n);
      const k = typeof amount === 'number' ? amount : 50;
      for (let i = 0; i < n; i++) {
        const x = (i * 2) / n - 1;
        curve[i] = Math.tanh(x * k);
      }
      return curve;
    }
    shaper.curve = makeCrushCurve(10);
    shaper.oversample = 'none';

    // filtering to shape the crunch — allow lower fundamentals through
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 60;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4000;

    // small bit-reduction via periodic sample-and-hold imitation using delay modulation
    const delay = ctx.createDelay(); delay.delayTime.value = 0.0012; // tiny delay
    const delayGain = ctx.createGain(); delayGain.gain.value = 0.16;

    // output gain to control overall snare level
    const outGain = ctx.createGain(); outGain.gain.value = 0.35;

    noise.connect(noiseG); noiseG.connect(shaper);
    body.connect(bodyG); bodyG.connect(shaper);

    shaper.connect(hp); hp.connect(lp); lp.connect(delay);
    delay.connect(delayGain); delayGain.connect(outGain);

    // route dry to outGain for controlled punch
    shaper.connect(outGain);
    outGain.connect(masterGain);

    noise.start(now); noise.stop(now + 0.22);
    body.start(now); body.stop(now + 0.20);
  }

  function playChord(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    const freqs = [220, 277.18, 329.63]; // A, C#, E (A major-ish)
    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(0.14, now + 0.02);
    gainNode.gain.exponentialRampToValueAtTime(0.0008, now + 1.4);

    // light stereo spread and detune
    freqs.forEach((f, idx) => {
      const pan = ctx.createStereoPanner(); pan.pan.value = (idx - 1) * 0.25;
      const o = ctx.createOscillator(); const o2 = ctx.createOscillator();
      o.type = 'sine'; o.frequency.setValueAtTime(f, now);
      o2.type = 'sine'; o2.frequency.setValueAtTime(f * 1.003, now);
      const g = ctx.createGain(); g.gain.value = 0.12;
      o.connect(g); o2.connect(g);
      g.connect(pan); pan.connect(gainNode);
      o.start(now); o.stop(now + 1.0);
      o2.start(now); o2.stop(now + 1.0);
    });

    // gentle pad layer for warmth
    const pad = ctx.createOscillator(); const padG = ctx.createGain();
    pad.type = 'triangle'; pad.frequency.setValueAtTime(110, now);
    padG.gain.setValueAtTime(0.0001, now); padG.gain.linearRampToValueAtTime(0.06, now + 0.04); padG.gain.exponentialRampToValueAtTime(0.0007, now + 2.0);
    pad.connect(padG); padG.connect(gainNode);
    pad.start(now); pad.stop(now + 1.6);

    gainNode.connect(masterGain);
  }

  function playLead(ctx: AudioContext, masterGain: GainNode, freq: number, durSec: number = 0.25) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    // softer attack and subtle sustain
    g.gain.linearRampToValueAtTime(0.12, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.006, now + durSec);

    // two detuned oscillators for lushness
    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    const o3 = ctx.createOscillator(); const g3 = ctx.createGain();
    o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 1.498, now); g2.gain.setValueAtTime(0.03, now);
    o3.type = 'sine'; o3.frequency.setValueAtTime(freq * 0.997, now); g3.gain.setValueAtTime(0.02, now);

    // subtle delay for fullness
    const delay = ctx.createDelay(); delay.delayTime.value = 0.12;
    const fb = ctx.createGain(); fb.gain.value = 0.18;
    delay.connect(fb); fb.connect(delay);
    const delayMix = ctx.createGain(); delayMix.gain.value = 0.25; delay.connect(delayMix);

    o.connect(g); g.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);
    o3.connect(g3); g3.connect(masterGain);

    // route a small amount to delay
    g.connect(delay); delayMix.connect(masterGain);

    o.start(now); o.stop(now + durSec + 0.08);
    o2.start(now); o2.stop(now + durSec + 0.08);
    o3.start(now); o3.stop(now + durSec + 0.08);
  }

  // Softer lead for track 2 (triangle wave, gentler envelope)
  function playLeadSoft(ctx: AudioContext, masterGain: GainNode, freq: number, durSec: number = 0.22) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.08, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.003, now + durSec);

    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 1.002, now); g2.gain.setValueAtTime(0.02, now);

    o.connect(g); g.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);

    o.start(now); o.stop(now + durSec + 0.04);
    o2.start(now); o2.stop(now + durSec + 0.04);
  }

  function playCounter(ctx: AudioContext, masterGain: GainNode, freq: number, durSec: number = 0.18) {
    // counter melody: plucked/bright complementary voice
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.12, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0006, now + durSec);

    // tiny detuned layer for width
    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 1.02, now); g2.gain.setValueAtTime(0.02, now);

    // subtle stereo placement
    const pan = ctx.createStereoPanner(); pan.pan.value = -0.25;

    o.connect(g); g.connect(pan); pan.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);

    o.start(now); o.stop(now + durSec + 0.05);
    o2.start(now); o2.stop(now + durSec + 0.05);
  }

  function playBass(ctx: AudioContext, masterGain: GainNode, freq: number) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(freq / 2, now);
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.18, now + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, now + 0.9);
    o.connect(g); g.connect(masterGain);
    o.start(now); o.stop(now + 0.9);
  }

  // Chip / Pokemon-style lead (short, square-ish)
  function playChipLead(ctx: AudioContext, masterGain: GainNode, freq: number, durSec: number = 0.14) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'square'; o.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    // very snappy envelope for chiptune feel
    g.gain.linearRampToValueAtTime(0.18, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, now + durSec);

    // subtle pulse detune
    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.type = 'square'; o2.frequency.setValueAtTime(freq * 1.002, now); g2.gain.setValueAtTime(0.02, now);

    // tiny bitcrusher-like effect via wave-shaping could be added, but keep simple
    o.connect(g); g.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);

    o.start(now); o.stop(now + durSec + 0.02);
    o2.start(now); o2.stop(now + durSec + 0.02);
  }

  function playPulseBass(ctx: AudioContext, masterGain: GainNode, freq: number, durSec: number = 0.22) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'square'; o.frequency.setValueAtTime(freq, now);
    // pulse width modulation imitation via detuned second oscillator at lower gain
    const o2 = ctx.createOscillator(); const g2 = ctx.createGain();
    o2.type = 'sawtooth'; o2.frequency.setValueAtTime(freq * 0.5, now); g2.gain.setValueAtTime(0.03, now);

    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.16, now + 0.002); g.gain.exponentialRampToValueAtTime(0.0005, now + durSec);
    o.connect(g); g.connect(masterGain);
    o2.connect(g2); g2.connect(masterGain);
    o.start(now); o.stop(now + durSec + 0.03);
    o2.start(now); o2.stop(now + durSec + 0.03);
  }

  function playChipPerc(ctx: AudioContext, masterGain: GainNode) {
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(1200, now);
    g.gain.setValueAtTime(0.0001, now); g.gain.linearRampToValueAtTime(0.06, now + 0.001); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    o.connect(g); g.connect(masterGain);
    o.start(now); o.stop(now + 0.06);
  }

  // Create a standalone music instance (AudioContext, gains, and interval) for a specific track.
  // Returns an object with ctx, musicGain, sfxGain, intervalId.
  function createMusicInstance(track: number, initialVolume: number, speedOverride?: number) {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx();
    const root = ctx.createGain(); root.gain.value = 1.0; root.connect(ctx.destination);
    const musicGain = ctx.createGain();
    const sfxGain = ctx.createGain();
    const scale = track === 2 ? 0.35 : 0.495;
    musicGain.gain.value = initialVolume * scale; // caller can set to 0 and ramp
    sfxGain.gain.value = sfxVol;
    musicGain.connect(root);
    sfxGain.connect(root);

    // reverb network routed to music only
    const reverbDelay = ctx.createDelay(); reverbDelay.delayTime.value = 0.18;
    const reverbFB = ctx.createGain(); reverbFB.gain.value = 0.35;
    const reverbWet = ctx.createGain(); reverbWet.gain.value = 0.22;
    reverbDelay.connect(reverbFB); reverbFB.connect(reverbDelay);
    reverbDelay.connect(reverbWet); reverbWet.connect(musicGain);

    const bpmBase = (track === 2 ? 50 : 100);
    const bpm = bpmBase * Math.max(0.1, (typeof speedOverride === 'number' ? speedOverride : musicSpeed));
    const beatMs = 60000 / bpm;
    let tick = 0;

    // reuse melody/pattern constants from startMusic
    const BEATS_PER_MEASURE = 4;
    const TICKS_PER_BEAT = 2;
    const PHRASE_MEASURES = 4;
    const PHRASES = 4;
    const MEASURES = PHRASE_MEASURES * PHRASES;
    const TOTAL_TICKS = BEATS_PER_MEASURE * TICKS_PER_BEAT * MEASURES;

    const patterns = [
      [261.63, 293.66, 329.63, 369.99, 392.00, 440.00, 493.88, 523.25]
    ];
    const transposeSemitones = 3;
    const transposeFactor = Math.pow(2, transposeSemitones / 12);
    const pkPatternsBase = [
      [146.83, 164.81, 174.61, 196.00],
      [220.00, 246.94, 261.63, 293.66],
      [174.61, 196.00, 220.00, 246.94],
    ];
    const pkPatterns = pkPatternsBase.map((arr) => arr.map((f) => f * transposeFactor));

    const intervalId = window.setInterval(() => {
      try {
        if (pausedRef.current) return;
        if (!ctx || !musicGain || !sfxGain) return;
        const c = ctx;
        const mg = musicGain;
        const sg = sfxGain;

        if (track === 1) {
          if (tick % 4 === 0) try { playKick(c, sg); } catch {}
          if (tick % 8 === 6 && Math.random() < 0.6) try { playKick(c, sg); } catch {}
          try { playHat(c, sg); } catch {}
          if (tick % 2 === 1 && Math.random() < 0.65) try { playHat(c, sg); } catch {}
          if (tick % 8 === 2 || tick % 8 === 6) try { playCrushedSnare(c, sg); } catch {}
          if (tick % 8 === 0) {
            try { playChord(c, mg); } catch {}
            if (Math.random() < 0.15) setTimeout(() => { try { playChord(c, mg); } catch {} }, 100);
          }

          const CHORD_PATTERN = [261.63, 293.66, 261.63, 293.66];
          const ticksPerMeasure = BEATS_PER_MEASURE * TICKS_PER_BEAT;
          const currentMeasure = Math.floor(tick / ticksPerMeasure) % MEASURES;
          const measureInPhrase = currentMeasure % PHRASE_MEASURES;
          const chordRoot = CHORD_PATTERN[measureInPhrase];
          const chordTonesMap: Record<number, number[]> = {
            261.63: [261.63, 329.63, 392.00],
            293.66: [293.66, 369.99, 440.00]
          };
          const chordTones = chordTonesMap[chordRoot] || chordTonesMap[261.63];
          const transposedPattern = patterns[0].map((f) => f * (chordRoot / 261.63));

          if (tick % 4 === 0) try { playPulseBass(c, mg, chordRoot * 0.5, 0.18); } catch {}
          if (tick % 4 === 3) try { playPulseBass(c, mg, chordTones[1] * 0.25, 0.14); } catch {}
          const arp = [chordTones[0], chordTones[1], chordTones[2], chordTones[1]];
          if (tick % 1 === 0) {
            const aStep = tick % arp.length;
            try { playCounter(c, mg, arp[aStep] * 0.5, 0.12); } catch {}
          }

          const melodyC = [261.63, 293.66, 329.63, 369.99, 392.00, 440.00, 493.88, 523.25];
          const melodyD = [293.66, 329.63, 369.99, 392.00, 440.00, 493.88, 523.25, 587.33];
          const mel = chordRoot === 261.63 ? melodyC : melodyD;

          if (tick % 4 === 1) {
            const mStep = Math.floor((tick / 4)) % mel.length;
            const note = mel[mStep];
            try { playLead(c, mg, note, 0.32); } catch {}
            try { const harmFreq = mel[(mStep + 2) % mel.length] * 0.75; if (Math.random() < 0.6) playCounter(c, mg, harmFreq, 0.18); } catch {}
          }

          if (tick % 2 === 1 && Math.random() < 0.14) {
            const lick = chordTones[Math.floor(Math.random() * chordTones.length)];
            try { playLead(c, mg, lick, 0.10); } catch {}
          }

          if (Math.random() < 0.12 && tick % 4 === 0) {
            const runLen = 3 + Math.floor(Math.random() * 4);
            for (let i = 0; i < runLen; i++) {
              const note = chordTones[i % chordTones.length];
              const dur = 0.07;
              setTimeout(() => { try { playLead(c, mg, note, dur); } catch {} }, Math.round(i * (beatMs / 4)));
            }
          }

          if (Math.random() < 0.18 && tick % 4 === 0) {
            const runLen = 3 + Math.floor(Math.random() * 5);
            for (let i = 0; i < runLen; i++) {
              const base = transposedPattern[(i + 1) % transposedPattern.length];
              const note = base * (Math.random() < 0.12 ? 2.0 : 1.0);
              const dur = 0.04 + Math.random() * 0.02;
              const velocityDelay = Math.round(i * (beatMs / 8));
              setTimeout(() => { try { playLead(c, mg, note, dur); } catch {} }, velocityDelay);
            }
          }

        } else {
          const p = pkPatterns[Math.floor(Date.now() / 8000) % pkPatterns.length];
          const tonic = p[0];
          const pent = [261.63, 293.66, 329.63, 392.00, 440.00, 493.88];
          if (tick % 8 === 0) {
            try { playChord(c, mg); } catch {}
            try { playBass(c, mg, tonic); } catch {}
            try { playCounter(c, mg, p[1] * 0.5, 0.5); } catch {}
          }
          const ticksPerMeasure = BEATS_PER_MEASURE * TICKS_PER_BEAT;
          if (tick % ticksPerMeasure === 0) {
            const measureMs = BEATS_PER_MEASURE * beatMs;
            const Cmaj7 = [261.63, 329.63, 392.00, 493.88];
            const Dm7 = [293.66, 349.23, 440.00, 523.25];
            const arpeggio = (track2PhraseRef.current % 2 === 0) ? Cmaj7 : Dm7;
            const rhythmPatterns = [[1,1,1,1],[0.5,0.5,0.5,0.5,1,1],[0.25,0.25,0.5,0.5,1,1,0.5]];
            const rhythm = rhythmPatterns[track2PhraseRef.current % rhythmPatterns.length];
            let cum = 0; let noteIdx = 0;
            for (let i = 0; i < rhythm.length; i++) {
              const durBeats = rhythm[i];
              const durMs = Math.round(durBeats * beatMs);
              const freq = arpeggio[noteIdx % arpeggio.length];
              setTimeout(() => { try { playLeadSoft(c, mg, freq, Math.max(0.06, durMs / 1000)); } catch (e) {} }, cum);
              cum += durMs; noteIdx++; }

            // Every 4 measures, play a descending eighth-note major7 arpeggio (C5-B4-G4-E4-C4) then ascend back up
            try {
              const ticksPerMeasure2 = BEATS_PER_MEASURE * TICKS_PER_BEAT;
              const currentMeasure2 = Math.floor(tick / ticksPerMeasure2) % MEASURES;
              if (currentMeasure2 % 4 === 0) {
                const desc = [523.25, 493.88, 392.00, 329.63, 261.63];
                let offset = 0;
                for (let ni = 0; ni < desc.length; ni++) {
                  const f = desc[ni];
                  setTimeout(() => { try { playLeadSoft(c, mg, f, Math.max(0.06, (beatMs/2)/1000)); } catch (e) {} }, offset);
                  offset += Math.round(beatMs / 2);
                }
                // ascend back
                for (let ni = desc.length - 1; ni >= 0; ni--) {
                  const f = desc[ni];
                  setTimeout(() => { try { playLeadSoft(c, mg, f, Math.max(0.06, (beatMs/2)/1000)); } catch (e) {} }, offset);
                  offset += Math.round(beatMs / 2);
                }
              }
            } catch (e) { }

            track2PhraseRef.current = (track2PhraseRef.current + 1) % 2;
          }
          if (tick % 16 === 12) { try { playHat(c, sg); } catch {} }
          if (tick % 4 === 2) { const step = Math.floor((tick / 4)) % pent.length; try { playCounter(c, mg, pent[step] * 0.66, 0.6); } catch (e) {} }
        }
        tick = (tick + 1) % TOTAL_TICKS;
      } catch (e) { console.warn('music instance tick error', e); }
    }, beatMs / 2);

    return { ctx, musicGain, sfxGain, intervalId };
  }

  function startMusic() {
    try {
      if (musicCtxRef.current) return;
      // create instance with zero initial volume so we can fade in
      const inst = createMusicInstance(musicTrack, 0);
      if (!inst) return;
      musicCtxRef.current = inst.ctx;
      musicGainRef.current = inst.musicGain;
      sfxGainRef.current = inst.sfxGain;
      musicIntervalRef.current = inst.intervalId;

      // schedule a gentle fade-in over 2 seconds to avoid jarring start
      try {
        if (musicCtxRef.current && musicGainRef.current) {
          const now = musicCtxRef.current.currentTime;
          const scale = musicTrack === 2 ? 0.35 : 0.495;
          const target = Math.max(0, Math.min(1, musicVol)) * scale;
          try { musicGainRef.current.gain.cancelScheduledValues(now); } catch {}
          // start at 0 then ramp to target over 2 seconds
          try { musicGainRef.current.gain.setValueAtTime(0.0, now); } catch {}
          try { musicGainRef.current.gain.linearRampToValueAtTime(target, now + 2.0); } catch {}
          // set sfx gain to current sfxVol (no fade)
          try { sfxGainRef.current.gain.setValueAtTime(Math.max(0, Math.min(1, sfxVol)), now); } catch {}
        }
      } catch (e) { console.warn('music fade-in schedule error', e); }

      // Try to resume the audio context in case browser started it suspended
      try {
        if (musicCtxRef.current && typeof musicCtxRef.current.resume === 'function') {
          const maybe = musicCtxRef.current.resume();
          if (maybe && typeof (maybe as any).then === 'function') {
            (maybe as any).then(() => setMusicOn(true)).catch(() => setMusicOn(true));
          } else {
            setMusicOn(true);
          }
        } else {
          setMusicOn(true);
        }
      } catch (e) { setMusicOn(true); }
    } catch (err) { console.warn('startMusic error', err); }
  }

  function stopMusic() {
    try {
      if (musicIntervalRef.current) { clearInterval(musicIntervalRef.current); musicIntervalRef.current = null; }
      if (musicGainRef.current) { try { musicGainRef.current.disconnect(); } catch {} musicGainRef.current = null; }
      if (sfxGainRef.current) { try { sfxGainRef.current.disconnect(); } catch {} sfxGainRef.current = null; }
      if (musicCtxRef.current) { try { musicCtxRef.current.close(); } catch {} musicCtxRef.current = null; }
      setMusicOn(false);
    } catch (err) { console.warn('stopMusic error', err); }
  }

  useEffect(() => {
    // stop music on unmount
    return () => stopMusic();
  }, []);

  // if track changes while music is on, switch instantly (no crossfade)
  useEffect(() => {
    if (!musicOn) return;
    try {
      // if this track change was manual via user selection, or anything else, just restart immediately
      manualTrackChangeRef.current = false;
      try { stopMusic(); } catch (e) {}
      try { startMusic(); } catch (e) {}
    } catch (err) { console.warn('restart music error', err); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicTrack]);

  // Automatically switch songs every 3 minutes while music is on.
  // Resets the timer whenever music is toggled or the track changes so the interval is measured from the last switch.
  useEffect(() => {
    try {
      if (!musicOn) return;
      if (songSwitchTimerRef.current) { clearInterval(songSwitchTimerRef.current); songSwitchTimerRef.current = null; }
      if (!musicOn || disableAutoSwitch) return;

      // Switch after a fixed 1 minute (60000 ms)
      const SWITCH_MS = 1 * 60 * 1000;

      songSwitchTimerRef.current = window.setInterval(() => {
        setMusicTrack((prev) => (prev === 1 ? 2 : 1));
      }, SWITCH_MS);
    } catch (err) { console.warn('song switch timer error', err); }
    return () => { try { if (songSwitchTimerRef.current) { clearInterval(songSwitchTimerRef.current); songSwitchTimerRef.current = null; } } catch (e) {} };
  }, [musicOn, musicTrack, disableAutoSwitch, musicSpeed]);

  // update music gain when slider changes
  useEffect(() => {
    try {
      if (musicGainRef.current && musicCtxRef.current) {
        const now = musicCtxRef.current.currentTime;
        const scale = 0.495;
        musicGainRef.current.gain.setValueAtTime(Math.max(0, Math.min(1, musicVol)) * scale, now);
      }
    } catch (e) { }
  }, [musicVol, musicTrack]);

  // update sfx gain when slider changes
  useEffect(() => {
    try {
      if (sfxGainRef.current && musicCtxRef.current) {
        const now = musicCtxRef.current.currentTime;
        sfxGainRef.current.gain.setValueAtTime(Math.max(0, Math.min(1, sfxVol)), now);
      }
    } catch (e) { }
  }, [sfxVol]);

  // restart music when speed changes so running instance uses updated BPM
  useEffect(() => {
    if (!musicOn) return;
    try {
      stopMusic();
      startMusic();
    } catch (e) { console.warn('music restart on speed change failed', e); }
  }, [musicSpeed]);

  // When the line score modal is closed, restore previous music speed if we had temporarily sped up
  useEffect(() => {
    try {
      if (!lineScoreModal.open) {
        // small delay to allow UI transitions to settle before restoring
        setTimeout(() => {
          try { restoreMusicAfterTricks(); } catch (e) {}
        }, 50);
      } else {
        // If running bot-vs-bot, auto-close the line summary so bots continue without player interaction
        if (botVsBot) {
          setTimeout(() => { try { setLineScoreModal({ open: false }); } catch (e) {} }, 50);
        }
      }
    } catch (e) {}
  }, [lineScoreModal.open, botVsBot]);

  // helper to format pick modal titles: Title-case each word (first letter uppercase)
  function formatPickerTitle(t?: string) {
    if (!t) return t;
    // Normalize spacing and title-case every word; preserve numbers and punctuation
    return String(t)
      .split(/\s+/)
      .map((w) => {
        if (!w) return w;
        // keep punctuation attached but title-case the alphabetic portion
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      })
      .join(' ');
  }

  // autoplay disabled: music will not start automatically on page open
  // (user toggles Music: ON to start)

  // coin reveal timing: show result partway through modal
  useEffect(() => {
    let t: any = null;
    try {
      if (coinModal.open) {
        setCoinReveal(false);
        // compute reveal delay dynamically: if using large modal, the flip animation is longer
        const revealDelay = Math.floor(((coinModalLarge ? COIN_FLIP_DURATION_MS * 1.8 : COIN_FLIP_DURATION_MS)) * 0.7);
        t = setTimeout(() => setCoinReveal(true), revealDelay);
        // set force-close as a backup in case modal gets stuck, but do not auto-close if pickers/prompts are active
        const anyBlockingCoin = pickModal.open || chooserModal.open || skaterTargetModal.open || obstacleTargetModal.open || handPickModal.open || drivePickModal.open || opponentHandPickModal.open || instantModal.open || pickActivatorRef.current || cardRevealModal.open || confirmModal.open || centerAlertModal.open;
        if (!anyBlockingCoin) {
          if (coinForceCloseTimerRef.current) { clearTimeout(coinForceCloseTimerRef.current); coinForceCloseTimerRef.current = null; }
          coinForceCloseTimerRef.current = window.setTimeout(() => {
            try { closeCoinModal(); } catch (e) {}
          }, 5000);
        }
      } else {
        setCoinReveal(false);
        if (coinForceCloseTimerRef.current) { clearTimeout(coinForceCloseTimerRef.current); coinForceCloseTimerRef.current = null; }
      }
    } catch (e) {}
    return () => { try { if (t) clearTimeout(t); if (coinForceCloseTimerRef.current) { clearTimeout(coinForceCloseTimerRef.current); coinForceCloseTimerRef.current = null; } } catch(e) {} };
  }, [coinModal.open, coinModalLarge]);

  // dice modal backup close
  useEffect(() => {
    // Do NOT auto-close dice modal; user must dismiss or game logic resolves it.
    return () => { try { if (diceForceCloseTimerRef.current) { clearTimeout(diceForceCloseTimerRef.current); diceForceCloseTimerRef.current = null; } } catch (e) {} };
  }, [diceModal.open]);


  const headerStats = useMemo(
    () => (
      <div className="text-center mb-3 rounded-xl p-2 ring-1 ring-black/80" style={{ backgroundColor: "white", color: "black", border: "2px solid rgba(0, 0, 0, 0.85)", maxWidth: 560, margin: "0 auto" }}>
        <div className="flex items-center justify-center gap-3">
          <div>
            <strong>Turn:</strong> {state.currentPlayer === "player" ? "Player" : "Opponent"} |
            <span className="ml-2">
              <strong>Your Deck:</strong> {state.playerDeck.length}
            </span>
            |
            <span className="ml-2">
              <strong>Opponent Hand:</strong> {state.opponentHand.length}
            </span>
            {/* Mobile: show small timer under deck info when running */}
            {isMobile && turnTimerRunning && (
              <div className="text-xs mt-1">Timer: {formatTimer(turnTimerSeconds)}</div>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-col items-center justify-center">
          {/* Desktop/Tablet: inline row */}
          {!isMobile ? (
            <div className="w-full max-w-[560px] bg-white text-black border border-black/80 rounded-md px-3 py-1 flex items-center justify-between gap-4 flex-nowrap" style={{ maxWidth: 560 }}>
              <div className="flex-1 flex items-center justify-start min-w-0">
                <button className={`btn btn-sm whitespace-nowrap px-2 py-1`} onClick={() => setMusicModalOpen(true)}>Music</button>
              </div>
              <div className="flex-1 flex items-center justify-center min-w-0">
                <div className="inline-flex items-center gap-2 px-2 py-1 rounded-md bg-white whitespace-nowrap" style={{ border: '0px' }}>
                  <button className={`btn ${aiDifficulty === 'standard' ? 'btn-primary' : ''} text-sm whitespace-nowrap px-2 py-1`} onClick={() => setAiDifficulty('standard')}>AI: Standard</button>
                  <button className={`btn ${aiDifficulty === 'very-hard' ? 'btn-primary' : ''} text-sm whitespace-nowrap px-2 py-1`} onClick={() => setAiDifficulty('very-hard')}>AI: Hard</button>
                </div>
              </div>
              <div className="flex-1 flex items-center justify-end min-w-0">
                <div className="inline-flex items-center gap-2">
                  <button className="btn btn-sm" title="Zoom out" onClick={() => setZoomPercent((p) => Math.max(50, p - 5))}>-</button>
                  <div style={{ padding: '4px 6px', borderRadius: 6, backgroundColor: 'white', color: 'black', fontSize: 12 }}>{zoomPercent}%</div>
                  <button className="btn btn-sm" title="Zoom in" onClick={() => setZoomPercent((p) => Math.min(200, p + 5))}>+</button>
                </div>
              </div>
            </div>
          ) : (
            /* Mobile: stacked rows, spaced and centered */
            <div className="w-full max-w-[560px] bg-white text-black border border-black/80 rounded-md px-3 py-2 flex flex-col items-center gap-2">
              <div className="w-full flex justify-center">
                <button className={`btn btn-sm whitespace-nowrap px-3 py-2`} onClick={() => setMusicModalOpen(true)}>Music</button>
              </div>
              <div className="w-full flex flex-wrap justify-center gap-2">
                <button className={`btn ${aiDifficulty === 'standard' ? 'btn-primary' : ''} whitespace-nowrap px-3 py-2`} onClick={() => setAiDifficulty('standard')}>AI: Standard</button>
                <button className={`btn ${aiDifficulty === 'very-hard' ? 'btn-primary' : ''} whitespace-nowrap px-3 py-2`} onClick={() => setAiDifficulty('very-hard')}>AI: Hard</button>
              </div>
              <div className="w-full flex justify-center">
                <div className="inline-flex items-center gap-2">
                  <button className="btn btn-sm" title="Zoom out" onClick={() => setZoomPercent((p) => Math.max(50, p - 5))}>-</button>
                  <div style={{ padding: '4px 6px', borderRadius: 6, backgroundColor: 'white', color: 'black', fontSize: 12 }}>{zoomPercent}%</div>
                  <button className="btn btn-sm" title="Zoom in" onClick={() => setZoomPercent((p) => Math.min(200, p + 5))}>+</button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="mt-1 text-sm" style={{ backgroundColor: "white", color: "black", padding: "6px", borderRadius: "8px", display: "inline-block", fontFamily: "Georgia, 'Times New Roman', serif" }}>Win: Turn 3 Skaters Pro!</div>
      </div>
    ),
    [state.currentPlayer, state.opponentHand.length, state.playerDeck.length, musicOn, musicTrack, musicVol, sfxVol, aiDifficulty, disableAutoSwitch, zoomPercent],
  );


  return (
    <div className="min-h-screen text-black overflow-auto bg-transparent">
      <div style={{ position: 'fixed', inset: 0, zIndex: -1, pointerEvents: 'none', backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3ae796f281da4271b8432364c5dca481?format=webp&width=1600")', backgroundSize: '120% auto', backgroundPosition: 'center top', opacity: 0.66, transform: 'scale(1.05)' }} />
      <div className="container py-6 pb-24" style={{ backgroundColor: "rgba(0, 0, 0, 0.28)", transform: `scale(${zoomPercent/100})`, transformOrigin: 'top center' }}>

        <div className="relative">
          <h1 className="text-center text-5xl md:text-6xl font-extrabold tracking-tight uppercase font-serif drop-shadow-sm" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>Trick Line TCG</h1>


          {/* View Field toggle shown when a full-screen non-coin/dice popup is open */}
          { (pickModal.open || chooserModal.open || fdrModal.open || cardRevealModal.open || activeCardModal.open || confirmModal.open || centerAlertModal.open || handPickModal.open || drivePickModal.open || opponentHandPickModal.open || proPopup.open) && !viewFieldMode && (
            <div className="absolute left-3 top-3">
                <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); setViewFieldMode(true); }}>View Field</button>
            </div>
          )}
        </div>

        <div className="mt-4 flex justify-center gap-2">
          <button className={"tab " + (tab === "game" ? "tab-active" : "")} onClick={() => setTab("game")}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm" style={{ backgroundColor: 'white', color: 'black' }}>
              <span>����</span>
              <span className="font-semibold">Game</span>
            </span>
          </button>
          <button className={"tab " + (tab === "rules" ? "tab-active" : "")} onClick={() => setTab("rules")}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm" style={{ backgroundColor: 'white', color: 'black' }}>
              <span>📘</span>
              <span className="font-semibold">Rules</span>
            </span>
          </button>
          <button className={"tab " + (tab === "deck" ? "tab-active" : "")} onClick={() => setTab("deck")}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm" style={{ backgroundColor: 'white', color: 'black' }}>
              <span>🃏</span>
              <span className="font-semibold">Deck Builder</span>
            </span>
          </button>
          <button className={"tab " + (tab === "bot" ? "tab-active" : "")} onClick={() => setTab("bot")}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm" style={{ backgroundColor: 'white', color: 'black' }}>
              <span>🤖</span>
              <span className="font-semibold">Bot Test</span>
            </span>
          </button>
          <button className={"tab " + (tab === "multiplayer" ? "tab-active" : "")} onClick={() => setTab("multiplayer")}>
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm" style={{ backgroundColor: 'white', color: 'black' }}>
              <span>🌐</span>
              <span className="font-semibold">Multiplayer</span>
            </span>
          </button>
        </div>

        {tab === "multiplayer" ? (
          <div className="mt-4">
            <Section title="Multiplayer Lobby">
              <div className="p-2">
                <div className="mb-2">
                  <label className="block text-sm font-medium mb-1">Display Name</label>
                  <input className="input w-full" value={mpName} onChange={(e:any) => setMpName(e.target.value)} placeholder="Player name (optional)" />
                </div>

                <div className="flex gap-2 mb-2">
                  <button className="btn btn-primary" onClick={async () => {
                    try {
                      setMpStatus('creating');
                      mpIsHostRef.current = true;
                      connectMultiplayer();
                      createRoom(state, mpName || undefined);
                      // create local lobby entry for host
                      const lobby = { players: [{ name: mpName || 'Player 1', deckOption: selectedDeck, ready: false }], started: false, first: null };
                      // host occupies seat 0
                      setLocalSeat(0);
                      const lobbyWithSeats = { players: [ { seat: 0, name: mpName || 'Player 1', deckOption: selectedDeck, ready: false }, { seat: 1, name: null, deckOption: null, ready: false } ], started: false, first: null };
                      setMpLobby(lobbyWithSeats);
                      try { emitLocalState({ __mpLobby: lobbyWithSeats }); } catch (e) { console.warn(e); }
                      setMpStatus('waiting');
                    } catch (e) { console.warn(e); setMpStatus('error'); }
                  }}>Create Game</button>
                  <button className="btn" onClick={() => { setTab('game'); }}>Back to Menu</button>
                </div>

                <div className="mb-2">
                  <label className="block text-sm font-medium mb-1">Join Game</label>
                  <input className="input w-full" value={mpRoomInput} onChange={(e:any) => setMpRoomInput(e.target.value)} placeholder="Enter room code" />
                </div>
                <div className="flex gap-2">
                  <button className="btn" onClick={async () => {
                    try {
                      if (!mpRoomInput) { await showCenterAlert('Please enter a room code', 'Invalid'); return; }
                      mpIsHostRef.current = false;
                      connectMultiplayer();
                      joinRoom(mpRoomInput, mpName || undefined);
                      // guest will occupy seat 1 by default (if available)
                      setLocalSeat(1);
                      const lobby = mpLobby || { players: [] } as any;
                      const nextPlayers = (lobby.players || []).slice();
                      nextPlayers[1] = { seat: 1, name: mpName || 'Player 2', deckOption: selectedDeck, ready: false };
                      const next = { ...(lobby || {}), players: nextPlayers };
                      setMpLobby(next);
                      try { emitLocalState({ __mpLobby: next }); } catch (e) {}
                      setMpStatus('joined');
                    } catch (e) { console.warn(e); setMpStatus('error'); }
                  }}>Join Game</button>
                  <button className="btn" onClick={() => setTab('game')}>Back to Menu</button>
                </div>

                <div className="mt-3 text-sm">Status: {mpStatus}{mpRoomCode ? ` — Room: ${mpRoomCode}` : ''}</div>

                {/* If both players joined and lobby exists, show deck selection (seat-based) */}
                {mpLobby && (mpLobby.players || []).length >= 2 && !mpLobby.started ? (
                  <div className="mt-4 p-2 bg-white rounded shadow">
                    <h4 className="font-semibold mb-2">Deck Selection</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {(mpLobby.players || []).map((pl:any, idx:number) => (
                        <div key={idx} className="p-2 border rounded">
                          <div className="flex items-center justify-between mb-2">
                            <div className="font-medium">{pl.name || `Player ${idx+1}`}</div>
                            <div className="text-sm font-medium">{pl.ready ? '✅ Ready' : '⏳ Not Ready'}</div>
                          </div>
                          <div className="mb-2 text-sm">Selected Deck: <strong>{deckLabel(pl.deckOption || selectedDeck)}</strong></div>

                          {/* If this is local seat, allow choosing */}
                          {(typeof pl.seat === 'number' && pl.seat === localSeat) && (
                            <div>
                              <label className="block text-sm mb-1">Choose Deck</label>
                              <select className="input w-full" value={pl.deckOption || selectedDeck} onChange={(e:any) => {
                                try {
                                  const opt = e.target.value;
                                  const next = { ...(mpLobby || { players: [] }) } as any;
                                  next.players = (next.players || []).slice();
                                  next.players[pl.seat] = { ...(next.players[pl.seat] || {}), seat: pl.seat, name: pl.name, deckOption: opt, ready: !!pl.ready };
                                  updateMpLobby({ players: next.players });
                                } catch (e) { console.warn(e); }
                              }}>
                                <option value="ai_flat">Freestyle</option>
                                <option value="ai_street">Street</option>
                                <option value="ai_park">Park</option>
                                <option value="ai_vert">Vert</option>
                                <option value="slot1">Saved Deck 1</option>
                                <option value="slot2">Saved Deck 2</option>
                                <option value="slot3">Saved Deck 3</option>
                              </select>
                              <div className="mt-2">
                                <button className={"btn " + (pl.ready ? '' : 'btn-primary')} onClick={() => {
                                  try {
                                    const next = { ...(mpLobby || { players: [] }) } as any;
                                    next.players = (next.players || []).slice();
                                    next.players[pl.seat] = { ...(next.players[pl.seat] || {}), seat: pl.seat, name: pl.name || (mpName || `Player ${pl.seat+1}`), deckOption: next.players[pl.seat].deckOption || selectedDeck, ready: true };
                                    updateMpLobby({ players: next.players });
                                  } catch (e) { console.warn(e); }
                                }}>{pl.ready ? 'Ready' : 'Click to Ready'}</button>
                              </div>
                            </div>
                          )}

                          {/* If not local seat, just show status */}
                          {!(typeof pl.seat === 'number' && pl.seat === localSeat) && (
                            <div className="mt-2 text-sm">Status: {pl.ready ? '✅ Ready' : '⏳ Waiting'}</div>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="mt-3 text-sm">Both players must mark Ready to start. Host will flip to decide who goes first.</div>

                    {/* Coin modal: visible when host set the first seat */}
                    {mpCoinModal.open && (
                      <div className="fixed inset-0 z-[100005] grid place-items-center bg-black/80 p-4">
                        <div className="w-full max-w-md rounded-2xl p-6 bg-white text-black text-center">
                          <div className="text-2xl font-bold mb-4">Coin Flip</div>

                          <div className="mb-4 text-lg">Flipping to decide who goes first...</div>

                          <div className="mb-6 flex items-center justify-center">
                            <div className="coin-3d relative" style={{ width: isMobile ? 96 : 120, height: isMobile ? 96 : 120 }}>
                              <div className={"coin-face coin-front" + (coinAnim.spinning ? ' coin-spin' : '')} style={{ position: 'absolute' }}>
                                {coinAnim.spinning ? '' : (mpCoinModal.winnerSeat === localSeat ? 'YOU' : 'OPP')}
                              </div>
                              <div className={"coin-face coin-back" + (coinAnim.spinning ? ' coin-spin' : '')} style={{ position: 'absolute' }}>
                                {/* back face decorative */}
                                ⚪
                              </div>
                            </div>
                          </div>

                          <div className={"mb-4 text-4xl font-extrabold coin-reveal-text " + (coinAnim.revealed ? 'visible' : 'hidden')}>{coinAnim.revealed ? (mpCoinModal.winnerSeat === localSeat ? 'You go first' : 'Opponent goes first') : ''}</div>

                          <div>
                            <button className="btn btn-primary" onClick={() => { setMpCoinModal({ open: false, winnerSeat: mpCoinModal.winnerSeat }); setCoinAnim({ spinning: false, revealed: false }); }}>
                              OK
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                  </div>
                ) : null}

              </div>
            </Section>
          </div>
        ) : tab === "game" ? (
          <div className="mt-4">
            {headerStats}

            
            <Section title="Opponent" className="border-rose-500/70" style={{ backgroundColor: 'rgba(241, 18, 18, 0.25)' }}>

              <div className="mt-1 mb-3">
                                <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr_140px] gap-6 items-start justify-items-center">
                  <div className="hidden sm:flex w-[120px] flex-shrink-0 flex flex-col items-center sm:col-start-1">
                    <h4 className="text-center text-sm font-medium mb-1">Discard</h4>
                    <div className="w-12 sm:w-[120px] h-[90px] sm:h-[180px] rounded-lg border-2 border-dashed border-slate-800/90 flex items-center justify-center bg-black/30 cursor-pointer" onClick={() => setPileModal({ open: true, which: 'opponentDiscard' })}>
                      {state.opponentDiscard.length === 0 ? (
                        <div className="text-black/80 font-medium">Empty</div>
                      ) : (
                        <div className="relative">
                          <CardView card={state.opponentDiscard[state.opponentDiscard.length-1]} size={isMobile ? 'sm' : 'md'} showRuntimeStats={false} />
                          <div className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center" style={{ zIndex: 2000001 }}>{state.opponentDiscard.length}</div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="sm:col-start-2">
                    <h4 className="text-center font-medium mb-1">Hand</h4>
                    <div ref={opponentHandRef} className="mt-1 overflow-x-auto md:overflow-visible whitespace-nowrap rounded-md border-2 border-dashed border-slate-800/90 p-2 min-h-[120px] bg-black/10">
                      {state.opponentHand.length === 0 ? (
                        <div className="text-center text-black/70 font-medium">No Cards in Hand</div>
                      ) : (
                        state.opponentHand.map((c, idx) => (
                          <div key={`${c.uniqueId}-${idx}`} className={`inline-block relative w-16 sm:w-[120px] h-[100px] sm:h-[160px]`} style={{ marginLeft: idx === 0 ? 0 : -opponentOverlap, zIndex: idx }}>
                            <div className="w-full h-full rounded-md bg-cover bg-center shadow" style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="hidden sm:flex w-[140px] flex-shrink-0 flex flex-col items-center sm:col-start-3">
                    <h4 className="text-center text-sm font-medium mb-1">Deck</h4>
                    <div className="relative p-1">
                      <div className="w-12 sm:w-[120px] h-[90px] sm:h-[180px] rounded-lg bg-cover bg-center" style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                      <div className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center">{state.opponentDeck.length}</div>
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex justify-between sm:hidden w-full px-2">
                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Discard</h4>
                    <div className="w-full max-w-[64px] h-[90px] rounded-lg border-2 border-dashed border-slate-800/90 flex items-center justify-center bg-black/30 cursor-pointer" onClick={() => setPileModal({ open: true, which: 'opponentDiscard' })}>
                      {state.opponentDiscard.length === 0 ? (
                        <div className="text-black/80 font-medium">Empty</div>
                      ) : (
                        <div className="relative">
                          <CardView card={state.opponentDiscard[state.opponentDiscard.length-1]} size={isMobile ? 'sm' : 'md'} showRuntimeStats={false} />
                          <div className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center" style={{ zIndex: 2000001 }}>{state.opponentDiscard.length}</div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Opponent Pros</h4>
                    <div className="relative flex items-center justify-center gap-1 min-h-[90px]">
                      {state.opponentProSkaters.slice(0,3).length === 0 ? (
                        <div className="text-black/80 font-medium">None</div>
                      ) : (
                        state.opponentProSkaters.slice(0,3).map((p) => <div key={p.uniqueId} className="w-8"><CardView card={p} size="sm" /></div>)
                      )}
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Deck</h4>
                    <div className="relative w-full max-w-[64px] p-1">
                      <div className="w-full h-[90px] rounded-lg bg-cover bg-center cursor-pointer" onClick={() => setPileModal({ open: true, which: 'opponentDeck' })} style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                      <div className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center">{state.opponentDeck.length}</div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                {isMobile ? (
                  <>
                    <div>
                      <h3 className="text-center font-medium mb-1">Obstacles</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.opponentObstacles.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Obstacles</div>
                        ) : (
                          state.opponentObstacles.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} countBadge={(c as any).__attempts ?? 0} />)
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Skaters</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.opponentSkaters.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Skaters</div>
                        ) : (
                          state.opponentSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Opponent Pros</h3>
                      <div className="min-h-[56px] rounded-md border-2 border-dashed border-slate-800/90 p-2 bg-black/30">
                        {state.opponentProSkaters.length === 0 ? (
                          <div className="flex items-center justify-center h-full">
                            <div className="text-center text-black font-medium bg-white rounded-md py-2 w-full h-full">No Opponent Pros</div>
                          </div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">{state.opponentProSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)}</div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <h3 className="text-center font-medium mb-1">Skaters</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.opponentSkaters.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Skaters</div>
                        ) : (
                          state.opponentSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)
                        )}
                      </div>
                    </div>
                    <div>
                      <h3 className="text-center font-medium mb-1">Obstacles</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.opponentObstacles.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Obstacles</div>
                        ) : (
                          state.opponentObstacles.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} countBadge={(c as any).__attempts ?? 0} />)
                        )}
                      </div>
                    </div>
                    <div>
                      <h3 className="text-center font-medium mb-1">Opponent Pros</h3>
                      <div className="min-h-[56px] rounded-md border-2 border-dashed border-slate-800/90 p-2 bg-black/30">
                        {state.opponentProSkaters.length === 0 ? (
                          <div className="flex items-center justify-center h-full">
                            <div className="text-center text-black font-medium bg-white rounded-md py-2 w-full h-full">No Opponent Pros</div>
                          </div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">{state.opponentProSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)}</div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Section>

            <Section title="" className="border-amber-400/80" style={{ backgroundColor: 'rgba(255, 183, 0, 0.43)' }}>
              <div className="w-full flex items-center justify-center mb-2">
                <h2 className="text-lg font-semibold mb-0 text-center">Trick Line</h2>
              </div>
              <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                {state.trickLine.length === 0 ? (
                  <div className="text-center text-white font-medium rounded-md py-2" style={{ backgroundColor: "rgba(0, 0, 0, 0.34)" }}><p>Add Trick Cards</p></div>
                ) : (
                  <div className="flex gap-2 flex-wrap">
                    {state.trickLine.map((c, idx) => {
                      const canReturn = state.currentPlayer === 'player' && !resolving;
                      return (
                        <div
                          key={`${c.uniqueId}-${idx}`}
                          className={`relative w-[120px] p-1 rounded ${canReturn ? 'cursor-pointer hover:scale-[1.03] transition-transform' : ''}`}
                          onClick={() => {
                            if (!canReturn) return;
                            try {
                              setState((s) => ({ ...s, playerHand: [...s.playerHand, c], trickLine: s.trickLine.filter((t) => t.uniqueId !== c.uniqueId) } as GameState));
                              appendLog(`Returned ${c.name} to hand`);
                            } catch (e) { console.warn('return trick to hand error', e); }
                          }}
                          title={canReturn ? 'Click to return trick to your hand' : undefined}
                        >
                          <CardView card={c} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Section>


            <Section title="Your Board" className="border-emerald-500/80" style={{ backgroundColor: 'rgba(3, 255, 24, 0.28)' }}>
              <div className="grid gap-3 md:grid-cols-3">
                {isMobile ? (
                  <>
                    <div>
                      <h3 className="text-center font-medium mb-1">Your Obstacles</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.playerObstacles.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Obstacles</div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">
                            {state.playerObstacles.map((c) => (
                              <div key={c.uniqueId} className="flex flex-col items-center">
                                <CardView card={c} countBadge={(c as any).__attempts ?? 0} onBadgeClick={() => { try { setOpenObstacleAttempts((id) => id === c.uniqueId ? null : c.uniqueId); } catch {} }} />
                                <button
                                className="btn mt-1 text-xs"
                                  disabled={state.usedObstaclesThisTurn.includes(c.uniqueId) || state.currentPlayer !== 'player'}
                                  onClick={() => activateObstacle(c.uniqueId)}
                                  style={{ backgroundColor: "white", color: "black", border: "0.8px solid rgba(0,0,0,0.85)" }}
                                >
                                  {state.usedObstaclesThisTurn.includes(c.uniqueId) ? 'Used' : 'Activate'}
                                </button>
                                {openObstacleAttempts === c.uniqueId && ((c as any).__attemptList ?? []).length > 0 ? (
                                  <div className="mt-2 bg-white/95 text-black rounded p-2 text-xs w-36">
                                    <div className="font-semibold">Attempts</div>
                                    <ul className="list-disc pl-4">
                                      {((c as any).__attemptList || []).map((n:any, idx:number) => <li key={idx}>{n}</li>)}
                                    </ul>
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Your Skaters</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.playerSkaters.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Skaters</div>
                        ) : (
                          state.playerSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Your Pros</h3>
                      <div className="min-h-[56px] rounded-md border-2 border-dashed border-slate-800/90 p-2 bg-black/30">
                        {state.playerProSkaters.length === 0 ? (
                          <div className="flex items-center justify-center h-full">
                            <div className="text-center text-black font-medium bg-white rounded-md py-2 w-full h-full">No Pro Skaters</div>
                          </div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">{state.playerProSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)}</div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <h3 className="text-center font-medium mb-1">Your Skaters</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.playerSkaters.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Skaters</div>
                        ) : (
                          state.playerSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Your Obstacles</h3>
                      <div className="min-h-[72px] rounded-md border-2 border-dashed border-slate-800/90 p-2 overflow-visible bg-black/30">
                        {state.playerObstacles.length === 0 ? (
                          <div className="text-center text-black font-medium rounded-md py-2" style={{ backgroundColor: "white" }}>No Obstacles</div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">
                            {state.playerObstacles.map((c) => (
                              <div key={c.uniqueId} className="flex flex-col items-center">
                                <CardView card={c} countBadge={(c as any).__attempts ?? 0} onBadgeClick={() => { try { setOpenObstacleAttempts((id) => id === c.uniqueId ? null : c.uniqueId); } catch {} }} />
                                <button
                                className="btn mt-1 text-xs"
                                  disabled={state.usedObstaclesThisTurn.includes(c.uniqueId) || state.currentPlayer !== 'player'}
                                  onClick={() => activateObstacle(c.uniqueId)}
                                  style={{ backgroundColor: "white", color: "black", border: "0.8px solid rgba(0,0,0,0.85)" }}
                                >
                                  {state.usedObstaclesThisTurn.includes(c.uniqueId) ? 'Used' : 'Activate'}
                                </button>
                                {openObstacleAttempts === c.uniqueId && ((c as any).__attemptList ?? []).length > 0 ? (
                                  <div className="mt-2 bg-white/95 text-black rounded p-2 text-xs w-36">
                                    <div className="font-semibold">Attempts</div>
                                    <ul className="list-disc pl-4">
                                      {((c as any).__attemptList || []).map((n:any, idx:number) => <li key={idx}>{n}</li>)}
                                    </ul>
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-center font-medium mb-1">Your Pros</h3>
                      <div className="min-h-[56px] rounded-md border-2 border-dashed border-slate-800/90 p-2 bg-black/30">
                        {state.playerProSkaters.length === 0 ? (
                          <div className="flex items-center justify-center h-full">
                            <div className="text-center text-black font-medium bg-white rounded-md py-2 w-full h-full">No Pro Skaters</div>
                          </div>
                        ) : (
                          <div className="flex gap-2 flex-wrap">{state.playerProSkaters.map((c, idx) => <CardView key={`${c.uniqueId}-${idx}`} card={c} />)}</div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Controls: on mobile show 2 centered rows with ordered buttons; on desktop show single row */}
            {isMobile ? (
              <div className="w-full flex flex-col items-center small-controls space-y-1">

                {/* Top Row (mobile): Undo, Redo, Decks, Opp. Decks, New */}
                <div className="w-full max-w-[680px] flex items-center justify-center gap-2 mb-1">
                  <button className="btn" onClick={clearLine} title="Tricks To Hand" style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)', marginRight: 6 }}>Tricks To Hand</button>
                  <div className="flex items-center gap-2">
                    <button className="btn" onClick={() => undoMove()} disabled={!canUndo()} title="Undo last move" style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Undo</button>
                    <button className="btn" onClick={() => redoMove()} disabled={!canRedo()} title="Redo last undone move" style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Redo</button>
                  </div>

                  <div className="relative">
                    <button className="btn w-20" onClick={() => setShowDeckDropdown((v) => !v)} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Decks</button>
                    {showDeckDropdown && (
                      <div className="absolute z-50 mt-1 right-0 w-44 bg-white text-black rounded shadow p-2 text-sm">
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_flat'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_flat'); }}>{deckLabel('ai_flat')}</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_street'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_street'); }}>{deckLabel('ai_street')}</button>
                        <button className="w-full text-left p-1 hover:bg_gray-100" onClick={() => { setSelectedDeck('ai_park'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_park'); }}>{deckLabel('ai_park')}</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_vert'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_vert'); }}>{deckLabel('ai_vert')}</button>
                      </div>
                    )}
                  </div>

                  <div className="relative">
                    <button className="btn w-32" onClick={() => setShowOppDeckDropdown((v) => !v)} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Opp. Decks</button>
                    {showOppDeckDropdown && (
                      <div className="absolute z-50 mt-1 right-0 w-44 bg-white text-black rounded shadow p-2 text-sm">
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { const g = buildGameStateForOption(selectedDeck, buildFlatVertOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Flat/Vert AI'); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} setShowOppDeckDropdown(false); }}>Flat/Vert AI</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { const g = buildGameStateForOption(selectedDeck, buildStreetParkOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Street/Park AI'); setShowOppDeckDropdown(false); }}>Street/Park AI</button>
                      </div>
                    )}
                  </div>

                  <div>
                    <button className={`btn ${isMobile ? 'text-xs w-20' : 'w-24'}`} onClick={() => setConfirmNewGameModal({ open: true })} title="New Game" style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>New</button>
                  </div>
                </div>

                {/* Second Row (mobile): compact centered group */}
                <div className="w-full max-w-[680px] mx-auto flex items-center justify-center gap-2 flex-wrap">
                  <button className="btn btn-primary" onClick={() => activateAllObstacles()} disabled={!(state.playerObstacles && state.playerObstacles.length>0)} title="Activate All Obstacles">Activate Obstacles</button>
                  <button className="btn btn-primary" onClick={() => addTricksFromHand()} disabled={state.currentPlayer !== 'player' || !((state.playerHand || []).some((c) => c.type === 'trick'))} title="Add Tricks from Hand">Add Tricks</button>

                  <button className={`btn btn-primary disabled:opacity-50 ${isMobile ? 'text-xs' : ''}`} disabled={!canPerform} onClick={performSequence} style={{ background: 'linear-gradient(135deg, #5f0f0f 0%, #2b0202 100%)', color: 'white' }}>Perform Line</button>
                  <button className="btn" onClick={endTurn} disabled={state.currentPlayer !== "player" || turnTransition.open || turnToast.open || resolving}>End Turn</button>
                  <div className="w-7 h-7 rounded-full bg-amber-400 text-black text-xs font-bold grid place-items-center" title="Turn Number">{turnNumber}</div>
                  <div className="text-sm font-medium ml-1">{state.currentPlayer === 'player' ? 'Player' : 'Opponent'}</div>
                </div>

              </div>
            ) : (
              <div className="mt-1 small-controls">

                {/* Row 1: Decks / Opp. Decks / New Game */}
                <div className="flex justify-center items-center gap-1 mb-1">
                  <div className="relative">
                    <button className="btn" onClick={() => setShowDeckDropdown((v) => !v)} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Decks</button>
                    {showDeckDropdown && (
                      <div className="absolute z-50 mt-1 right-0 w-44 bg-white text-black rounded shadow p-2 text-sm">
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_flat'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_flat'); }}>{deckLabel('ai_flat')}</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_street'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_street'); }}>{deckLabel('ai_street')}</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_park'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_park'); }}>{deckLabel('ai_park')}</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { setSelectedDeck('ai_vert'); setShowDeckDropdown(false); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} resetGame('ai_vert'); }}>{deckLabel('ai_vert')}</button>
                      </div>
                    )}
                  </div>

                  <div className="relative">
                    <button className="btn" onClick={() => setShowOppDeckDropdown((v) => !v)} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Opp. Decks</button>
                    {showOppDeckDropdown && (
                      <div className="absolute z-50 mt-1 right-0 w-44 bg-white text-black rounded shadow p-2 text-sm">
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { const g = buildGameStateForOption(selectedDeck, buildFlatVertOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Flat/Vert AI'); try { if (navigator.vibrate) navigator.vibrate(10); } catch(e){} setShowOppDeckDropdown(false); }}>Flat/Vert AI</button>
                        <button className="w-full text-left p-1 hover:bg-gray-100" onClick={() => { const g = buildGameStateForOption(selectedDeck, buildStreetParkOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Street/Park AI'); setShowOppDeckDropdown(false); }}>Street/Park AI</button>
                      </div>
                    )}
                  </div>

                  <button className="btn" onClick={() => setConfirmNewGameModal({ open: true })} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>New Game</button>
                  <div className="ml-2" style={{ order: -1 }}>
                    <button className="btn" onClick={clearLine} title="Tricks To Hand" style={{ marginLeft: 6, backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Tricks To Hand</button>
                    <button className="btn" onClick={() => undoMove()} disabled={!canUndo()} title="Undo last move" style={{ marginLeft: 6, backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Undo</button>
                    <button className="btn" onClick={() => redoMove()} disabled={!canRedo()} title="Redo last undone move" style={{ marginLeft: 6, backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)' }}>Redo</button>
                  </div>
                </div>

                {/* Second Row (desktop): centered compact group */}
                <div className="w-full max-w-[900px] mx-auto flex items-center justify-center gap-3 mb-1">
                  <button className="btn btn-primary" onClick={() => activateAllObstacles()} disabled={!(state.playerObstacles && state.playerObstacles.length>0)} title="Activate All Obstacles">Activate Obstacles</button>
                  <button className="btn btn-primary" onClick={() => addTricksFromHand()} disabled={state.currentPlayer !== 'player' || !((state.playerHand || []).some((c) => c.type === 'trick'))} title="Add Tricks from Hand">Add Tricks</button>

                  <button className={`btn btn-primary disabled:opacity-50`} disabled={!canPerform} onClick={performSequence} style={{ background: 'linear-gradient(135deg, #5f0f0f 0%, #2b0202 100%)', color: 'white' }}>Perform Line</button>
                  <button className="btn" onClick={endTurn} disabled={state.currentPlayer !== "player" || turnTransition.open || turnToast.open || resolving} style={{ background: 'linear-gradient(135deg, #5f0f0f 0%, #2b0202 100%)', color: 'white' }}>End Turn</button>
                  <div className="w-7 h-7 rounded-full bg-amber-400 text-black text-xs font-bold grid place-items-center" title="Turn Number">{turnNumber}</div>
                  <div className="ml-2 text-sm font-medium">{state.currentPlayer === 'player' ? 'Player' : 'Opponent'}</div>
                </div>


              </div>
            )}

              <div className="mt-3 mb-3">
                <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr_140px] gap-6 items-start justify-items-center">
                  {/* desktop-only discard (left) */}
                  <div className="hidden sm:flex w-[120px] flex-shrink-0 flex flex-col items-center sm:col-start-1">
                    <h4 className="text-center text-sm font-medium mb-1">Discard</h4>
                    <div className="w-12 sm:w-[120px] h-[90px] sm:h-[180px] rounded-lg border-2 border-dashed border-slate-800/90 flex items-center justify-center bg-black/30 cursor-pointer" onClick={() => setPileModal({ open: true, which: 'playerDiscard' })}>
                      {state.playerDiscard.length === 0 ? (
                        <div className="text-black/80 font-medium">Empty</div>
                      ) : (
                        <div className="relative">
                          <CardView card={state.playerDiscard[state.playerDiscard.length-1]} size={isMobile ? 'sm' : 'md'} showRuntimeStats={false} />
                          <div className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center" style={{ zIndex: 2000001 }}>{state.playerDiscard.length}</div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="sm:col-start-2">
    <h3 className="text-center font-medium">Your Hand ({state.playerHand.length} cards)</h3>
    <div ref={playerHandRef} className="mt-1 overflow-x-auto md:overflow-visible whitespace-nowrap rounded-md border-2 border-dashed border-slate-800/90 p-2 min-h-[120px] bg-black/30" style={ (isMobile && playerOverlap === 0) ? { WebkitOverflowScrolling: 'touch', overscrollBehaviorX: 'contain', display: 'flex', gap: 0, alignItems: 'flex-start' } : { WebkitOverflowScrolling: 'touch', overscrollBehaviorX: 'contain' }}>
      {state.playerHand.length === 0 ? (
        <div className="text-center text-white font-medium bg-black/60 rounded-md py-2 w-full">No Cards in Hand</div>
      ) : (
        state.playerHand.map((c, idx) => (
          <div key={`${c.uniqueId}-${idx}`} className={`inline-block relative w-16 sm:w-[120px] h-[100px] sm:h-[160px]`} style={{ marginLeft: idx === 0 ? 0 : -playerOverlap, zIndex: idx }}>
            {/* Use desktop styling and full card detail even on mobile, but keep size small for the hand */}
            <CardView card={c} size={isMobile ? 'sm' : 'md'} desktopStyle={true} compactHand={false} onClick={() => mobileTapOrPerform(c, async () => { if (botRunning) return; try { await playFromHand(c); } catch (e) {} })} />
          </div>
        ))
      )}
    </div>
  </div>

                  {/* desktop-only deck (right) */}
                  <div className="hidden sm:flex w-[140px] flex-shrink-0 flex flex-col items-center sm:col-start-3">
                    <h4 className="text-center text-sm font-medium mb-1">Deck</h4>
                    <div className="relative p-1">
                      <div className="w-12 sm:w-[120px] h-[90px] sm:h-[180px] rounded-lg bg-cover bg-center cursor-pointer" onClick={() => setPileModal({ open: true, which: 'playerDeck' })} style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                      <div className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center">{state.playerDeck.length}</div>
                    </div>
                    {/* Desktop: small timer below deck image */}
                    {turnTimerRunning && (
                      <div className="text-xs mt-2">Timer: {formatTimer(turnTimerSeconds)}</div>
                    )}
                  </div>
                </div>

                {/* mobile-only row for discard + deck placed under the hand */}
                <div className="mt-2 flex justify-between sm:hidden w-full px-2">
                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Discard</h4>
                    <div className="w-full max-w-[64px] h-[90px] rounded-lg border-2 border-dashed border-slate-800/90 flex items-center justify-center bg-black/30 cursor-pointer" onClick={() => setPileModal({ open: true, which: 'playerDiscard' })}>
                      {state.playerDiscard.length === 0 ? (
                        <div className="text-black/80 font-medium">Empty</div>
                      ) : (
                        <div className="relative">
                          <CardView card={state.playerDiscard[state.playerDiscard.length-1]} size={isMobile ? 'sm' : 'md'} showRuntimeStats={false} />
                          <div className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center" style={{ zIndex: 2000001 }}>{state.playerDiscard.length}</div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Your Pros</h4>
                    <div className="relative flex items-center justify-center gap-1 min-h-[90px]">
                      {state.playerProSkaters.slice(0,3).length === 0 ? (
                        <div className="text-black/80 font-medium">None</div>
                      ) : (
                        state.playerProSkaters.slice(0,3).map((p) => <div key={p.uniqueId} className="w-8"><CardView card={p} size="sm" /></div>)
                      )}
                    </div>
                  </div>

                  <div className="flex-1 flex flex-col items-center min-w-0">
                    <h4 className="text-center text-sm font-medium mb-1">Deck</h4>
                    <div className="relative w-full max-w-[64px] p-1">
                      <div className="w-full h-[90px] rounded-lg bg-cover bg-center cursor-pointer" onClick={() => setPileModal({ open: true, which: 'playerDeck' })} style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                      <div className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/80 text-white text-[10px] font-bold grid place-items-center">{state.playerDeck.length}</div>
                    </div>
                  </div>
                </div>
              </div>

            </Section>


          </div>
        ) : tab === "deck" ? (
          <div className="mt-4">

            <DeckBuilder onSave={(deck) => {
              try {
                // persist the current deck ids for other parts of the app
                localStorage.setItem(STORAGE_KEY, JSON.stringify(deck.map((c) => c.id)));
              } catch {}
              // Initialize a new game using the exact deck the user has in the deck editor
              try {
                const runtime = makeRuntime(deck);
                const g = buildGameStateFromRuntimes(runtime);
                setState(g);
                setTab("game");
                appendLog('New game started! Using custom deck from Deck Builder.');
                // start player's turn after state settles
                setTimeout(() => startPlayerTurn(), 0);
              } catch (e) {
                console.error('start game from deck builder error', e);
                // fallback: reset with selectedDeck behavior
                resetGame();
                setTab('game');
              }
            }} />
          </div>
        ) : tab === "bot" ? (
          <div className="mt-4">
            <Section title="Bot vs Bot Test">
              {!botUnlocked ? (
                <div className="p-4 bg-white text-black rounded">
                  <p className="mb-2">Enter password to unlock bot test mode:</p>
                  <div className="flex gap-2">
                    <input type="password" className="input" value={botPasswordInput} onChange={(e:any) => setBotPasswordInput(e.target.value)} />
                    <button className="btn" onClick={() => { if (botPasswordInput === 'baraldi') { setBotUnlocked(true); setBotPasswordInput(''); } else { try { showCenterAlert('Incorrect password', 'Access denied'); } catch {} } }}>Unlock</button>
                  </div>
                </div>
              ) : (
                <div className="p-4">
                  <div className="flex flex-col items-center gap-4 w-full">
                    <div className="flex flex-wrap gap-2 justify-center">
                      <button className="btn" onClick={() => { triggerEnd('win'); }}>Preview Win End</button>
                      <button className="btn" onClick={() => { triggerEnd('lose'); }}>Preview Lose End</button>
                    </div>
                    {botDeckEditorStage === 'a' ? (
                      <div className="w-full max-w-[720px]">
                        <h4 className="font-semibold text-center">Bot A Deck</h4>
                        <div className="mt-2 flex justify-center">
                          <button className="btn mr-2" onClick={() => setBotDeckA(buildStrongOpponentDeck())}>Generate A</button>
                        </div>
                        <div className="mt-3"><DeckBuilder onSave={(deck) => {
                            try { setBotDeckA(makeRuntime(deck)); } catch(e) { setBotDeckA(buildStrongOpponentDeck()); }
                            // after saving A, prompt and switch to B
                            try { showCenterAlert('Bot A saved. Now editing Bot B deck.', 'Next'); } catch (e) {}
                            setBotDeckEditorStage('b');
                          }} /></div>
                      </div>
                    ) : (
                      <div className="w-full max-w-[720px]">
                        <h4 className="font-semibold text-center">Bot B Deck</h4>
                        <div className="mt-2 flex justify-center">
                          <button className="btn mr-2" onClick={() => setBotDeckB(buildStrongOpponentDeck())}>Generate B</button>
                        </div>
                        <div className="mt-3"><DeckBuilder onSave={(deck) => {
                            try { setBotDeckB(makeRuntime(deck)); } catch(e) { setBotDeckB(buildStrongOpponentDeck()); }
                            try { showCenterAlert('Bot B saved. Both bot decks are ready.', 'Saved'); } catch (e) {}
                          }} /></div>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex gap-2">
                    <button className="btn btn-primary" onClick={() => {
                      if (!botDeckA || !botDeckB) { try { showCenterAlert('Both decks must be set', 'Error'); } catch {} return; }
                      // initialize a new game with the selected decks
                      const g = initialGame();
                      setState((s) => ({ ...g, playerDeck: [...botDeckA].slice().reverse(), opponentDeck: [...botDeckB].slice().reverse(), currentPlayer: 'player' } as GameState));
                      setBotRunning(true);
                      setBotVsBot(true);
                      setTab('game');
                      // reset editor stage for next time
                      setBotDeckEditorStage('a');
                    }}>Start Bot Match</button>
                    <button className="btn" onClick={() => { setBotRunning(false); setBotDeckEditorStage('a'); setBotVsBot(false); }}>Stop</button>
                  </div>

                  <div className="mt-4">
                    <h4 className="font-semibold">Match Log</h4>
                    <div className="max-h-40 overflow-auto border p-2 bg-white text-black">
                      {log.map((l,i) => <div key={i} className="text-xs">{l}</div>)}
                    </div>
                  </div>
                </div>
              )}
            </Section>
          </div>
        ) : (
          <div className="mt-4">
            <Rules />
          </div>
        )}
      {/* Bottom game log (static at page bottom) */}
      {true && (
        <div className="w-full mt-4">
          <div className="bg-white/95 text-black rounded-lg shadow p-2 text-sm max-h-40 overflow-auto border">
            <div className="flex items-center justify-between mb-1">
              <div className="font-medium">{botVsBot ? 'Match Log - Bot 1 vs Bot 2' : 'Game Log'}</div>
              <div className="text-xs opacity-70">{botVsBot ? (state.currentPlayer === 'player' ? "Bot 1's turn" : "Bot 2's turn") : `${state.currentPlayer}'s turn`}</div>
            </div>
            <div className="space-y-1">
              {(log.slice().reverse().slice(0, 20)).map((l, i) => (
                <div key={i} className="text-[12px]">{formatLogEntry(l)}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      </div>

      {chooserModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-2xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto flex flex-col items-center" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-4 text-center w-full">
              <h3 className="text-xl font-semibold">{formatPickerTitle(chooserModal.title ?? 'Choose Skater and Obstacle for Line')}</h3>
            </div>

            <div className="w-full flex flex-row flex-wrap items-start justify-center gap-6 text-center">
              <div className="flex-1 flex flex-col items-center">
                <div className="mb-2 font-semibold">Choose Skater</div>
                <div className="flex gap-2 flex-wrap justify-center items-start">
                  {state.playerSkaters.length === 0 ? (
                    <div className="text-slate-400">No skaters</div>
                  ) : (
                    state.playerSkaters.map((sk) => {
                      const used = state.skatersUsedThisTurn.includes(sk.uniqueId);
                      const selected = chooserSelection.skaterId === sk.uniqueId;
                      return (
                        <div key={sk.uniqueId} className={`w-[120px] h-[160px] sm:h-[180px] p-1 rounded border border-black/80 ${selected ? 'border-amber-400' : ''} ${used ? 'opacity-50' : 'cursor-pointer hover:scale-105'} flex flex-col items-center justify-center`}>
                          <CardView card={sk} showRuntimeStats={true} onClick={() => mobileTapOrPerform(sk, async () => { if (botRunning) return; if (used) return; try { setChooserSelection((c) => ({ ...c, skaterId: sk.uniqueId })); } catch(e){} })} />
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center">
                <div className="mb-2 font-semibold">Choose Obstacle (optional)</div>
                <div className="flex gap-2 flex-wrap justify-center items-start">
                  {state.playerObstacles.length === 0 ? (
                    <div className="text-slate-400">No obstacles</div>
                  ) : (
                    state.playerObstacles.map((ob) => {
                      const selectedOb = chooserSelection.obstacleId === ob.uniqueId;
                      return (
                        <div key={ob.uniqueId} className={`w-[120px] h-[160px] sm:h-[180px] p-1 rounded border border-black/80 ${selectedOb ? 'border-amber-400' : ''} cursor-pointer flex flex-col items-center justify-center`}>
                          <CardView card={ob} showRuntimeStats={false} countBadge={(ob as any).__attempts ?? 0} onClick={() => mobileTapOrPerform(ob, async () => { if (botRunning) return; try { setChooserSelection((c) => ({ ...c, obstacleId: ob.uniqueId })); } catch(e){} })} />
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="mt-3 flex flex-col items-center justify-center gap-3">
                  <div>
                    <button className="btn" onClick={() => setChooserSelection((c) => ({ ...c, obstacleId: null }))}>No Obstacle</button>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn" onClick={() => { setChooserSelection({ skaterId: null, obstacleId: null }); if (chooserResolveRef.current) chooserResolveRef.current(null); setChooserModal({ open: false }); }}>Cancel</button>
                    <button className="btn btn-primary" disabled={!chooserSelection.skaterId} onClick={() => { if (chooserResolveRef.current) chooserResolveRef.current({ skaterId: chooserSelection.skaterId, obstacleId: chooserSelection.obstacleId }); setChooserModal({ open: false }); setChooserSelection({ skaterId: null, obstacleId: null }); }}>Confirm</button>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </div>
      )}

      {newGameModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xl font-semibold">Start New Game</h3>
              <div>
                <button className="btn" onClick={() => setNewGameModal({ open: false })}>Close</button>
              </div>
            </div>
            <p className="mb-3">Choose which deck to play with:</p>
            <div className="grid grid-cols-1 gap-2">
              {/* Option: reuse current deck */}
              <button className="btn w-full text-left" onClick={() => { try { setNewGameModal({ open: false }); const g = buildGameStateFromRuntimes(state.playerDeck || []); setState(g); setTab('game'); appendLog('New game started: Reusing previous deck'); } catch(e){} }}>
                Use same deck as previous game
              </button>

              {/* Player deck choices: style presets */}
              {['ai_flat','ai_street','ai_park','ai_vert'].map((opt) => (
                <button key={opt} className="btn w-full text-left" onClick={() => { try { setSelectedDeck(opt as any); setNewGameModal({ open: false }); resetGame(opt as any); } catch(e){} }}>
                  {deckLabel(opt)}
                </button>
              ))}

              {/* Quick matches vs AI presets */}
              <div className="pt-2 border-t mt-2" />
              <button className="btn w-full text-left" onClick={() => { try { setNewGameModal({ open: false }); const g = buildGameStateForOption(selectedDeck, buildFlatVertOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Flat/Vert AI'); } catch(e){} }}>
                Play vs Flat/Vert AI
              </button>
              <button className="btn w-full text-left" onClick={() => { try { setNewGameModal({ open: false }); const g = buildGameStateForOption(selectedDeck, buildStreetParkOpponentDeck()); setState(g); setTab('game'); appendLog('New game started vs Street/Park AI'); } catch(e){} }}>
                Play vs Street/Park AI
              </button>
            </div>
            <div className="mt-4 flex justify-end">
              <button className="btn" onClick={() => setNewGameModal({ open: false })}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {fdrModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(fdrModal.title ?? 'Choose trick to grant +1 flip')}</h3>
              <div>
                <button className="btn mr-2" onClick={() => { if (fdrResolveRef.current) fdrResolveRef.current(null); setFdrModal({ open: false }); }}>Cancel</button>
              </div>
            </div>

            <div className="max-h-80 overflow-auto grid grid-cols-2 gap-2 mb-4">
              {state.trickLine.length === 0 ? (
                <div className="text-slate-400 col-span-2">No Tricks in Line</div>
              ) : (
                state.trickLine.map((t) => (
                  <div key={t.uniqueId} className={`w-[120px] p-1 rounded ${fdrSelection === t.uniqueId ? 'border-2 border-amber-400' : ''} cursor-pointer`} onClick={() => { if (botRunning) return; try { setFdrSelection(t.uniqueId); } catch(e){} }}>
                    <CardView card={t} showRuntimeStats={false} />
                  </div>
                ))
              )}
            </div>

            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (fdrResolveRef.current) fdrResolveRef.current(null); setFdrModal({ open: false }); setFdrSelection(null); }}>Cancel</button>
              <button className="btn btn-primary" disabled={!fdrSelection} onClick={() => { if (fdrResolveRef.current) fdrResolveRef.current(fdrSelection); setFdrModal({ open: false }); setFdrSelection(null); }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {proPopup.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/60 p-4 pointer-events-auto">
          {/* coin rain overlay */}
          <div aria-hidden className="absolute inset-0 pointer-events-none overflow-hidden">
            <style>{`@keyframes coinFall { 0% { transform: translateY(-10vh) rotate(0deg); opacity: 1 } 100% { transform: translateY(110vh) rotate(360deg); opacity: 1 } }
              .coin { position: absolute; top: -10vh; font-size: 20px; animation-name: coinFall; animation-timing-function: linear; animation-iteration-count: 1; }
            `}</style>
            {Array.from({ length: 80 }).map((_, i) => {
              const left = Math.round(Math.random() * 100);
              const delay = (Math.random() * 1.5).toFixed(2);
              const dur = (3 + Math.random() * 2).toFixed(2);
              const size = 14 + Math.round(Math.random() * 28);
              return (
                <span key={i} className="coin" style={{ left: `${left}%`, animationDelay: `${delay}s`, animationDuration: `${dur}s`, fontSize: `${size}px` }}>🛹</span>
              );
            })}
          </div>

          <div className="relative pointer-events-auto w-full max-w-md max-h-[80vh] overflow-auto">
            <div className="w-full rounded-2xl border-4 border-amber-400 p-4 sm:p-6 max-h-[80vh] overflow-auto flex items-center gap-4 flex-col" style={{ backgroundColor: "white", color: "black" }}>
              <div className="flex items-start gap-4 w-full">
                <div className="relative w-28 h-40 flex-shrink-0">
                  <div className="absolute -top-6 left-1/2 transform -translate-x-1/2 text-4xl animate-bounce">🔥</div>
                  <div className="w-full h-full">
                    {proPopup.skater ? <CardView card={proPopup.skater} showRuntimeStats={false} /> : null}
                  </div>
                </div>
                <div className="flex-1">
                  <h3 className="text-xl font-semibold">{proPopup.skater?.name ?? 'PRO!'}</h3>
                  <div className="text-sm mt-1">{proPopup.skater ? `Turned PRO with ${proPopup.obstacle ? proPopup.obstacle.name : 'no obstacle'}` : ''}</div>
                </div>
              </div>
              <div className="mt-4 w-full flex justify-end">
                <button className="btn btn-primary" onClick={() => setProPopup({ open: false, skater: null, obstacle: null })}>OK</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {turnToast && turnToast.open && (
        <div className="fixed top-4 left-1/2 transform -translate-x-1/2 z-[160000] pointer-events-none">
          <div className="pointer-events-auto bg-white text-black rounded-2xl px-4 py-2 shadow-lg">
            <div className="text-center font-semibold">{turnToast.title ?? 'Your Turn'}</div>
          </div>
        </div>
      )}

      {turnTransition && turnTransition.open && (
        <div className="fixed inset-0 z-[150000] grid place-items-center bg-black/60 p-4 pointer-events-none">
          <div className="pointer-events-auto w-full max-w-sm rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[70vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-2 text-center">
              <h3 className="text-lg font-semibold">{turnTransition.title ?? 'Turn End'}</h3>
              <div className="text-sm text-slate-600 mt-2">Please wait...</div>
            </div>
          </div>
        </div>
      )}

      {centerAlertModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border-4 border-rose-400 p-4 sm:p-6 max-h-[70vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-4 text-center">
              <h3 className="text-lg font-semibold">{centerAlertModal.title ?? 'Notice'}</h3>
            </div>
            <div className="mb-4 text-center text-sm">{centerAlertModal.message}</div>
            <div className="mt-3 flex gap-2 justify-center">
              <button className="btn btn-primary" onClick={() => { if (centerAlertResolveRef.current) centerAlertResolveRef.current(); setCenterAlertModal({ open: false }); }}>OK</button>
            </div>
          </div>
        </div>
      )}


      {confirmNewGameModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border-4 border-rose-400 p-4 sm:p-6 max-h-[70vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-4 text-center">
              <h3 className="text-lg font-semibold">Start New Game</h3>
            </div>
            <div className="mb-4 text-center text-sm">Are you sure you want to start a new game? This will reset the current game progress.</div>
            <div className="mt-3 flex gap-2 justify-center">
              <button className="btn" onClick={() => setConfirmNewGameModal({ open: false })}>Cancel</button>
              <button className="btn btn-primary" onClick={() => { try { setConfirmNewGameModal({ open: false }); setShowDeckDropdown(true); } catch(e){} }}>Yes �� Open Decks</button>
            </div>
          </div>
        </div>
      )}

      {confirmModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[70vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-4 text-center">
              <h3 className="text-lg font-semibold">{confirmModal.title ?? 'Confirm'}</h3>
            </div>
            <div className="mb-4 text-center text-sm">{confirmModal.message}</div>
            <div className="mt-3 flex gap-2 justify-center">
              {/* Special styling for New Trick Unlocked: optionA -> gold, optionB -> blue/green split */}
              <button
                className="btn"
                style={confirmModal.title === 'New Trick Unlocked' ? { background: 'linear-gradient(90deg, #3B82F6 0%, #06B6D4 50%)', color: 'white', border: 'none' } : undefined}
                onClick={() => { if (confirmResolveRef.current) confirmResolveRef.current(false); setConfirmModal({ open: false }); }}
              >
                {confirmModal.optionB ?? 'Cancel'}
              </button>

              <button
                className="btn"
                style={confirmModal.title === 'New Trick Unlocked' ? { background: 'linear-gradient(90deg, #FFD54A 0%, #FFB300 100%)', color: 'black', border: '0.8px solid rgba(0,0,0,0.12)' } : undefined}
                onClick={() => { if (confirmResolveRef.current) confirmResolveRef.current(true); setConfirmModal({ open: false }); }}
              >
                {confirmModal.optionA ?? 'OK'}
              </button>
            </div>
          </div>
        </div>
      )}

      {boardModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[70vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="mb-4 text-center">
              <h3 className="text-lg font-semibold">{boardModal.title ?? 'Board!'}</h3>
            </div>
            <div className="mb-4 text-center text-sm">{boardModal.message ?? 'Choose an option for Board!'}</div>
            <div className="mt-3 flex gap-2 justify-center">
              <button className="btn" onClick={() => { if (boardResolveRef.current) boardResolveRef.current('protectOne'); setBoardModal({ open: false }); }}>Protect One Skater</button>
              <button className="btn" onClick={() => { if (boardResolveRef.current) boardResolveRef.current('discardAll'); setBoardModal({ open: false }); }}>Discard 1 for Full Protection</button>
              <button className="btn" onClick={() => { if (boardResolveRef.current) boardResolveRef.current(null); setBoardModal({ open: false }); }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {cardRevealModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(cardRevealModal.title ?? 'Revealed Card')}</h3>
              <div>
                <button className="btn mr-2" onClick={() => { if (cardRevealResolveRef.current) { cardRevealResolveRef.current(null); cardRevealResolveRef.current = null; } setCardRevealModal({ open: false, card: null }); }}>Cancel</button>
              </div>
            </div>

            <div className="mb-4 grid place-items-center">
              {cardRevealModal.card ? <CardView card={cardRevealModal.card} size="lg" desktopStyle={true} showRuntimeStats={false} effectScale={isMobile ? ENLARGED_EFFECT_SCALE * 0.7875 : ENLARGED_EFFECT_SCALE} /> : <div className="text-black/80 font-medium">No card</div>}
            </div>

            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (cardRevealResolveRef.current) { cardRevealResolveRef.current(false); cardRevealResolveRef.current = null; } setCardRevealModal({ open: false, card: null }); }}>Keep</button>
              <button className="btn btn-primary" onClick={() => { if (cardRevealResolveRef.current) { cardRevealResolveRef.current(true); cardRevealResolveRef.current = null; } setCardRevealModal({ open: false, card: null }); }}>Swap with deck top</button>
            </div>
          </div>
        </div>
      )}

      {/* Simple view-only modal for mobile single-tap */}
      {drawAnim.open && drawAnim.card && (
        <div className="fixed inset-0 z-[150000] grid place-items-center pointer-events-none">
          <div style={{ transition: 'transform 700ms ease, opacity 700ms ease', transform: drawAnimActive ? 'translateY(-10px) scale(1)' : 'translateY(20px) scale(0.9)', opacity: drawAnimActive ? 1 : 0 }}>
            <CardView card={drawAnim.card} size="lg" showRuntimeStats={true} desktopStyle={true} effectScale={isMobile ? ENLARGED_EFFECT_SCALE * 0.7875 : ENLARGED_EFFECT_SCALE} />
          </div>
        </div>
      )}
      {hintModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-amber-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: 'white', color: 'black' }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold">Hint</h3>
              <div>
                <button className="btn" onClick={() => setHintModal({ open: false, hints: [] })}>Close</button>
              </div>
            </div>
            <div className="mb-2">
              {hintModal.hints && hintModal.hints.length ? (
                <ul className="list-disc list-inside">
                  {hintModal.hints.map((h, i) => <li key={`hint-${i}`} className="text-sm">{h}</li>)}
                </ul>
              ) : (
                <div className="text-sm">No hints available.</div>
              )}
            </div>
          </div>
        </div>
      )}
      {viewCardModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-2xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" onTouchStart={handleViewTouchStart} onTouchEnd={handleViewTouchEnd} style={{ backgroundColor: 'white', color: 'black' }}>
          <div className="mb-4 text-center">
              <h3 className="text-lg font-semibold">{viewCardModal.card?.name ?? 'Card'}</h3>
            </div>
            <div className="grid place-items-center mb-4 relative">
              <div className="absolute left-2 top-1/2 -translate-y-1/2 z-50">
                <button className="btn btn-sm" onClick={() => {
                  try {
                    const ctx = viewContextRef.current;
                    if (!ctx) return;
                    const nextIdx = Math.max(0, ctx.idx - 1);
                    const card = ctx.list[nextIdx];
                    if (!card) return;
                    viewContextRef.current = { list: ctx.list, idx: nextIdx };
                    setViewCardModal({ open: true, card });
                  } catch (e) {}
                }}>{'<'}</button>
              </div>
              <div className="absolute right-2 top-1/2 -translate-y-1/2 z-50">
                <button className="btn btn-sm" onClick={() => {
                  try {
                    const ctx = viewContextRef.current;
                    if (!ctx) return;
                    const nextIdx = Math.min(ctx.list.length - 1, ctx.idx + 1);
                    const card = ctx.list[nextIdx];
                    if (!card) return;
                    viewContextRef.current = { list: ctx.list, idx: nextIdx };
                    setViewCardModal({ open: true, card });
                  } catch (e) {}
                }}>{'<'}</button>
              </div>

              {/* When viewing while pickModal open, offer quick Deck/Discard toggle to switch the context list */}
              {pickModal.open && (
                <div className="absolute left-1/2 top-2 -translate-x-1/2 z-50 flex gap-2">
                  <button className={`btn btn-sm ${viewContextRef.current && viewContextRef.current.list && viewContextRef.current.list.length && viewContextRef.current.list[0] && state.playerDeck.find(d => d.uniqueId === viewContextRef.current!.list[0].uniqueId) ? 'btn-primary' : ''}`} onClick={() => {
                    try {
                      const deckFiltered = state.playerDeck.filter((c) => matchesPickFilters(c));
                      const organized = organizeDeck(deckFiltered);
                      if (!organized.length) return;
                      // try to keep current card in view if present
                      const curId = viewCardModal.card?.uniqueId;
                      const idx = Math.max(0, organized.findIndex((c) => c.uniqueId === curId));
                      viewContextRef.current = { list: organized, idx };
                      setViewCardModal({ open: true, card: organized[idx] });
                    } catch (e) {}
                  }}>Deck</button>
                  <button className={`btn btn-sm ${viewContextRef.current && viewContextRef.current.list && viewContextRef.current.list.length && viewContextRef.current.list[0] && state.playerDiscard.find(d => d.uniqueId === viewContextRef.current!.list[0].uniqueId) ? 'btn-primary' : ''}`} onClick={() => {
                    try {
                      const discFiltered = state.playerDiscard.filter((c) => matchesPickFilters(c));
                      if (!discFiltered.length) return;
                      const curId = viewCardModal.card?.uniqueId;
                      const idx = Math.max(0, discFiltered.findIndex((c) => c.uniqueId === curId));
                      viewContextRef.current = { list: discFiltered, idx };
                      setViewCardModal({ open: true, card: discFiltered[idx] });
                    } catch (e) {}
                  }}>Discard</button>
                </div>
              )}

              <CardView card={viewCardModal.card!} showRuntimeStats={true} size="lg" desktopStyle={true} compactHand={false} effectScale={isMobile ? ENLARGED_EFFECT_SCALE * 0.7875 : ENLARGED_EFFECT_SCALE} />
            </div>
            <div className="mt-3 flex justify-center gap-2">
              {isMobile ? (
                <>
                  <button className="btn btn-primary" onClick={() => chooseCurrent()}>Choose</button>
                  <button className="btn" onClick={() => setViewCardModal({ open: false, card: null })}>Close</button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={() => setViewCardModal({ open: false, card: null })}>Close</button>
              )}
            </div>
          </div>
        </div>
      )}

      {skaterTargetModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-rose-500 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(skaterTargetModal.title ?? 'Select Skater')}</h3>
              <div>
                <button className="btn mr-2" onClick={() => { if (skaterTargetResolveRef.current) skaterTargetResolveRef.current(null); setSkaterTargetModal({ open: false }); }}>Cancel</button>
              </div>
            </div>

            {/* Allow toggling between opponent and your skaters when enabled */}
            {skaterTargetModal.allowYourChoice && (
              <div className="mb-3 flex gap-2 items-center">
                <div className="text-sm font-medium">Target:</div>
                <div className="flex gap-2">
                  <button className={`btn text-sm ${skaterTargetModal.viewOwner === 'opponent' ? 'btn-primary' : ''}`} onClick={() => setSkaterTargetModal((m) => ({ ...m, viewOwner: 'opponent' }))}>Opponent</button>
                  <button className={`btn text-sm ${skaterTargetModal.viewOwner === 'player' ? 'btn-primary' : ''}`} onClick={() => setSkaterTargetModal((m) => ({ ...m, viewOwner: 'player' }))}>Your Skaters</button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2">
              {((skaterTargetModal.pro ?? false)
                ? (skaterTargetModal.viewOwner === 'opponent' ? state.opponentProSkaters : state.playerProSkaters)
                : (skaterTargetModal.viewOwner === 'opponent' ? state.opponentSkaters : state.playerSkaters)).length === 0 ? (
                <div className="text-center text-white font-medium bg-black/60 rounded-md py-2">No Skaters</div>
              ) : (
                ((skaterTargetModal.pro ?? false)
                  ? (skaterTargetModal.viewOwner === 'opponent' ? state.opponentProSkaters : state.playerProSkaters)
                  : (skaterTargetModal.viewOwner === 'opponent' ? state.opponentSkaters : state.playerSkaters)).map((sk) => {
                  const disabled = (skaterTargetModal.exclude ?? []).includes(sk.uniqueId);
                  return (
                    <div key={sk.uniqueId} className={`w-full p-2 rounded border ${skaterTargetSelection === sk.uniqueId ? 'border-amber-400' : ''} ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                      <CardView card={sk} showRuntimeStats={true} onClick={() => mobileTapOrPerform(sk, async () => { if (disabled) return; setSkaterTargetSelection(sk.uniqueId); })} />
                    </div>
                  );
                })
              )}
            </div>
            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (skaterTargetResolveRef.current) skaterTargetResolveRef.current(null); setSkaterTargetModal({ open: false }); setSkaterTargetSelection(null); }}>Cancel</button>
              <button className="btn btn-primary" disabled={!skaterTargetSelection} onClick={() => { if (skaterTargetResolveRef.current) skaterTargetResolveRef.current(skaterTargetSelection); setSkaterTargetModal({ open: false }); setSkaterTargetSelection(null); }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {obstacleTargetModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(obstacleTargetModal.title ?? 'Select Obstacle')}</h3>
              <div>
                <button className="btn mr-2" onClick={() => { if (obstacleTargetResolveRef.current) obstacleTargetResolveRef.current(null); setObstacleTargetModal({ open: false }); }}>Cancel</button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2">
              {(obstacleTargetModal.owner === 'opponent' ? state.opponentObstacles : state.playerObstacles).length === 0 ? (
                <div className="text-center text-white font-medium bg-black/60 rounded-md py-2">No Obstacles</div>
              ) : (
                (obstacleTargetModal.owner === 'opponent' ? state.opponentObstacles : state.playerObstacles).map((ob) => {
                  const disabled = false;
                  return (
                    <div key={ob.uniqueId} className={`w-full p-2 rounded border ${obstacleTargetSelection === ob.uniqueId ? 'border-amber-400' : ''} ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                      <CardView card={ob} showRuntimeStats={false} countBadge={(ob as any).__attempts ?? 0} onClick={() => mobileTapOrPerform(ob, async () => { if (disabled) return; setObstacleTargetSelection(ob.uniqueId); })} />
                    </div>
                  );
                })
              )}
            </div>
            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (obstacleTargetResolveRef.current) obstacleTargetResolveRef.current(null); setObstacleTargetModal({ open: false }); setObstacleTargetSelection(null); }}>Cancel</button>
              <button className="btn btn-primary" disabled={!obstacleTargetSelection} onClick={() => { if (obstacleTargetResolveRef.current) obstacleTargetResolveRef.current(obstacleTargetSelection); setObstacleTargetModal({ open: false }); setObstacleTargetSelection(null); }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {pickModal.open && (
    <div className="fixed inset-0 z-[200001] grid place-items-center bg-black/80 p-4">
      <div className="w-full max-w-4xl max-h-[88vh] rounded-2xl border-4 border-sky-400 p-0 overflow-hidden shadow-2xl" style={{ backgroundColor: '#f5fbff', color: 'black', display: 'block' }}>
        <div className="flex items-center justify-between p-4 border-b" style={{ background: 'linear-gradient(90deg, rgba(14,165,233,0.06), rgba(255,255,255,0.8))' }}>
          <div>
            <h3 className="text-xl font-semibold">{formatPickerTitle(pickModal.title ?? (pickModal.which === 'deck' ? 'Deck' : pickModal.which === 'discard' ? 'Discard' : 'Deck + Discard'))}</h3>
            <div className="text-sm text-slate-600">Select a card to add — click or tap to choose</div>
          </div>
          <div className="flex items-center gap-2">
            {pickHistoryRef.current && pickHistoryRef.current.length > 0 && (
              <button className="btn" onClick={() => { try { handlePickBack(); } catch (e) {} }}>Back</button>
            )}
            <button className="btn" onClick={() => { try { if (pickModal.requireSelection) { showCenterAlert('You must select a card to continue.', 'Selection required'); return; } if (pickerTimeoutRef.current) { window.clearTimeout(pickerTimeoutRef.current); pickerTimeoutRef.current = null; } } catch(e) {} if (pickerResolveRef.current) pickerResolveRef.current(null); setPickModal({ open: false, which: null }); }}>Close</button>
            <button className="btn" onClick={(e) => { e.stopPropagation(); setViewFieldMode((v) => !v); }}>{viewFieldMode ? 'Return to Popup' : 'View Field'}</button>
          </div>
        </div>
        <div className="p-4 overflow-auto" style={{ maxHeight: 'calc(88vh - 72px)' }}>
          {/* Filters (search, types, grind, unsearchable) */}
              <div className="mb-3 grid grid-cols-1 gap-2">
                <div className="flex items-center gap-2">
                  {pickActivator ? (
                    <div className="hidden sm:block mr-2">
                      <div className="w-28">
                        <CardView card={pickActivator} size={pickCardSize} showRuntimeStats={false} />
                      </div>
                    </div>
                  ) : null}
                  <input placeholder="Search name/effect/style" value={pickSearchText} onChange={(e:any) => setPickSearchText(e.target.value)} className="input flex-1 search-input" />
                  <button className="btn" onClick={clearPickFilters}>Clear</button>
                </div>

                {/* Two-row organized filter area */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 justify-center flex-wrap">
                              {['trick','bail','search','obstacle','skater'].map((t) => {
                        const locked = pickModal.filterType && pickModal.filterType !== 'any';
                        const isLockedMatch = locked && pickModal.filterType === t;
                        const label = t.charAt(0).toUpperCase() + t.slice(1);
                        return (
                          <button key={t} className={`btn ${pickSelectedTypes.includes(t) || isLockedMatch ? 'btn-primary' : ''} text-xs ${locked && !isLockedMatch ? 'opacity-60 cursor-not-allowed' : ''}`} onClick={() => { if (locked) return; togglePickType(t); }} disabled={locked && !isLockedMatch}>{label}</button>
                        );
                      })}
                      <button className={`btn ${pickSelectedTypes.length === 0 ? 'btn-primary' : ''} text-xs`} onClick={() => setPickSelectedTypes([])}>any</button>
                    </div>

                    <div className="flex items-center gap-2 justify-center flex-wrap">
                      {['F','S','P','V'].map((s) => (
                        <button key={s} className={`btn ${pickSelectedSkaterStyles.includes(s) ? 'btn-primary' : ''} text-xs`} onClick={() => togglePickSkaterStyle(s)}>{s}</button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-4 flex-wrap">
                      <div className="flex items-center gap-2">
                        <div className="text-xs font-semibold mr-2">Points:</div>
                        {[1,2,3].map((n) => (
                          <button key={`pts-${n}`} className={`btn text-xs ${pickSelectedPoints.includes(n) ? 'btn-primary' : ''}`} onClick={() => togglePickPoint(n)}>{n}</button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="text-xs font-semibold ml-2 mr-2">Flips:</div>
                        {[1,2,3].map((n) => (
                          <button key={`flip-${n}`} className={`btn text-xs ${pickSelectedFlips.includes(n) ? 'btn-primary' : ''}`} onClick={() => togglePickFlip(n)}>{n}</button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="text-xs font-semibold ml-2 mr-2">Effect:</div>
                        <button className={`btn text-xs ${pickEffectFilter === 'any' ? 'btn-primary' : ''}`} onClick={() => setPickEffectFilter('any')}>Any</button>
                        <button className={`btn text-xs ${pickEffectFilter === 'with' ? 'btn-primary' : ''}`} onClick={() => setPickEffectFilter('with')}>Effects</button>
                        <button className={`btn text-xs ${pickEffectFilter === 'without' ? 'btn-primary' : ''}`} onClick={() => setPickEffectFilter('without')}>No Effect</button>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 flex-wrap">
                      <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={pickShowGrindOnly} onChange={(e:any) => handleTogglePickGrindOnly(e.target.checked)} /> Grind-only</label>
                      <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={pickShowNonGrind} onChange={(e:any) => handleTogglePickNonGrind(e.target.checked)} /> Non-grind</label>
                      <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={pickShowUnsearchable} onChange={(e:any) => setPickShowUnsearchable(e.target.checked)} /> Unsearchable only</label>
                    </div>
                  </div>
                </div>
              </div>

              {/* If both, show deck then discard */}
              {pickModal.which === 'both' ? (
                <>
                  <div className="mb-2 text-sm font-semibold">Deck</div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-3 mb-4">
                    {(() => {
const deckFiltered = state.playerDeck.filter((c) => matchesPickFilters(c));
                      const deckFilteredFinal = deckFiltered;
                      if (deckFilteredFinal.length === 0) return <div className="text-slate-400 col-span-4">No cards in deck</div>;
                      const organized = organizeDeck(deckFilteredFinal);
                      return organized.map((c) => (
                        <div key={c.uniqueId} className={`w-[140px] sm:w-[160px] cursor-pointer p-1 ${pickSelection === c.uniqueId ? 'rounded border-2 border-amber-400' : ''}`} onClick={() => { if (botRunning) return; if (!isMobile) { try { handleSelectPickCard(c, 'deck'); } catch(e){} } }} onTouchStart={handlePickTouchStart} onTouchMove={handlePickTouchMove} onTouchEnd={() => handlePickTouchEnd(c)} onTouchCancel={handlePickTouchCancel} role="button" tabIndex={0}>
                          <CardView card={c} size={pickCardSize} showRuntimeStats={false} onClick={() => { if (botRunning) return; if (!isMobile) { try { handleSelectPickCard(c, 'deck'); } catch(e){} } }} />
                        </div>
                      ));
                    })()}
                  </div>
                  <div className="mb-2 text-sm font-semibold">Discard</div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
                    {(() => {
const discFiltered = state.playerDiscard.filter((c) => matchesPickFilters(c));
                      const discFilteredFinal = discFiltered;
                      if (discFilteredFinal.length === 0) return <div className="text-slate-400 col-span-4">No cards in discard</div>;
                      return discFilteredFinal.map((c) => (
                        <div key={c.uniqueId} className="w-[140px] sm:w-[160px] cursor-pointer p-1" onClick={() => { if (botRunning) return; try { handleSelectPickCard(c, 'discard'); } catch(e){} }} onTouchStart={handlePickTouchStart} onTouchMove={handlePickTouchMove} onTouchEnd={() => { try { handleSelectPickCard(c, 'discard'); } catch(e){} }} onTouchCancel={handlePickTouchCancel} role="button" tabIndex={0}>
                          <CardView card={c} size={pickCardSize} showRuntimeStats={false} />
                        </div>
                      ));
                    })()}
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
                  {(() => {
                    const raw = pickModal.which === 'deck' ? state.playerDeck : state.playerDiscard;
                    const filtered = raw.filter((c) => matchesPickFilters(c));

                    if (!filtered.length) return <div className="text-slate-400 col-span-4">No cards</div>;
                    const display = pickModal.which === 'deck' ? organizeDeck(filtered) : filtered;
                    return display.map((c) => (
                      <div key={c.uniqueId} className={`w-[140px] sm:w-[160px] cursor-pointer p-1 ${pickSelection === c.uniqueId ? 'rounded border-2 border-amber-400' : ''}`} onClick={() => { if (botRunning) return; try { handleSelectPickCard(c, pickModal.which === 'deck' ? 'deck' : 'discard'); } catch(e){} }} onTouchStart={handlePickTouchStart} onTouchMove={handlePickTouchMove} onTouchEnd={() => { try { handleSelectPickCard(c, pickModal.which === 'deck' ? 'deck' : 'discard'); } catch(e){} }} onTouchCancel={handlePickTouchCancel} role="button" tabIndex={0}>
                        <CardView card={c} size={pickCardSize} showRuntimeStats={false} />
                      </div>
                    ));
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {botSummaryModal.open && (
        <div className="fixed inset-0 z-[200000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-3xl rounded-2xl border-4 border-sky-400 p-6 max-h-[80vh] overflow-auto bg-white text-black">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">Bot Match Summary</h3>
              <div>
                <button className="btn" onClick={() => closeBotSummary()}>Close</button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h4 className="font-semibold">Bot A (Player)</h4>
                <div className="mt-2">
                  <div className="font-semibold">Pros:</div>
                  {botSummaryModal.summary?.player?.pros && botSummaryModal.summary.player.pros.length ? (
                    <ul className="list-disc ml-5 mt-1">
                      {botSummaryModal.summary.player.pros.map((p:any) => (
                        <li key={p.uniqueId}>{p.name} {p.turnedProWith ? `(turned pro with ${p.turnedProWith})` : ''} — Bail: {p.bail}</li>
                      ))}
                    </ul>
                  ) : <div className="text-slate-600">None</div>}

                  <div className="mt-3 font-semibold">Skaters:</div>
                  {botSummaryModal.summary?.player?.skaters && botSummaryModal.summary.player.skaters.length ? (
                    <ul className="list-disc ml-5 mt-1">
                      {botSummaryModal.summary.player.skaters.map((s:any) => (
                        <li key={s.uniqueId}>{s.name} — Bail: {s.bail}</li>
                      ))}
                    </ul>
                  ) : <div className="text-slate-600">None</div>}
                </div>
              </div>

              <div>
                <h4 className="font-semibold">Bot B (Opponent)</h4>
                <div className="mt-2">
                  <div className="font-semibold">Pros:</div>
                  {botSummaryModal.summary?.opponent?.pros && botSummaryModal.summary.opponent.pros.length ? (
                    <ul className="list-disc ml-5 mt-1">
                      {botSummaryModal.summary.opponent.pros.map((p:any) => (
                        <li key={p.uniqueId}>{p.name} {p.turnedProWith ? `(turned pro with ${p.turnedProWith})` : ''} — Bail: {p.bail}</li>
                      ))}
                    </ul>
                  ) : <div className="text-slate-600">None</div>}

                  <div className="mt-3 font-semibold">Skaters:</div>
                  {botSummaryModal.summary?.opponent?.skaters && botSummaryModal.summary.opponent.skaters.length ? (
                    <ul className="list-disc ml-5 mt-1">
                      {botSummaryModal.summary.opponent.skaters.map((s:any) => (
                        <li key={s.uniqueId}>{s.name} — Bail: {s.bail}</li>
                      ))}
                    </ul>
                  ) : <div className="text-slate-600">None</div>}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Opponent face-down hand picker modal */}
  {opponentHandPickModal.open && (
    <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
      <div className="w-full max-w-2xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: 'white', color: 'black' }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(opponentHandPickModal.title ?? 'Select an opponent card (face-down)')}</h3>
              <div>
                <button className="btn" onClick={() => { if (opponentHandPickerResolveRef.current) opponentHandPickerResolveRef.current(null); setOpponentHandPickModal({ open: false }); setOpponentHandPickOrder([]); }}>Cancel</button>
              </div>
            </div>
            <div className="max-h-80 overflow-auto">
              <div style={{ display: 'flex', alignItems: 'center', padding: '8px', overflowX: 'auto' }}>
                {opponentHandPickOrder.length === 0 ? (
                  <div className="text-center text-black/80 font-medium">No Opponent Cards</div>
                ) : (
                  opponentHandPickOrder.map((uid, idx) => (
                    <div key={uid} style={{ width: 120, height: 170, marginLeft: idx === 0 ? 0 : -36 }} className="rounded-md bg-zinc-800 border cursor-pointer flex items-center justify-center" onClick={() => { if (opponentHandPickerResolveRef.current) opponentHandPickerResolveRef.current(uid); setOpponentHandPickModal({ open: false }); setOpponentHandPickOrder([]); }}>
                      <div className="w-full h-full bg-cover bg-center rounded-md" style={{ backgroundImage: 'url("https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc4ff495d40b84547bcde28fe6902432e?format=webp&width=800")' }} />
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (opponentHandPickerResolveRef.current) opponentHandPickerResolveRef.current(null); setOpponentHandPickModal({ open: false }); setOpponentHandPickOrder([]); }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Hand discard picker modal */}
      {handPickModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-3xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(handPickModal.title ?? `Choose ${handPickModal.count} cards to discard`)}</h3>
              <div>
                <button className="btn" onClick={() => { if (handPickerResolveRef.current) handPickerResolveRef.current(null); setHandPickModal({ open: false, count: 0 }); setHandPickerSelection([]); }}>Cancel</button>
              </div>
            </div>
            <div className="max-h-96 overflow-auto grid grid-cols-4 gap-2">
              {state.playerHand.length === 0 ? <div className="text-slate-400 col-span-4">No cards in hand</div> : state.playerHand.map((c) => {
                const isSelected = handPickerSelection.includes(c.uniqueId);
                const maxReached = handPickerSelection.length >= handPickModal.count;
                return (
                  <div key={c.uniqueId} className={`w-[160px] sm:w-[200px] relative p-1 rounded border ${isSelected ? 'border-amber-400' : 'border-transparent'} ${!isSelected && maxReached ? 'opacity-50' : 'cursor-pointer'}`} onClick={() => { if (isMobile) { try { window.dispatchEvent(new CustomEvent('card-view', { detail: c })); } catch(e){} } else { setHandPickerSelection((s) => {
                      if (s.includes(c.uniqueId)) return s.filter((id) => id !== c.uniqueId);
                      if (s.length >= handPickModal.count) return s; // prevent selecting more than allowed
                      return [...s, c.uniqueId];
                    }); } }}>
                    <CardView card={c} size={pickCardSize} showRuntimeStats={false} />
                    {!isSelected && maxReached && (
                      <div className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Max selected</div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (handPickerResolveRef.current) handPickerResolveRef.current(null); setHandPickModal({ open: false, count: 0 }); setHandPickerSelection([]); }}>Cancel</button>
              <button className="btn btn-primary" disabled={handPickerSelection.length !== handPickModal.count} onClick={() => {
                const picked = state.playerHand.filter((c) => handPickerSelection.includes(c.uniqueId));
                if (handPickerResolveRef.current) handPickerResolveRef.current(picked);
                setHandPickModal({ open: false, count: 0 });
                setHandPickerSelection([]);
              }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {/* Driveway picker modal: select tricks from the current line to return to hand */}
      {drivePickModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-3xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{formatPickerTitle(drivePickModal.title ?? `Choose ${drivePickModal.count} tricks to return to hand`)}</h3>
              <div>
                <button className="btn" onClick={() => { if (drivePickerResolveRef.current) drivePickerResolveRef.current(null); setDrivePickModal({ open: false, count: 0 }); setDrivePickerSelection([]); }}>Cancel</button>
              </div>
            </div>
            <div className="max-h-96 overflow-auto grid grid-cols-4 gap-2">
              {state.trickLine.length === 0 ? <div className="text-slate-400 col-span-4">No Tricks in Line</div> : state.trickLine.map((c) => {
                const isSelected = drivePickerSelection.includes(c.uniqueId);
                const maxReached = drivePickerSelection.length >= drivePickModal.count;
                return (
                  <div key={c.uniqueId} className={`w-[120px] relative p-1 rounded border ${isSelected ? 'border-amber-400' : 'border-transparent'} ${!isSelected && maxReached ? 'opacity-50' : 'cursor-pointer'}`} onClick={() => { if (isMobile) { try { window.dispatchEvent(new CustomEvent('card-view', { detail: c })); } catch(e){} } else { if (botRunning) return; setDrivePickerSelection((s) => {
                      if (s.includes(c.uniqueId)) return s.filter((id) => id !== c.uniqueId);
                      if (s.length >= drivePickModal.count) return s; // prevent selecting more than allowed
                      return [...s, c.uniqueId];
                    }); } }}>
                    <CardView card={c} size={pickCardSize} showRuntimeStats={false} />
                    {!isSelected && maxReached && (
                      <div className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Max selected</div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex gap-2 justify-end">
              <button className="btn" onClick={() => { if (drivePickerResolveRef.current) drivePickerResolveRef.current(null); setDrivePickModal({ open: false, count: 0 }); setDrivePickerSelection([]); }}>Cancel</button>
              <button className="btn btn-primary" disabled={drivePickerSelection.length !== drivePickModal.count} onClick={() => {
                const picked = state.trickLine.filter((c) => drivePickerSelection.includes(c.uniqueId));
                if (drivePickerResolveRef.current) drivePickerResolveRef.current(picked);
                setDrivePickModal({ open: false, count: 0 });
                setDrivePickerSelection([]);
              }}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {/* Instant interrupt modal - appears when opponent is about to perform a trick */}
      {instantModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-2xl rounded-2xl border-4 border-emerald-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-start justify-between mb-4">
              <div>
                <h3 className="text-xl font-semibold">Play an instant?</h3>
                {/* show context message or triggering card effect */}
                {instantModal.contextMessage && (
                  <div className="text-sm text-slate-600 mt-1">{instantModal.contextMessage}</div>
                )}
                {instantModal.contextCard && (
                  <div className="mt-2">
                    <CardView card={instantModal.contextCard} size={isMobile ? 'sm' : 'md'} />
                  </div>
                )}
              </div>
              <div>
                <button className="btn" onClick={() => { if (instantResolveRef.current) instantResolveRef.current(false); setInstantModal({ open: false, ownerPerforming: null, contextCard: null, contextMessage: undefined }); }}>Pass</button>
              </div>
            </div>
            <div className="max-h-80 overflow-auto grid grid-cols-4 gap-2">
              {(() => {
                const ownerPerforming = instantModal.ownerPerforming;
                const hand = ownerPerforming === 'opponent' ? state.playerHand : state.opponentHand;
                const instants = hand.filter((c) => cardPlayableInInstant(c, ownerPerforming));
                if (instants.length === 0) return <div className="text-slate-400 col-span-4">No instants available</div>;
                return instants.map((c) => (
  <div key={c.uniqueId} className="w-[120px] cursor-pointer">
    <CardView card={c} size={isMobile ? 'sm' : 'md'} onClick={() => mobileTapOrPerform(c, async () => { if (botRunning) return; await handleInstantPlay(c, ownerPerforming as ('player'|'opponent')); })} />
  </div>
));
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Active card modal - shows when opponent activates/plays a card */}
      {activeCardModal.open && activeCardModal.card && (
        <div className="fixed inset-0 z-[99999] grid place-items-center pointer-events-auto">
          <div className="rounded-2xl border-4 border-rose-400 p-4 inline-flex items-center justify-center gap-4" style={{ backgroundColor: "white", color: "black", maxWidth: '90%' }}>
            {/* Centered enlarged card visual (removed the 'What happened' info box) */}
            <div className="text-center">
              <h3 className="text-lg">Opponent played</h3>
              <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.35 }}>
                <motion.div animate={{ rotate: [0, -6, 6, 0], y: [0, -6, 0] }} transition={{ duration: 1.2 }}>
                  <CardView card={activeCardModal.card} size={isMobile ? 'sm' : 'md'} desktopStyle={true} compactHand={false} effectScale={1} />
                </motion.div>
              </motion.div>
            </div>
          </div>
        </div>
      )}

      {/* Sledge Hammer destruction modal with video */}
      {sledgeModal.open && (
        <div className="fixed inset-0 z-[100001] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-2xl rounded-2xl border-4 border-rose-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: 'black', color: 'white' }}>
            <div className="flex items-start justify-between mb-4">
              <div>
                <h3 className="text-xl font-semibold">{sledgeModal.obstacleName ?? 'Obstacle'} was destroyed!</h3>
                <div className="text-sm mt-1">Destroyed by Sledge Hammer</div>
              </div>
              <div>
                <button className="btn" onClick={() => { try { if (sledgeVideoRef.current) { sledgeVideoRef.current.pause(); sledgeVideoRef.current.currentTime = 0; } } catch(e){} setSledgeModal({ open: false, obstacleName: null, owner: null }); }}>Close</button>
              </div>
            </div>
            <div className="w-full h-[360px] flex items-center justify-center">
              <video ref={sledgeVideoRef} src="https://cdn.builder.io/o/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fcc479f8384fc4ba28e9cc86a9425db1f?alt=media&token=5866d7d8-f154-42e4-939a-a155a8b056d0&apiKey=99d159038b9d45ab8f72730367c1abf4" controls autoPlay style={{ maxWidth: '100%', maxHeight: '100%' }} onEnded={() => { try { if (sledgeVideoRef.current) { sledgeVideoRef.current.pause(); sledgeVideoRef.current.currentTime = 0; } } catch(e){} setSledgeModal({ open: false, obstacleName: null, owner: null }); }} />
            </div>
          </div>
        </div>
      )}

      {/* Music settings modal (single popup) */}
      {musicModalOpen && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold">Music Settings</h3>
              <div>
                <button className="btn" onClick={() => setMusicModalOpen(false)}>Close</button>
              </div>
            </div>
            <div className="space-y-3">
              <div className="flex gap-2">
                <button className={`btn ${musicOn ? 'btn-primary' : ''}`} onClick={() => { try { if (musicOn) stopMusic(); else startMusic(); } catch(e){ console.warn('music toggle error', e); } }}>{musicOn ? 'Music: ON' : 'Music: OFF'}</button>
                <button className={`btn ${musicTrack === 1 ? 'btn-primary' : ''}`} onClick={() => { manualTrackChangeRef.current = true; setMusicTrack(1); }}>Song 1</button>
                <button className={`btn ${musicTrack === 2 ? 'btn-primary' : ''}`} onClick={() => { manualTrackChangeRef.current = true; setMusicTrack(2); }}>Song 2</button>
                <button className={`btn text-xs ${disableAutoSwitch ? 'btn-primary' : ''}`} onClick={() => setDisableAutoSwitch((s) => !s)}>{'Stay On Track'}</button>
              </div>
              <div>
                <label className="text-sm">Music Volume</label>
                <input ref={musicSliderRef} type="range" min={0} max={1} step={0.01} value={musicVol} onChange={(e:any) => setMusicVol(Number(e.target.value))} onPointerDown={(e) => onRangePointerDown(e, setMusicVol, 0, 1)} onPointerMove={(e) => onRangePointerMove(e, setMusicVol, 0, 1)} onPointerUp={(e) => onRangePointerUp(e, setMusicVol, 0, 1)} className="w-full" />
              </div>
              <div>
                <label className="text-sm">SFX Volume</label>
                <input ref={sfxSliderRef} type="range" min={0} max={1} step={0.01} value={sfxVol} onChange={(e:any) => setSfxVol(Number(e.target.value))} onPointerDown={(e) => onRangePointerDown(e, setSfxVol, 0, 1)} onPointerMove={(e) => onRangePointerMove(e, setSfxVol, 0, 1)} onPointerUp={(e) => onRangePointerUp(e, setSfxVol, 0, 1)} className="w-full" />
              </div>
              <div>
                <label className="text-sm">Speed</label>
                <input ref={speedSliderRef} type="range" min={0.5} max={2.0} step={0.05} value={musicSpeed} onChange={(e:any) => setMusicSpeed(Number(e.target.value))} onPointerDown={(e) => onRangePointerDown(e, setMusicSpeed, 0.5, 2.0)} onPointerMove={(e) => onRangePointerMove(e, setMusicSpeed, 0.5, 2.0)} onPointerUp={(e) => onRangePointerUp(e, setMusicSpeed, 0.5, 2.0)} className="w-full" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bail animation overlay */}
      {/* Bail animation overlay intentionally hidden to remove distracting red popup ���� sfx still plays via bailAnim state */}
      {bailAnim.open && (<></>)}


      {pileModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-2xl rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[90vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">{pileModal.which === 'playerDeck' ? 'Your Deck' : pileModal.which === 'playerDiscard' ? 'Your Discard' : pileModal.which === 'opponentDeck' ? 'Opponent Deck' : 'Opponent Discard'}</h3>
              <div className="flex items-center gap-2">
                <button className="btn" onClick={() => setPileModal({ open: false, which: null })}>Close</button>
                <button className="btn" onClick={(e) => { e.stopPropagation(); setViewFieldMode((v) => !v); }}>{viewFieldMode ? 'Return to Popup' : 'View Field'}</button>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2 max-h-96 overflow-auto">
              {(() => {
                const which = pileModal.which;
                const cards: RuntimeCard[] = which === 'playerDeck' ? state.playerDeck : which === 'playerDiscard' ? state.playerDiscard : which === 'opponentDeck' ? state.opponentDeck : which === 'opponentDiscard' ? state.opponentDiscard : [];
                if (!cards.length) return <div className="text-slate-400 col-span-4">No cards</div>;

                // Grouping helpers
                const isGrind = (c: RuntimeCard) => isGrindText((c.name + ' ' + (c.effect||'')).toUpperCase());

                const groups: { title: string; items: RuntimeCard[] }[] = [];

                // Tricks: separate GRIND tricks and other tricks
                const tricks = cards.filter((c) => c.type === 'trick');
                const grindTricks = tricks.filter(isGrind);
                const otherTricks = tricks.filter((t) => !isGrind(t));
                if (grindTricks.length) groups.push({ title: `Tricks ��� Grinds (${grindTricks.length})`, items: grindTricks });
                if (otherTricks.length) groups.push({ title: `Tricks — Other (${otherTricks.length})`, items: otherTricks });

                // Obstacles: group by multiplier then grindable then others
                const obstacles = cards.filter((c) => c.type === 'obstacle');
                const x4 = obstacles.filter((o) => String(o.effect||'').toUpperCase().includes('X4'));
                const x3 = obstacles.filter((o) => String(o.effect||'').toUpperCase().includes('X3'));
                const grindableObs = obstacles.filter((o) => cardIsGrindable(o)).filter((o) => !x4.includes(o) && !x3.includes(o));
                const otherObs = obstacles.filter((o) => !x4.includes(o) && !x3.includes(o) && !grindableObs.includes(o));
                if (x4.length) groups.push({ title: `Obstacles — X4 (${x4.length})`, items: x4 });
                if (x3.length) groups.push({ title: `Obstacles — X3 (${x3.length})`, items: x3 });
                if (grindableObs.length) groups.push({ title: `Obstacles — Grindable (${grindableObs.length})`, items: grindableObs });
                if (otherObs.length) groups.push({ title: `Obstacles — Other (${otherObs.length})`, items: otherObs });

                // Searches
                const searches = cards.filter((c) => c.type === 'search');
                if (searches.length) groups.push({ title: `Searches (${searches.length})`, items: searches });

                // Bails: group by damage high->low
                const bails = cards.filter((c) => c.type === 'bail');
                if (bails.length) {
                  const high = bails.filter((b) => (b as any).bailDamage >= 3);
                  const med = bails.filter((b) => (b as any).bailDamage === 2);
                  const low = bails.filter((b) => (b as any).bailDamage <= 1);
                  if (high.length) groups.push({ title: `Bails — High (${high.length})`, items: high });
                  if (med.length) groups.push({ title: `Bails — Medium (${med.length})`, items: med });
                  if (low.length) groups.push({ title: `Bails — Low (${low.length})`, items: low });
                }

                // Skaters: group by style
                const skaters = cards.filter((c) => c.type === 'skater');
                if (skaters.length) {
                  const byStyle: Record<string, RuntimeCard[]> = {};
                  for (const s of skaters) {
                    const style = (s.style || 'Unknown').toString();
                    byStyle[style] = byStyle[style] || [];
                    byStyle[style].push(s);
                  }
                  Object.keys(byStyle).sort().forEach((st) => groups.push({ title: `Skaters — ${st} (${byStyle[st].length})`, items: byStyle[st] }));
                }

                // Render groups
                return groups.map((g) => (
                  <div key={g.title} className="col-span-4">
                    <div className="mb-2 text-sm font-semibold border-b pb-1">{g.title}</div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-3 mb-4">
                      {g.items.map((c) => (
                        <div key={c.uniqueId} className="w-[140px] sm:w-[160px] cursor-pointer" onClick={() => { if (!isMobile) { try { setViewCardModal({ open: true, card: c }); } catch(e){} } }} onTouchStart={handlePickTouchStart} onTouchMove={handlePickTouchMove} onTouchEnd={() => handlePickTouchEnd(c)} onTouchCancel={handlePickTouchCancel} role="button" tabIndex={0}>
                          <CardView card={c} size={pickCardSize} showRuntimeStats={false} />
                        </div>
                      ))}
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>
        </div>
      )}

      {diceModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border-4 border-sky-400 p-4 sm:p-6 text-center max-h-[70vh] overflow-auto relative" style={{ backgroundColor: "white", color: "black" }}>
            <div className="absolute right-3 top-3"><button className="btn" onClick={() => { try { closeDiceModal(); } catch {} }}>Close</button></div>
            <h3 className="text-xl font-semibold">Dice Roll</h3>
            <div className="mt-4">
              <motion.div
                initial={{ rotate: 0, scale: 0.9, opacity: 0 }}
                animate={{ rotate: [0, 360], scale: [0.95, 1.02, 1], opacity: 1 }}
                transition={{ duration: COIN_FLIP_DURATION_MS / 1000, ease: 'linear' }}
                className="w-28 h-28 rounded-md bg-white grid place-items-center mx-auto text-4xl font-bold shadow-lg text-black"
              >
                {typeof diceModal.result === 'number' ? (
                  <div className="text-4xl font-bold">{diceModal.result}</div>
                ) : (
                  <div className="w-10 h-10 rounded-md bg-gray-100 grid place-items-center text-xl">?</div>
                )}
              </motion.div>
              <div className="mt-4 text-lg font-semibold">Rolling...</div>
            </div>
          </div>
        </div>
      )}

      {coinModal.open && (
        <div className="fixed inset-0 z-[160000] grid place-items-center bg-black/60 p-4">
          <div className="pointer-events-auto rounded-lg p-4 flex flex-col items-center justify-center" style={{ background: 'transparent', color: 'white' }}>
            <motion.div
              initial={{ rotateX: 0, opacity: 0, scale: (coinModalLarge ? 1.0 : 0.9) }}
              animate={coinReveal ? { rotateX: (coinModalLarge ? [0, 1080] : [0, 1080]), opacity: 1, scale: (coinModalLarge ? [1, 1.02, 1] : [0.95, 1.03, 1]) } : { rotateX: [0, 720], opacity: 1, scale: (coinModalLarge ? 1.0 : [0.95, 1.02, 1]) }}
              transition={{ duration: ((coinModalLarge ? COIN_FLIP_DURATION_MS * 1.8 : COIN_FLIP_DURATION_MS) / 1000), ease: [0.22, 1, 0.36, 1] }}
              style={{ transformStyle: 'preserve-3d' }}
              className="relative"
            >
              {/* simple emoji flip, no background */}
              <motion.span
                initial={{ rotateX: 0 }}
                animate={coinReveal ? (coinModal.result ? { rotateX: [0, 720, 0] } : { rotateX: [0, 720, 180] }) : { rotateX: [0, 720] }}
                transition={{ duration: ((coinModalLarge ? COIN_FLIP_DURATION_MS * 1.8 : COIN_FLIP_DURATION_MS) / 1000), ease: 'easeInOut' }}
                style={{ display: 'inline-block', fontSize: (coinModalLarge ? 72*3 : 72), lineHeight: 1 }}
              >
                🛹
              </motion.span>
            </motion.div>
            <div className="mt-3 text-sm font-semibold text-white">{coinReveal ? (coinModal.result ? 'HEADS' : 'TAILS') : 'Flipping...'}</div>
            <div className="mt-3">
              <button className="btn" onClick={() => { try { closeCoinModal(); } catch {} }}>Close</button>
            </div>
          </div>
        </div>
      )}

      {flipModal.open && (
        <div className="fixed inset-0 z-[3000000] flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-2 border-amber-400 p-3 sm:p-4 text-center max-h-[70vh] overflow-auto relative" style={{ backgroundColor: "white", color: "black", margin: '0 auto' }}>
            <h3 className="text-lg font-semibold">{String(flipModal.trick?.name ?? '').replace(/\uFFFD/g, '?')}</h3>
            <div className="absolute right-3 top-3">
              <button className="btn" onClick={() => { try { closeFlipModal(); } catch {} }}>Close</button>
            </div>
            {/* show the performing skater next to the full trick card so player/bot can see who is doing the line */}
            <div className="mb-2 flex items-center justify-center">
              {flipModal.performer ? <div className="mr-3"><CardView card={flipModal.performer as any} size={'sm'} desktopStyle={true} showRuntimeStats={false} effectScale={isMobile ? 1 : 0.9} /></div> : null}
              {flipModal.trick ? <CardView card={flipModal.trick as any} size={isMobile ? 'md' : 'md'} desktopStyle={!isMobile} showRuntimeStats={false} effectScale={isMobile ? ENLARGED_EFFECT_SCALE * 0.7875 : ENLARGED_EFFECT_SCALE * 0.85} /> : null}
            </div>
            {/* compute display flips from results length if present (this includes FDR extra flip) */}
            {(() => {
              const displayFlips = (flipModal.results && (flipModal.results as any[]).length) ? (flipModal.results as any[]).length : (flipModal.trick?.flips ?? 0);
              return (
                <>
                  <p className="mt-1 text-sm opacity-80">Need 1 heads in {displayFlips} flip{displayFlips > 1 ? "s" : ""}</p>
                  <div className="mt-3 flex justify-center gap-4">
                    {Array.from({ length: displayFlips }).map((_, i) => {
                      const res = flipModal.results ? (flipModal.results as (boolean|null)[])[i] : null;
                      const isPending = res === null || res === undefined;
                      return (
                        <div key={i}>
                          {isPending ? (
                            <motion.div animate={{ rotateY: [0, 360], y: [0, -18, 0] }} transition={{ duration: 0.9, repeat: Infinity, ease: 'easeInOut' }} style={{ willChange: 'transform' }} className="w-8 h-8 rounded-full border-3 border-gray-200 border-t-transparent" />
                          ) : (
                            <div style={{ width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <svg width="32" height="32" viewBox="0 0 48 48" aria-hidden>
                                <circle cx="24" cy="24" r="14" fill={res ? '#facc15' : '#d1d5db'} stroke={res ? '#b78400' : '#6b7280'} strokeWidth="1" />
                                {res ? <text x="24" y="30" fontSize="14" fontWeight="700" textAnchor="middle" fill="#000">H</text> : null}
                              </svg>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              );
            })()}
            <p className="mt-3 text-base font-bold">{(!(flipModal.results && !(flipModal.results as (boolean|null)[]).some((r) => r === null))) ? "Flipping..." : (flipModal.results as (boolean|null)[]).some(Boolean) ? "LANDED!" : "BAILED!"}</p>
            {/* show points awarded for this trick and running subtotal if available */}
            {flipModal.pointsAwarded !== undefined && (
              <div className="mt-2 text-xs">
                <div>This trick: <strong>+{flipModal.pointsAwarded} pts</strong></div>
                <div className="mt-1">Line subtotal: <strong>{flipModal.subtotal ?? 0} pts</strong></div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Line scoring summary modal */}
      {lineScoreModal.open && (
        <div className="fixed inset-0 z-[100000] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-sky-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black" }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold">Line Summary</h3>
              <div>
                <button className="btn" onClick={() => setLineScoreModal({ open: false })}>Close</button>
              </div>
            </div>
            {lineScoreModal.performer && (
              <div className="flex items-center gap-3 mb-3">
                {lineScoreModal.performer.imageUrl ? (
                  <img src={lineScoreModal.performer.imageUrl} alt={lineScoreModal.performer.name} className="w-12 h-16 rounded object-cover" />
                ) : (
                  <div className="w-12 h-16 rounded bg-white/10 grid place-items-center"><svg width="28" height="36" viewBox="0 0 24 30" xmlns="http://www.w3.org/2000/svg" aria-hidden><rect x="1" y="4" width="22" height="18" rx="2" fill="#f3f4f6" stroke="#cbd5e1"/><circle cx="7" cy="11" r="2" fill="#e6e7ea"/><path d="M3 22l5-6 4 5 6-8 3 8" stroke="#cbd5e1" strokeWidth="0.8" fill="none"/></svg></div>
                )}
                <div className="text-sm font-medium">{lineScoreModal.performer.name}</div>
              </div>
            )}
            <div className="max-h-72 overflow-auto">
              {lineScoreModal.entries && lineScoreModal.entries.length ? (
                <div className="space-y-2">
                  {lineScoreModal.entries.map((e, i) => (
                    <div key={i} className="flex justify-between items-center border-b pb-1">
                      <div className="text-sm">{String(e.name || '').replace(/\uFFFD/g, '?')}</div>
                      <div className="text-sm">{e.base} → {e.after}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-black/80 font-medium">No tricks landed</div>
              )}
            </div>
            <div className="mt-3 text-sm">
              <div>Multiplier: <strong>{lineScoreModal.multiplier}x</strong></div>
              <div className="mt-1">Total before multiplier: <strong>{lineScoreModal.totalBefore ?? 0} pts</strong></div>
              <div className="mt-1">Total after multiplier: <strong>{lineScoreModal.totalAfter ?? 0} pts</strong></div>
            </div>
            {lineScoreModal.actions && lineScoreModal.actions.length ? (
              <div className="mt-3 text-sm border-t pt-2">
                <div className="font-medium">Actions / Interrupts During Line</div>
                <ul className="list-disc pl-5 text-sm mt-1">
                  {lineScoreModal.actions.map((a, i) => <li key={i}>{a}</li>)}
                </ul>
              </div>
            ) : null}
            <div className="mt-4 flex justify-end">
              <button className="btn btn-primary" onClick={() => setLineScoreModal({ open: false })}>OK</button>
            </div>
          </div>
        </div>
      )}


      {/* Bail summary modal */}
      {bailSummary.open && (
        <div className="fixed inset-0 z-[100001] grid place-items-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl border-4 border-rose-400 p-4 sm:p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: 'white', color: 'black' }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-semibold">Bail Summary</h3>
              <div>
                <button className="btn" onClick={() => setBailSummary({ open: false, cardName: null, owner: null, target: null, amount: null, instant: false, actions: [] })}>Close</button>
              </div>
            </div>
            <div className="text-sm space-y-2">
              <div><strong>Card:</strong> {bailSummary.cardName ? String(bailSummary.cardName).replace(/\uFFFD/g, '?') : 'Unknown'}</div>
              <div><strong>Target:</strong> {bailSummary.target ?? 'Unknown'}</div>
              <div><strong>Amount:</strong> {bailSummary.amount ?? 0}</div>
              <div><strong>Type:</strong> {bailSummary.instant ? 'Instant' : 'Damage'}</div>
              <div className="mt-2">
                <div className="font-medium">Actions / Interrupts</div>
                {bailSummary.actions && bailSummary.actions.length ? (
                  <ul className="list-disc pl-5 text-sm">
                    {bailSummary.actions.map((a, i) => <li key={i}>{a}</li>)}
                  </ul>
                ) : (
                  <div className="text-black/70">No interrupts or defenses used</div>
                )}
              </div>
            </div>
            <div className="mt-4 flex justify-end">
              <button className="btn btn-primary" onClick={() => setBailSummary({ open: false, cardName: null, owner: null, target: null, amount: null, instant: false, actions: [] })}>OK</button>
            </div>
          </div>
        </div>
      )}

  {/* End-game overlay (win/lose) */}
  {endOverlay.visible && endOverlay.type && (
    <div className="fixed inset-0 z-[100002] grid place-items-center">
      <div className="absolute inset-0 bg-black/40" />
      <style>{`\n            @keyframes fall { 0% { transform: translateY(-20vh) rotate(0deg); opacity: 1 } 100% { transform: translateY(110vh) rotate(360deg); opacity: 1 }\n            @keyframes spin { from { transform: rotate(0deg) } to { transform: rotate(360deg) } }\n          `}</style>
      <div className="relative z-50 pointer-events-auto w-full h-full flex flex-col items-center justify-center">
        <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: 72, fontWeight: 900, letterSpacing: '0.06em', textAlign: 'center', textShadow: '0 6px 18px rgba(0,0,0,0.6)' , color: endOverlay.type === 'win' ? '#FFD700' : '#FF6B6B' }}>
          {endOverlay.type === 'win' ? 'YOU WIN!' : 'GET UP AND TRY AGAIN!'}
        </div>

        {/* Falling emojis container */}
        <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
          {(() => {
            const base = 40;
            const mult = endOverlay.type === 'win' ? 3 : endOverlay.type === 'lose' ? 3 : 1;
            const count = base * mult;
            const emoji = endOverlay.type === 'win' ? '🛹' : '��';
            return Array.from({ length: count }).map((_, i) => {
              const left = Math.random() * 100;
              const delay = Math.random() * -4;
              const dur = 3 + Math.random() * 3;
              const size = 20 + Math.random() * 36;
              return (
                <div key={i} style={{ position: 'absolute', left: `${left}%`, top: '-10vh', fontSize: size, transform: `translateY(0)`, animation: `fall ${dur}s linear ${delay}s forwards` }}>
                  {emoji}
                </div>
              );
            });
          })()}
        </div>

        {/* Button: close end overlay */}
        <div style={{ position: 'relative', zIndex: 100000, marginTop: 24 }}>
          <div className="flex gap-4">
            <button className="btn" onClick={() => { try { endOverlayShownRef.current = false; setEndOverlay({ type: null, visible: false }); } catch (e) { console.warn(e); } }}>
              Close
            </button>
          </div>
        </div>

      </div>
    </div>
  )}

  {/* End-game video overlay */}
  {showEndVideo && (
    <div className="fixed inset-0 z-[100003] grid place-items-center bg-black/95 p-4">
      <div className="absolute inset-0 bg-black/80" />
      <div className="relative z-50 w-full h-full flex items-center justify-center">
        <video ref={endVideoRef} src={endOverlay && endOverlay.type === 'lose' ? "https://cdn.builder.io/o/assets%2F99d159038b9d45ab8f72730367c1abf4%2F97cae0e7f02948f0bb6f438abf4e4fdd?alt=media&token=f7a3d099-ca40-48ef-b87e-09ccccdfe880&apiKey=99d159038b9d45ab8f72730367c1abf4" : "https://cdn.builder.io/o/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8a4122b69fa24a0aaeb3bb7df089bf9e?alt=media&token=087e8e19-e545-4dea-b06b-019db8550146&apiKey=99d159038b9d45ab8f72730367c1abf4"} className="max-w-full max-h-full rounded" autoPlay playsInline muted />
        {showEndVideoClose && (
          <button className="btn btn-primary absolute top-6 right-6" onClick={handleEndVideoClose}>
            Close
          </button>
        )}
      </div>
    </div>
  )}

  {/* Floating persistent Pause (left) and Hint (right) buttons: always available on top of all modals */}
  {/* Pause on left */}
  <div className="fixed left-4 z-[200000] pointer-events-auto" style={{ transform: 'translateZ(0)', bottom: isMobile ? '12px' : '1rem' }} aria-hidden={hintModal.open}>
    <div className="flex flex-col items-start gap-2">
      <button
        className="btn rounded-full shadow-xl"
        title={paused ? 'Resume' : 'Pause'}
        onClick={async () => {
          try {
            // Prevent pausing while instants, bail contexts, or other resolution windows are active.
            const tryingToPause = !pausedRef.current;
            const instantActive = (instantModal && instantModal.open) || instantProcessingRef.current || !!instantResolveRef.current || !!bailContextRef.current;
            const blockingModal = resolving || (flipModal && flipModal.open) || (coinModal && coinModal.open) || (pickModal && pickModal.open) || lineScoreModal.open || diceModal.open;
            if (tryingToPause && (instantActive || blockingModal)) {
              try { appendLog('Cannot pause while an instant/bail is resolving. Wait until resolution completes.'); } catch (e) {}
              try { await showCenterAlert('Cannot pause while an instant or bail is resolving. Please wait until it finishes.', 'Cannot Pause'); } catch (e) {}
              return;
            }
            setPaused((p) => !p);
          } catch (e) {}
        }}
        style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)', width: 56, height: 56, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        {paused ? (
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden>
            <path d="M6 4l12 8-12 8V4z" fill="#111827" />
          </svg>
        ) : (
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden>
            <rect x="6" y="4" width="4" height="16" fill="#111827" />
            <rect x="14" y="4" width="4" height="16" fill="#111827" />
          </svg>
        )}
      </button>
    </div>
  </div>

  {/* Hint on right */}
  <div className="fixed right-4 z-[200000] pointer-events-auto" style={{ transform: 'translateZ(0)', bottom: isMobile ? '12px' : '1rem' }} aria-hidden={hintModal.open}>
    <div className="flex flex-col items-end gap-2">
      <button
        className="btn rounded-full shadow-xl"
        title="AI Hint"
        onClick={openHintModal}
        style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)', width: 56, height: 56, display: hintModal.open ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        Hint
      </button>
    </div>
  </div>

  {/* Non-blocking indicator: awaiting instant/picker input */}
  {awaitingInstantInput && (
    <div className="fixed top-4 right-4 z-[200001] pointer-events-auto p-2 rounded bg-amber-200 text-black shadow" style={{ transform: 'translateZ(0)' }}>
      Awaiting input...
    </div>
  )}

  {/* Bot mode exit button (visible when running) */}
  {botRunning && (
    <div className="fixed bottom-4 left-4 z-[200000] pointer-events-auto" style={{ transform: 'translateZ(0)' }}>
      <button className="btn rounded-full shadow-xl" title="Exit Bot Mode" onClick={() => { exitBotMode(); }} style={{ backgroundColor: 'white', color: 'black', border: '0.8px solid rgba(0,0,0,0.85)', width: 56, height: 56, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        Exit
      </button>
    </div>
  )}

    </div>
  );
}
