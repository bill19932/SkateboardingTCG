import { useEffect, useMemo, useRef, useState } from "react";
import { ALL_CARDS, AnyCard, RuntimeCard, createCard, buildPresetAnyByStyle } from "@/lib/skate/cards";
import { CardView } from "./Card";
import { isGrindText, isGrindableText } from "@/lib/skate/grind";

const STORAGE_KEY = "skate_custom_deck_ids";
const SLOTS_KEY = "skate_saved_decks_slots";

export type DeckSlot = { name: string; ids: number[] };

export type DeckBuilderProps = {
  onSave?: (deck: AnyCard[]) => void;
};

export function DeckBuilder({ onSave }: DeckBuilderProps) {
  const [deck, setDeck] = useState<AnyCard[]>([]);
  const [savedSlots, setSavedSlots] = useState<DeckSlot[]>([]);
  const [showGrindOnly, setShowGrindOnly] = useState(false);
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [editName, setEditName] = useState<string>('');

  useEffect(() => {
    // restore last custom deck if present, but validate it doesn't include unexpected skaters/obstacles
    const saved = localStorage.getItem(STORAGE_KEY);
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

    if (saved) {
      try {
        const ids: number[] = JSON.parse(saved);
        const rebuilt = ids
          .map((id) => ALL_CARDS.find((c) => c.id === id))
          .filter(Boolean) as AnyCard[];
        const hasInvalid = rebuilt.some((c) => {
          if (c.type === 'skater') return !allowedSkaters.includes(String(c.name).toUpperCase());
          if (c.type === 'obstacle') return !allowedObstacles.includes(String(c.name).toUpperCase());
          return false;
        });
        if (hasInvalid) {
          // clear invalid saved deck and use the strict default
          try { localStorage.removeItem(STORAGE_KEY); } catch {}
          resetToDefault();
        } else {
          setDeck(rebuilt);
        }
      } catch (e) {
        resetToDefault();
      }
    } else {
      resetToDefault();
    }

    // restore saved slots (up to 2)
    try {
      const ss = localStorage.getItem(SLOTS_KEY);
      if (ss) {
        const parsed = JSON.parse(ss) as DeckSlot[];
        if (Array.isArray(parsed)) setSavedSlots(parsed.slice(0, 3));
      }
    } catch (err) {
      console.error('load slots error', err);
    }

  }, []);

  function saveSlotsToStorage(slots: DeckSlot[]) {
    try {
      localStorage.setItem(SLOTS_KEY, JSON.stringify(slots.slice(0, 3)));
      setSavedSlots(slots.slice(0, 3));
      try { window.dispatchEvent(new CustomEvent('skate_slots_changed', { detail: slots.slice(0,3) })); } catch(e) {}
    } catch (err) {
      console.error('saveSlotsToStorage error', err);
    }
  }

  function renameSlot(index: number, name: string) {
    try {
      const slots = [...savedSlots];
      while (slots.length <= index) slots.push({ name: `Deck ${slots.length + 1}`, ids: [] });
      slots[index] = { ...(slots[index] || { name: `Deck ${index+1}`, ids: [] }), ids: slots[index]?.ids || [] };
      slots[index].name = String(name || `Deck ${index+1}`);
      saveSlotsToStorage(slots);
    } catch (err) {
      console.error('renameSlot error', err);
    }
  }

  function loadSlot(index: number) {
    try {
      const slot = savedSlots[index];
      if (!slot) return;
      const rebuilt = slot.ids.map((id) => ALL_CARDS.find((c) => c.id === id)).filter(Boolean) as AnyCard[];
      persist(rebuilt);
    } catch (err) {
      console.error('loadSlot error', err);
    }
  }

  function saveSlot(index: number) {
    try {
      // preserve exact deck order and allow duplicates — store exact ids sequence
      const ids = deck.map((c) => c.id);
      const slots = [...savedSlots];
      // ensure slots array is long enough
      while (slots.length <= index) {
        slots.push({ name: `Deck ${slots.length + 1}`, ids: [] });
      }
      slots[index] = { name: `Deck ${index + 1}`, ids };
      saveSlotsToStorage(slots);
    } catch (err) {
      console.error('saveSlot error', err);
    }
  }

  function deleteSlot(index: number) {
    try {
      const slots = savedSlots.filter((_, i) => i !== index);
      saveSlotsToStorage(slots);
    } catch (err) {
      console.error('deleteSlot error', err);
    }
  }

  function saveToNewSlot() {
    try {
      if (savedSlots.length >= 3) return;
      // preserve exact deck order when saving to a new slot
      const ids = deck.map((c) => c.id);
      const slots = [...savedSlots, { name: `Deck ${savedSlots.length + 1}`, ids }];
      saveSlotsToStorage(slots);
    } catch (err) {
      console.error('saveToNewSlot error', err);
    }
  }

  const counts = useMemo(() => {
    const c = { skater: 0, obstacle: 0, trick: 0, bail: 0, search: 0 } as Record<string, number>;
    for (const card of deck) c[card.type]++;
    return { ...c, total: deck.length };
  }, [deck]);

  function persist(next: AnyCard[]) {
    // ensure uniqueness by id
    const unique = [] as AnyCard[];
    const seen = new Set<number>();
    for (const c of next) {
      if (!seen.has(c.id)) { unique.push(c); seen.add(c.id); }
    }
    setDeck(unique);
    const ids = unique.map((c) => c.id);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ids)); } catch {}
    // notify other parts of the app (GamePage) that the saved deck changed
    try { window.dispatchEvent(new CustomEvent('skate_deck_changed', { detail: ids })); } catch (err) {}
  }

  function addCard(card: AnyCard) {
    try {
      setDeck((prev) => {
        if (prev.length >= 60) return prev;
        if (prev.find((p) => p.id === card.id)) return prev; // prevent duplicates
        const next = [...prev, card];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next.map((c) => c.id)));
        return next;
      });
    } catch (err) {
      console.error('addCard error', err);
    }
  }

  function removeCard(index: number) {
    try {
      setDeck((prev) => {
        const next = [...prev];
        next.splice(index, 1);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next.map((c) => c.id)));
        return next;
      });
    } catch (err) {
      console.error('removeCard error', err);
    }
  }

  function clearDeck() {
    try {
      persist([]);
    } catch (err) {
      console.error('clearDeck error', err);
    }
  }

  function addAllFiltered() {
    try {
      setDeck((prev) => {
        const existingIds = new Set(prev.map((c) => c.id));
        const toAdd = filteredAvailable.filter((c) => !existingIds.has(c.id));
        const combined = [...prev, ...toAdd];
        // enforce 60 card limit and uniqueness
        const unique: AnyCard[] = [];
        const seen = new Set<number>();
        for (const c of combined) {
          if (!seen.has(c.id) && unique.length < 60) { unique.push(c); seen.add(c.id); }
        }
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(unique.map((c) => c.id))); } catch (e) {}
        return unique;
      });
    } catch (err) { console.error('addAllFiltered error', err); }
  }

  function removeAllFiltered() {
    try {
      const removeIds = new Set(filteredAvailable.map((c) => c.id));
      const next = deck.filter((c) => !removeIds.has(c.id));
      persist(next);
    } catch (err) { console.error('removeAllFiltered error', err); }
  }

  function resetToDefault() {
    try {
      // Build the user's requested default deck:
      // Skaters: Tony Hawk, Rodney Mullen, Jake Brown, Isamu Yamamoto, Jonny Geiger, Steve Caballero, Per Welinder
      // Obstacles: Flatground, Vert, Flatground on a Vert Ramp, DIY Wooden Ramp, Jenky Street Spot, Flatbar, Mini Ramp, Kicker
      // Bail: best 10 (prioritize instants)
      // Search: best up to 8
      // Rest: best tricks to fill to 60

      const result: AnyCard[] = [];

      const skatersAll = ALL_CARDS.filter((c) => c.type === 'skater');
      const obstaclesAll = ALL_CARDS.filter((c) => c.type === 'obstacle');
      const bailsAll = ALL_CARDS.filter((c) => c.type === 'bail');
      const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
      const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');

      // Helper to find by name (case-insensitive, partial match)
      const findByName = (pool: AnyCard[], name: string) => pool.find((c) => String(c.name).toUpperCase().includes(name.toUpperCase()));

      // 1) Add specified skaters (preserve order provided by user)
      const skaterNames = [
        'TONY HAWK',
        'RODNEY MULLEN',
        'JAKE BROWN',
        'ISAMU YAMAMOTO',
        'JONNY GEIGER',
        'STEVE CABALLERO',
        'PER WELINDER',
      ];
      for (const n of skaterNames) {
        const s = findByName(skatersAll, n);
        if (s && !result.find((r) => r.id === s.id)) result.push(s);
      }

      // 2) Add specified obstacles
      const obstacleNames = [
        'Flatground',
        'Vert',
        'Flatground on a Vert Ramp',
        'DIY Wooden Ramp',
        'Jenky Street Spot',
        'Flatbar',
        'Mini Ramp',
        'Kicker',
      ];
      for (const n of obstacleNames) {
        const o = obstaclesAll.find((c) => String(c.name).toUpperCase() === String(n).toUpperCase()) || findByName(obstaclesAll, n);
        if (o && !result.find((r) => r.id === o.id)) result.push(o);
      }

      // 3) Select top 10 bail cards. Prioritize INSTANTs, then bailDamage, then useful effects (DRAW, ALL)
      const bailScore = (c: AnyCard) => {
        const eff = String(c.effect || '').toUpperCase();
        let score = 0;
        // Instant protection cards are very valuable
        if (eff.includes('INSTANT')) score += 5;
        // High bailDamage is offensive
        score += ((c as any).bailDamage ?? 0) * 1.5;
        // Multi-target or 'ALL' effects
        if (eff.includes('ALL') || eff.includes('2 SKATERS') || eff.includes('ALL OPPOSING') || eff.includes('ALL OPPONENT')) score += 2;
        // Draw or combo enabling
        if (eff.includes('DRAW') || eff.includes('SEARCH') || eff.includes('ADD')) score += 1;
        // Unsearchable slightly less desirable if it's only a bail
        if (eff.includes('UNSEARCHABLE')) score -= 0.2;
        return score;
      };
      const sortedBails = [...bailsAll].sort((a, b) => bailScore(b) - bailScore(a));
      const selectedBails = sortedBails.slice(0, Math.min(10, sortedBails.length));
      for (const b of selectedBails) if (!result.find((r) => r.id === b.id)) result.push(b);

      // 4) Select up to 8 search cards (prioritize draw, search/fetch, add)
      const searchScore = (c: AnyCard) => {
        const eff = String(c.effect || '').toUpperCase();
        let score = 0;
        if (eff.includes('DRAW')) score += 3;
        if (eff.includes('SEARCH') || eff.includes('ADD') || eff.includes('UNSEARCHABLE')) score += 2;
        // versatile cards that add bails+tricks are good
        if (eff.includes('BAIL') && eff.includes('TRICK')) score += 1;
        return score;
      };
      const sortedSearches = [...searchesAll].sort((a, b) => searchScore(b) - searchScore(a));
      const selectedSearches = sortedSearches.slice(0, Math.min(8, sortedSearches.length));
      for (const s of selectedSearches) if (!result.find((r) => r.id === s.id)) result.push(s);

      // 5) Fill remaining slots with the best tricks that synergize (points, flips, and beneficial effects)
      const remaining = 60 - result.length;
      const trickScore = (c: AnyCard) => {
        const eff = String(c.effect || '').toUpperCase();
        let score = 0;
        score += ((c as any).points ?? 0) * 2; // points are priority
        score += ((c as any).flips ?? 0) * 0.8; // flips add value but less than points
        // Tricks that draw, search, add, or put tricks into hand are highly valuable
        if (eff.includes('DRAW') || eff.includes('SEARCH') || eff.includes('ADD') || eff.includes('DECK') || eff.includes('DISCARD')) score += 2;
        // high-point single-flip tricks (e.g. 3 points with 1 flip) are valuable
        if (((c as any).points ?? 0) >= 3) score += 1.5;
        // slight penalty for overly grind-heavy tricks to keep variety
        if (isGrindText(String(c.name + ' ' + (c.effect || '')))) score -= 0.2;
        return score;
      };

      const sortedTricks = [...tricksAll].sort((a, b) => trickScore(b) - trickScore(a));
      for (const t of sortedTricks) {
        if (result.length >= 60) break;
        if (!result.find((r) => r.id === t.id)) result.push(t);
      }

      // Ensure unique and exactly 60 cards. If we somehow have fewer than 60 (unlikely), pad with remaining cards preferring searches then bails then obstacles then tricks.
      const unique: AnyCard[] = [];
      const seen = new Set<number>();
      for (const c of result) {
        if (!seen.has(c.id)) {
          unique.push(c);
          seen.add(c.id);
        }
      }

      if (unique.length < 60) {
        // First try to pad with other unique searches, bails, and tricks (no skaters/obstacles)
        const padUniquePool = [...searchesAll, ...bailsAll, ...tricksAll];
        for (const cand of padUniquePool) {
          if (unique.length >= 60) break;
          if (!seen.has(cand.id)) {
            unique.push(cand);
            seen.add(cand.id);
          }
        }

        // If still short, allow repeating top tricks (duplicates) to fill to 60 — but do NOT add any extra skaters or obstacles
        if (unique.length < 60) {
          const repeatTricks = sortedTricks.length ? sortedTricks : tricksAll;
          let ri = 0;
          while (unique.length < 60 && repeatTricks.length > 0) {
            const t = repeatTricks[ri % repeatTricks.length];
            unique.push(t); // allow duplicates
            ri++;
          }
        }
      }

      persist(unique.slice(0, 60));
    } catch (err) {
      console.error('resetToDefault error', err);
    }
  }


  const [confirmOpen, setConfirmOpen] = useState(false);
  // Filters for Available Cards
  const [searchText, setSearchText] = useState('');
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedSkaterStyles, setSelectedSkaterStyles] = useState<string[]>([]);
  const [showUnsearchable, setShowUnsearchable] = useState(false);
  const [showInstantBail, setShowInstantBail] = useState(false);
  const [showNonEffect, setShowNonEffect] = useState(false);
  const [selectedTrickPoints, setSelectedTrickPoints] = useState<number[]>([]);
  const [selectedTrickFlips, setSelectedTrickFlips] = useState<number[]>([]);
  const [selectedBailPoints, setSelectedBailPoints] = useState<number[]>([]);

  function toggleTrickPoint(n: number) { setSelectedTrickPoints(prev => prev.includes(n) ? prev.filter(x => x !== n) : [...prev, n]); }
  function toggleTrickFlip(n: number) { setSelectedTrickFlips(prev => prev.includes(n) ? prev.filter(x => x !== n) : [...prev, n]); }
  function toggleBailPoint(n: number) { setSelectedBailPoints(prev => prev.includes(n) ? prev.filter(x => x !== n) : [...prev, n]); }

  function toggleType(t: string) {
    setSelectedTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }
  function toggleSkaterStyle(s: string) {
    setSelectedSkaterStyles((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }
  function clearFilters() {
    setSearchText('');
    setSelectedTypes([]);
    setSelectedSkaterStyles([]);
    setShowUnsearchable(false);
    setShowInstantBail(false);
    setShowNonEffect(false);
    setSelectedTrickPoints([]);
    setSelectedTrickFlips([]);
    setSelectedBailPoints([]);
  }

  const filteredAvailable = useMemo(() => {
    const q = String(searchText || '').trim().toLowerCase();

    // Non-Effect quick set: if active, return this specific set only (ignore other filters)
    if (showNonEffect) {
      const names = [
        'Backside Boardslide',
        'Dolphin Flip',
        'Heelflip',
        'Kickflip',
        'Lipslide',
        'Pop Shove It',
      ].map((s) => s.toUpperCase());
      const only = ALL_CARDS.filter((c) => names.includes(String(c.name || '').toUpperCase()));
      // sort alphabetically
      only.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      return only;
    }

    // If user typed a search query, match across all card text fields and ignore other filters.
    if (q) {
      const fullText = (c: AnyCard) => {
        // concatenate all string-like fields for broad searching
        return Object.values(c).map((v) => (typeof v === 'string' ? v : '')).join(' ').toLowerCase();
      };
      const matched = ALL_CARDS.filter((c) => fullText(c).includes(q));
      // sort matched results similar to main ordering
      const typeOrder: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
      const styleOrder: Record<string, number> = { F: 0, S: 1, P: 2, V: 3 };
      matched.sort((a, b) => {
        if (a.type !== b.type) return (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99);
        if ((a.type === 'skater' || a.type === 'obstacle') && (b.type === 'skater' || b.type === 'obstacle')) {
          const aStyles = String(a.style ?? '').split('/');
          const bStyles = String(b.style ?? '').split('/');
          const aIdx = Math.min(...aStyles.map((s) => styleOrder[s] ?? 99));
          const bIdx = Math.min(...bStyles.map((s) => styleOrder[s] ?? 99));
          if (aIdx !== bIdx) return aIdx - bIdx;
        }
        return String(a.name).localeCompare(String(b.name));
      });
      return matched;
    }

    const res = ALL_CARDS.filter((c) => {
      // instant bail filter
      if (showInstantBail) {
        if (c.type !== 'bail') return false;
        if (!String(c.effect || '').toUpperCase().includes('INSTANT')) return false;
      }

      // unsearchable filter
      if (showUnsearchable && !(String(c.effect || '').toUpperCase().includes('UNSEARCHABLE'))) return false;
      // type filter
      if (selectedTypes.length && !selectedTypes.includes(c.type)) return false;
      // If bail points filter is active, only show bail cards
      if (selectedBailPoints.length && c.type !== 'bail') return false;

      // If a skater style is selected, only show skaters and obstacles that match those styles
      if (selectedSkaterStyles.length) {
        if (c.type !== 'skater' && c.type !== 'obstacle') return false;
        const cardStyles = String(c.style || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
        const wanted = selectedSkaterStyles.map((s) => String(s).toUpperCase());
        const matches = cardStyles.some((cs) => wanted.includes(cs));
        if (!matches) return false;
      }

      // If trick points or flips are selected, only show TRICK cards
      if ((selectedTrickPoints.length || selectedTrickFlips.length) && c.type !== 'trick') return false;

      // Trick points filter
      if (selectedTrickPoints.length && c.type === 'trick') {
        const pts = (c as any).points ?? 0;
        if (!selectedTrickPoints.includes(pts)) return false;
      }

      // Trick flips filter
      if (selectedTrickFlips.length && c.type === 'trick') {
        const f = (c as any).flips ?? 0;
        if (!selectedTrickFlips.includes(f)) return false;
      }

      // Bail points filter
      if (selectedBailPoints.length && c.type === 'bail') {
        // prefer explicit bailDamage field
        let b = (c as any).bailDamage ?? 0;
        // If bailDamage is 0 or missing, try to parse the effect text for explicit "ADD X BAIL" occurrences
        if (!b) {
          try {
            const eff = String(c.effect || '').toUpperCase();
            const m = eff.match(/ADD\s+(\d+)\s+BAIL(S|\s|\.|$)/i) || eff.match(/(\d+)\s+BAIL(S|\s|\.|$)/i);
            if (m && m[1]) b = parseInt(m[1], 10) || 0;
          } catch (e) { b = 0; }
        }
        // If still zero, allow cards that explicitly say they add bail without number to be excluded (they won't match)
        if (!selectedBailPoints.includes(b)) return false;
      }

      // Grind-only filter: limit to grind tricks only (exclude obstacles)
      if (showGrindOnly) {
        if (c.type !== 'trick') return false;
        const hayUp = (String(c.name || '') + ' ' + String(c.effect || '')).toUpperCase();
        const isGrind = isGrindText(hayUp);
        if (!isGrind) return false;
      }

      return true;
    });

    // organize/sort results similar to GamePage.organizeDeck
    const typeOrder: Record<string, number> = { skater: 0, obstacle: 1, trick: 2, search: 3, bail: 4 };
    const styleOrder: Record<string, number> = { F: 0, S: 1, P: 2, V: 3 };
    res.sort((a, b) => {
      if (a.type !== b.type) return (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99);
      if ((a.type === 'skater' || a.type === 'obstacle') && (b.type === 'skater' || b.type === 'obstacle')) {
        const aStyles = String(a.style ?? '').split('/');
        const bStyles = String(b.style ?? '').split('/');
        const aIdx = Math.min(...aStyles.map((s) => styleOrder[s] ?? 99));
        const bIdx = Math.min(...bStyles.map((s) => styleOrder[s] ?? 99));
        if (aIdx !== bIdx) return aIdx - bIdx;
      }
      return String(a.name).localeCompare(String(b.name));
    });

    return res;
  }, [searchText, selectedTypes, selectedSkaterStyles, showUnsearchable, showInstantBail, showNonEffect, showGrindOnly, selectedTrickPoints, selectedTrickFlips, selectedBailPoints]);

  function saveDeck() {
    if (deck.length !== 60) {
      try { window.alert('You must have exactly 60 cards in your deck to start a game.'); } catch (e) {}
      return;
    }
    setConfirmOpen(true);
  }

  function confirmSave() {
    setConfirmOpen(false);
    onSave?.(deck);
  }

  const currentDeckRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [highlightId, setHighlightId] = useState<number | null>(null);

  function showInDeck(id: number) {
    const idx = deck.findIndex((d) => d.id === id);
    if (idx === -1) return;
    const el = cardRefs.current[idx];
    if (el && currentDeckRef.current) {
      // scroll the container so the card is visible
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightId(id);
      setTimeout(() => setHighlightId(null), 1400);
    }
  }

  return (
    <div className="space-y-4 relative">
      <div className="rounded-xl border-2 border-violet-500/50 bg-white p-4 text-black">
        <h2 className="text-center text-xl font-semibold">Deck Builder</h2>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <div>
            <strong>Deck Size:</strong> {counts.total}/60 (40-60 cards)
          </div>
          <div className="flex gap-2 flex-col sm:flex-row">
            <div className="flex gap-2">
              <button className="btn" onClick={resetToDefault}>Reset</button>
              <button className="btn" onClick={clearDeck}>Remove All</button>
              <button className="btn-primary disabled:opacity-50" disabled={deck.length !== 60} onClick={saveDeck}>
                Play With Current Deck
              </button>
            </div>

          </div>
        </div>
        <div className="mt-2 flex gap-6 text-sm items-center">
          <span>🛹 Skaters: {counts.skater}</span>
          <span>🏗️ Obstacles: {counts.obstacle}</span>
          <span>🌀 Tricks: {counts.trick}</span>
          <span>💥 Bails: {counts.bail}</span>
          <span>🔍 Search: {counts.search}</span>
          <div className="ml-auto">
            <div className="font-semibold text-sm mb-1">Presets</div>
            <div className="flex gap-2">
              <button className="btn" onClick={() => { const p = buildPresetAnyByStyle('F'); persist(p); }}>Freestyle</button>
              <button className="btn" onClick={() => { const p = buildPresetAnyByStyle('S'); persist(p); }}>Street</button>
              <button className="btn" onClick={() => { const p = buildPresetAnyByStyle('P'); persist(p); }}>Park</button>
              <button className="btn" onClick={() => { const p = buildPresetAnyByStyle('V'); persist(p); }}>Vert</button>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-semibold text-center">Available Cards (click to add)</h3>

        <div className="mt-2 mb-3 rounded-xl border-2 border-dashed border-slate-600/60 p-3 bg-white">
          <div className="flex gap-2 flex-wrap items-center">
            <input className="input text-black search-input" placeholder="Search name/effect/style" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            <button className="btn" onClick={clearFilters}>Clear Filters</button>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={showUnsearchable} onChange={(e) => setShowUnsearchable(e.target.checked)} /> Unsearchable</label>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={showGrindOnly} onChange={(e) => setShowGrindOnly(e.target.checked)} /> Grind</label>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={showInstantBail} onChange={(e) => setShowInstantBail(e.target.checked)} /> Instant Bail</label>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={showNonEffect} onChange={(e) => setShowNonEffect(e.target.checked)} /> Non-Effect</label>
            <button className="btn" onClick={addAllFiltered} disabled={filteredAvailable.length === 0}>Add All Filtered</button>
            <button className="btn" onClick={removeAllFiltered} disabled={filteredAvailable.length === 0 || deck.length === 0}>Remove All Filtered</button>
          </div>

          <div className="mt-3 grid grid-cols-1 sm:grid-cols-4 gap-3 text-sm items-start justify-center">
            <div className="flex flex-col items-center">
              <div className="font-semibold">Card Types</div>
              <div className="flex gap-2 flex-wrap mt-1 justify-center">
                {['skater','obstacle','trick','bail','search'].map((t) => (
                  <button key={t} className={`btn ${selectedTypes.includes(t) ? 'btn-primary' : ''}`} onClick={() => toggleType(t)}>{t.toUpperCase()}</button>
                ))}
              </div>
            </div>
            <div className="flex flex-col items-center">
              <div className="font-semibold">Skater Styles</div>
              <div className="flex gap-2 flex-wrap mt-1 justify-center">
                {['F','S','P','V'].map((s) => (
                      <button key={s} className={`btn ${selectedSkaterStyles.includes(s) ? 'btn-primary' : ''}`} onClick={() => toggleSkaterStyle(s)}>{s}</button>
                    ))}
              </div>
            </div>

            <div className="w-full max-w-full space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="font-semibold">Trick</div>
                  <div className="flex gap-2">
                    {[1,2,3].map((n) => (
                      <button key={`trick-${n}`} className={`btn btn-sm ${selectedTrickPoints.includes(n) ? 'btn-primary' : ''}`} onClick={() => toggleTrickPoint(n)} style={{ minWidth: 40 }}>{n}</button>
                    ))}
                  </div>
                </div>
                <div className="text-sm text-slate-600">{ALL_CARDS.filter(c => c.type === 'trick' && (!showUnsearchable || String(c.effect||'').toUpperCase().includes('UNSEARCHABLE')) && (!selectedSkaterStyles.length || ((String(c.style||'')).toUpperCase().split('/').some((s:any)=> selectedSkaterStyles.includes(s))))).length}</div>
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="font-semibold">Flip</div>
                  <div className="flex gap-2">
                    {[1,2,3].map((n) => (
                      <button key={`flip-${n}`} className={`btn btn-sm ${selectedTrickFlips.includes(n) ? 'btn-primary' : ''}`} onClick={() => toggleTrickFlip(n)} style={{ minWidth: 40 }}>{n}</button>
                    ))}
                  </div>
                </div>
                <div className="text-sm text-slate-600">{ALL_CARDS.filter(c => c.type === 'trick' && (!showUnsearchable || String(c.effect||'').toUpperCase().includes('UNSEARCHABLE'))).length}</div>
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="font-semibold">Bail</div>
                  <div className="flex gap-2">
                    {[1,2,3].map((n) => (
                      <button key={`bail-${n}`} className={`btn btn-sm ${selectedBailPoints.includes(n) ? 'btn-primary' : ''}`} onClick={() => toggleBailPoint(n)} style={{ minWidth: 40 }}>{n}</button>
                    ))}
                  </div>
                </div>
                <div className="text-sm text-slate-600">{ALL_CARDS.filter(c => c.type === 'bail' && (!showUnsearchable || String(c.effect||'').toUpperCase().includes('UNSEARCHABLE'))).length}</div>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center">
              <div className="font-semibold">Results</div>
              <div className="mt-1 text-sm">{filteredAvailable.length} cards match</div>
            </div>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3 rounded-xl border-2 border-dashed border-slate-600/60 p-3 bg-white">
          {filteredAvailable.map((c, idx) => {
            const inDeck = deck.some((d) => d.id === c.id) ? 1 : 0;
            return (
              <div key={`available-${c.id}-${idx}`} className="relative">
                <CardView
                  card={createCard(c)}
                  showRuntimeStats={false}
                  countBadge={inDeck}
                  onClick={() => addCard(c)}
                />
                {inDeck > 0 && (
                  <button
                    className="absolute bottom-1 left-1 bg-white/90 text-xs px-2 py-0.5 rounded shadow"
                    onClick={() => showInDeck(c.id)}
                  >
                    Show in deck
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <h3 className="text-lg font-semibold text-center">Current Deck (click to remove)</h3>
        <div ref={(el) => (currentDeckRef.current = el)} className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(100px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2 rounded-xl border-2 border-dashed border-slate-600/60 p-3 bg-white">
          {deck.length === 0 ? (
            <div className="text-center text-slate-400">Your custom deck is empty</div>
          ) : (
            deck.map((c, i) => (
              <div
                key={`${c.id}-${i}`}
                ref={(el) => (cardRefs.current[i] = el)}
                className={`p-1 rounded ${highlightId === c.id ? 'ring-4 ring-amber-400' : ''} cursor-pointer`}
                onClick={() => removeCard(i)}
              >
                <CardView card={createCard(c)} showRuntimeStats={false} />
              </div>
            ))
          )}
        </div>
      </div>

      {confirmOpen && (
        <div className="fixed inset-0 z-[9999] grid place-items-center bg-black/60 p-4">
          <div className="w-full max-w-3xl rounded-2xl border-4 border-sky-400 p-6 max-h-[80vh] overflow-auto" style={{ backgroundColor: "white", color: "black", zIndex: 10000 }}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-semibold">Confirm Save Deck</h3>
            </div>
            <div className="mb-4 text-sm">
              <div className="mb-2">You're about to save this deck ({deck.length} cards). This will replace your current saved deck. Continue?</div>
              <div className="grid grid-cols-4 gap-2 max-h-64 overflow-auto">
                {deck.map((c, i) => (
                  <div key={`${c.id}-confirm-${i}`} className="w-[120px] p-0.5">
                    <CardView card={createCard(c)} showRuntimeStats={false} />
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-4 flex gap-2 justify-end">
              <button className="btn" onClick={() => setConfirmOpen(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={confirmSave}>Confirm & Use Deck</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function SmallCardInline({ card }: { card: RuntimeCard }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs">
      <span className="text-lg leading-none">{card.type === "trick" ? "🌀" : card.type === "skater" ? "🛹" : card.type === "obstacle" ? "🏗️" : card.type === "bail" ? "💥" : "🔍"}</span>
      {card.name}
    </span>
  );
}

export function makeRuntime(cards: AnyCard[]): RuntimeCard[] {
  return cards.map(createCard);
}
