import { cn } from "@/lib/utils";
import { cn as ucn } from "@/lib/utils";
import { useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { RuntimeCard } from '@/lib/skate/cards';

type Props = {
  card: RuntimeCard;
  onClick?: () => void;
  showRuntimeStats?: boolean;
  countBadge?: number | null;
  // size controls rendered dimensions. 'md' is default. 'sm' for tight UI, 'lg' for expanded modal view.
  size?: 'sm' | 'md' | 'lg';
  // When true, force desktop typography/spacing even on mobile-sized cards
  desktopStyle?: boolean;
  // Compact hand rendering for mobile: hide mid-type labels and tighten badge placement
  compactHand?: boolean;
  // When false, CardView will not attach its internal touch handlers (useful when wrapper manages touch/click)
  allowTouchHandlers?: boolean;
  // Multiplier to scale the effect text inside the effect box (useful for enlarged views like flip modal)
  effectScale?: number;
};

export function CardView({ card, onClick, showRuntimeStats = true, countBadge, size = 'md', desktopStyle = false, compactHand = false, onBadgeClick, allowTouchHandlers = true, effectScale = 1 }: Props & { onBadgeClick?: (() => void) | undefined }) {
  const typeStyle: Record<string, string> = {
    skater:
      "from-emerald-400 to-emerald-600 border-emerald-500 text-white",
    obstacle:
      "from-sky-400 to-sky-600 border-sky-500 text-white",
    trick:
      "from-amber-300 to-orange-500 border-amber-500 text-white",
    bail: "from-rose-400 to-rose-600 border-rose-500 text-white",
    search:
      "from-violet-400 to-violet-600 border-violet-500 text-white",
  };

  const IconEl = () => {
    const commonProps = { width: 36, height: 36, viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg' } as any;
    if (card.type === 'skater') {
      return (
        <svg {...commonProps} aria-hidden>
          <rect x="2" y="10" width="20" height="4" rx="1" fill="#111827" />
          <circle cx="7" cy="17" r="1.6" fill="#111827" />
          <circle cx="17" cy="17" r="1.6" fill="#111827" />
        </svg>
      );
    }
    if (card.type === 'trick') {
      return (
        <svg {...commonProps} aria-hidden>
          <path d="M12 3c3.866 0 7 3.134 7 7s-3.134 7-7 7-7-3.134-7-7" stroke="#111827" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="12" cy="3" r="1" fill="#111827" />
        </svg>
      );
    }
    if (card.type === 'obstacle') {
      return (
        <svg {...commonProps} aria-hidden>
          <rect x="3" y="6" width="18" height="12" rx="1.5" stroke="#111827" strokeWidth="1.5" fill="#f8fafc" />
          <path d="M6 10v6" stroke="#111827" strokeWidth="1.2" />
        </svg>
      );
    }
    if (card.type === 'bail') {
      return (
        <svg {...commonProps} aria-hidden>
          <circle cx="12" cy="12" r="9" fill="#fee2e2" stroke="#b91c1c" strokeWidth="1" />
          <path d="M8 8l8 8M16 8l-8 8" stroke="#b91c1c" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    }
    // search
    return (
      <svg {...commonProps} aria-hidden>
        <circle cx="11" cy="11" r="4" stroke="#111827" strokeWidth="1.5" fill="none" />
        <path d="M20 20l-3.5-3.5" stroke="#111827" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  };

  // determine if this card should be considered 'No Effect' (vanilla)
  const effCheck = String(card.effect || '').trim().toLowerCase();
  const isNoEffectCard = effCheck === '' || effCheck === 'vanilla' || effCheck === 'no effect' || effCheck === 'none' || effCheck === 'no-effect';

  // helper to capitalize specific tokens (Trick, Obstacle, Skater, Pro, Line, Your, Bail, Search)
  function capitalizeTokens(s: string) {
    if (!s) return s;
    return String(s).replace(/\b(tricks|trick)\b/ig, (m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase())
      .replace(/\b(obstacles|obstacle)\b/ig, (m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase())
      .replace(/\b(skaters|skater)\b/ig, (m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase())
      .replace(/\b(pros|pro)\b/ig, (m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase())
      .replace(/\b(line)\b/ig, (m) => 'Line')
      .replace(/\b(your)\b/ig, (m) => 'Your')
      .replace(/\b(bail)\b/ig, (m) => 'Bail')
      .replace(/\b(search)\b/ig, (m) => 'Search');
  }

  // if a card has an imageUrl, it will be displayed in the art area
  // otherwise we fall back to the emoji icon above.
  // imageUrl is optional and added to BaseCard in client/lib/skate/cards.ts

  const cardRef = useRef<HTMLDivElement | null>(null);
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const [hovering, setHovering] = useState(false);
  const localHoverRef = useRef<boolean>(false);

  const getStyleName = (style?: string | null) => {
    if (!style) return '';
    // style may be like 'V', 'S/F', 'P', etc. Map to friendly names
    const map: Record<string,string> = { V: 'VERT', F: 'FREESTYLE', S: 'STREET', P: 'PARK' };
    return style.split(/[^A-Za-z0-9]+/).filter(Boolean).map(s => map[s.toUpperCase()] ?? s.toUpperCase()).join('/');
  };

  const isInstantPlayable = (c: RuntimeCard) => {
    // Determine instant by explicit keyword in effect text OR known instant names
    const eff = String(c.effect || '').toUpperCase();
    if (c.type === 'bail' && eff.includes('INSTANT')) return true;
    const instantNames = new Set([
      'YOU WERE IN MY WAY',
      'PEBBLE',
      'SACKED',
      'CHIPPED BOARD',
      'BAIL SHIELD',
      'BOARD!',
      'QUICK BANDAGE',
      'SESSION ENDER',
      'KNEE CAPPED',
      'SLEDGE HAMMER',
    ]);
    return instantNames.has(String(c.name).toUpperCase());
  };

  const bottomStats = (() => {
    // Always display trick stats (points/flips) in the footer
    if (card.type === "trick") return `${String((card as any).points).toUpperCase()}PTS | ${String((card as any).flips).toUpperCase()}FLIPS`;

    if (!showRuntimeStats) {
      if (card.type === 'skater') {
        const styleName = getStyleName(card.style);
        return styleName ? `${styleName} SKATER` : 'SKATER';
      }
      return card.type.toUpperCase();
    }

    if (card.type === "skater")
      return `${String(card.currentPoints ?? 0).toUpperCase()}/25PTS | ${String(card.currentBail ?? 0).toUpperCase()}/15BAIL`;
    if (card.type === "bail") return `${String((card as any).bailDamage).toUpperCase()} DAMAGE`;
    if (card.type === "search") return "SEARCH";
    return "OBSTACLE";
  })();


  const HOVER_SCALE = 1.15; // hover: 15% larger
const isTouchDevice = typeof window !== 'undefined' && 'ontouchstart' in window;
const IS_MOBILE_VIEW = isTouchDevice;
// global last tap tracker used for mobile single/double tap detection across Card components
const __global_last_tap__: { id: string | null; timer: number | null } = (typeof window !== 'undefined' ? ((window as any).__global_card_last_tap__ = (window as any).__global_card_last_tap__ || { id: null, timer: null }) : { id: null, timer: null });
function classNamesFor(sz: 'sm' | 'md' | 'lg', forceDesktop = false) {
  const mobile = !forceDesktop && (IS_MOBILE_VIEW || sz === 'sm');
  const zoomedLarge = forceDesktop && sz === 'lg';
  // When rendering the touch/long-press portal on mobile we want dramatically larger text
  if (zoomedLarge) {
    const mobileAdj = IS_MOBILE_VIEW ? 0.875 : 1; // reduce enlarged mobile text by ~12.5%
    const fmt = (n:number) => `text-[${Math.max(1, Math.round(n * mobileAdj))}px]`;
    return {
      outerText: fmt(20),
      title: `${fmt(22)} font-semibold`,
      middle: `${fmt(18)} mt-1 opacity-95 text-center`,
      skaterMiddle: `${fmt(16)} mt-1 opacity-95 text-center`,
      // keep badge font size bold but increase sizing for visibility in the zoom (slightly reduced)
      badge: `${fmt(18)} px-1 py-0.5 font-bold rounded-sm`,
      effectCompact: fmt(16),
      effectNormal: fmt(18)
    };
  }

  return {
    // slightly reduce mobile outer text so small cards in-hand don't overflow
    outerText: mobile ? 'text-[5px]' : 'text-[9px]',
    // slightly smaller title to avoid clipping
    title: mobile ? 'text-[6px] font-semibold' : 'text-[7px] font-semibold',
    middle: mobile ? 'text-[4px] mt-1 opacity-90 text-center' : 'text-[6px] mt-1 opacity-90 text-center',
    // skater-specific middle (a touch smaller to avoid clipping)
    skaterMiddle: mobile ? 'text-[4px] mt-1 opacity-90 text-center' : 'text-[5px] mt-1 opacity-90 text-center',
    // badges slightly smaller per request (reduced further)
    badge: mobile ? 'text-[6px] px-0.5 py-0.5 font-bold rounded-full' : 'text-[7px] px-0.5 py-0.5 font-bold rounded-full',
    // make in-hand small card effect text even smaller so obstacle descriptions fit
    effectCompact: mobile ? 'text-[3px]' : 'text-[6px] sm:text-[6px]',
    effectNormal: mobile ? 'text-[4px]' : 'text-[6px] sm:text-[7px]'
  };
}

// size mapping for responsive classes: mobile images greatly reduced (about 3x smaller)
const SIZE_MAP: Record<string, { outer: string; image: string; portal: string }> = {
  sm: { outer: "w-16 sm:w-[88px] h-[104px] sm:h-[120px]", image: "w-10 h-[34px] sm:w-[44px] sm:h-[36px]", portal: "w-[220px] h-[280px]" },
  md: { outer: "w-20 sm:w-[120px] h-[120px] sm:h-[160px]", image: "w-14 h-[64px] sm:w-[84px] sm:h-[60px]", portal: "w-[260px] h-[360px]" },
  lg: { outer: "w-[240px] sm:w-[320px] h-[320px] sm:h-[420px]", image: "w-[180px] h-[160px] sm:w-[280px] sm:h-[180px]", portal: "w-[520px] h-[700px]" },
};

  // touch long-press zoom state
  const [touchZoom, setTouchZoom] = useState(false);
  const touchTimerRef = useRef<number | null>(null);

  const handleMouseEnter = () => {
    try { const r = cardRef.current?.getBoundingClientRect() ?? null; setHoverRect(r); } catch {}
    // mark local hover so only direct pointer events enable scaling
    try { localHoverRef.current = true; } catch (e) {}
    // dispatch global hover event so only one card reports hovering at a time
    try { window.dispatchEvent(new CustomEvent('card-hover', { detail: card.uniqueId })); } catch (e) {}
  };
  const handleMouseLeave = () => {
    try { localHoverRef.current = false; } catch (e) {}
    try { window.dispatchEvent(new CustomEvent('card-hover', { detail: null })); } catch (e) {}
    setHoverRect(null);
  };

  // listen for global hover events so only the currently hovered card scales up
  useEffect(() => {
    const handler = (ev: any) => {
      try {
        const disabled = (typeof window !== 'undefined') ? !!((window as any).__disable_card_hover_scale__) : false;
        if (disabled) { setHovering(false); return; }
        // Only set hovering if this card had a recent pointerenter (localHoverRef true), preventing programmatic toggles
        const willHover = !!ev?.detail && ev.detail === card.uniqueId && !!localHoverRef.current;
        setHovering(willHover);
      } catch (e) { setHovering(false); }
    };
    window.addEventListener('card-hover', handler as EventListener);
    return () => { try { window.removeEventListener('card-hover', handler as EventListener); } catch (e) {} };
  }, [card.uniqueId]);

  const handleTouchStart = (e: React.TouchEvent) => {
    try { if (touchTimerRef.current) { window.clearTimeout(touchTimerRef.current); touchTimerRef.current = null; } }
    catch(e){}
    // Start long-press timer to open touch zoom (full-screen view)
    try {
      touchTimerRef.current = window.setTimeout(() => {
        setTouchZoom(true);
      }, 420) as unknown as number;
    } catch(e){}
  };
  const handleTouchEnd = (e: React.TouchEvent) => {
    try { if (touchTimerRef.current) { window.clearTimeout(touchTimerRef.current); touchTimerRef.current = null; } }
    catch(e){}
    // If the zoom was active, close it and block taps for a short window
    if (touchZoom) {
      setTouchZoom(false);
      try { (window as any).__card_tap_block_until__ = Date.now() + 1000; } catch {}
      // prevent click
      try { e.preventDefault(); e.stopPropagation(); } catch (err) {}
      return;
    }

    // If we're within the blocked window after a zoom release, ignore this tap
    try {
      const blockUntil = (window as any).__card_tap_block_until__ || 0;
      if (Date.now() < blockUntil) {
        try { e.preventDefault(); e.stopPropagation(); } catch (err) {}
        return;
      }
    } catch (err) {}

    // short tap -> treat as play / click
    try { if (onClick) onClick(); } catch (e) { console.warn('Card tap onClick error', e); }

    // prevent the synthetic click
    try { e.preventDefault(); e.stopPropagation(); } catch (e) {}
  };
  const handleTouchCancel = () => { try { if (touchTimerRef.current) { window.clearTimeout(touchTimerRef.current); touchTimerRef.current = null; } } catch(e){} setTouchZoom(false); };

  // Ensure the touch-zoom overlay always closes when the user lifts their finger,
  // even if the touchend happens outside the card element.
  useEffect(() => {
    if (!touchZoom) return;
    const onEnd = () => { try { setTouchZoom(false); try { (window as any).__card_tap_block_until__ = Date.now() + 1000; } catch(e){} } catch(e){} };
    window.addEventListener('touchend', onEnd, { passive: true });
    window.addEventListener('touchcancel', onEnd, { passive: true });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      try {
        window.removeEventListener('touchend', onEnd);
        window.removeEventListener('touchcancel', onEnd);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
      } catch (e) {}
    };
  }, [touchZoom]);

  function EffectBox({ lines, sz, localScale }: { lines: string[]; sz: 'sm' | 'md' | 'lg'; localScale?: number }) {
  const sanitize = (s: string) => String(s || '').replace(/\uFFFD/g, '?');
    const containerRef = useRef<HTMLDivElement | null>(null);
    const textRef = useRef<HTMLDivElement | null>(null);
    // Determine scale: prefer explicit localScale (hover/zoom), then component prop effectScale, then 1
    const scale = Math.max(0.1, (localScale ?? effectScale ?? 1));
    const initialFont = Math.round((sz === 'sm' ? 5 : sz === 'md' ? 6 : 8) * scale);
    const maxFont = Math.round((sz === 'sm' ? 6 : sz === 'md' ? 7 : 9) * scale);
    const minFont = Math.round((sz === 'sm' ? 3 : sz === 'md' ? 3 : 4) * Math.min(scale, 1));

    // Deterministic font sizing: compute a stable font size based on card size and localScale.
    // Avoid any DOM mutation or ResizeObserver logic to prevent layout thrashing/flicker.
    const key = lines.join('\n');
    const fontPx = Math.max(minFont, Math.min(initialFont, maxFont));
    // No side-effect observers here; rendering will apply the computed font size directly.

    // reduce height by ~25% for a tighter effect box (sm/md/lg)
    const heightClass = sz === 'sm' ? 'h-[66px] sm:h-[72px]' : sz === 'md' ? 'h-[72px] sm:h-[90px]' : 'h-[105px] sm:h-[135px]';
    const EFFECT_BOX_CLASS = `px-1.5 py-1 bg-white text-black mx-1 rounded break-words leading-tight min-h-0 text-center whitespace-pre-wrap box-border relative z-10 overflow-auto pb-2 ${heightClass}`;
    return (
      <div ref={containerRef} className={EFFECT_BOX_CLASS} aria-live="polite" style={{ willChange: 'transform, opacity, color', WebkitBackfaceVisibility: 'hidden', backfaceVisibility: 'hidden', transform: 'translateZ(0)' }}>
        <div ref={textRef} className="w-full" style={{ fontSize: `${fontPx}px`, lineHeight: '1' }}>
          {lines.map((line, i) => (
            <p key={i} className="m-0">{sanitize(String(line)).toUpperCase()}</p>
          ))}
        </div>
      </div>
    );
  }

function renderInner(sz: 'sm' | 'md' | 'lg' = 'md', forceDesktop = false, compactHandLocal: boolean = false, overrideEffectScale?: number, textScaleMultiplier?: number) {
    const cls = classNamesFor(sz, forceDesktop);
    const imageClass = SIZE_MAP[sz === 'lg' ? 'lg' : (sz === 'sm' ? 'sm' : 'md')].image;
    const badgeTransformLeft = isTouchDevice ? (compactHandLocal ? 'translateX(3px)' : 'translateX(6px)') : undefined;
    const badgeTransformRight = isTouchDevice ? (compactHandLocal ? 'translateX(-3px)' : 'translateX(-6px)') : undefined;
    const textScale = textScaleMultiplier && textScaleMultiplier > 0 ? textScaleMultiplier : 1;

    // compute grindability and multiplier flags for badges BEFORE rendering image so badges show correctly
    const _txt_for_badge = String(card.name || '') + ' ' + String(card.effect || '');
    let isGrindTextLocal = false;
    let isGrindableTextLocal = false;
    let multiplierLocal = 0;
    try {
      const { isGrindText, isGrindableText } = require('../../lib/skate/grind');
      isGrindTextLocal = isGrindText(_txt_for_badge);
      isGrindableTextLocal = isGrindableText(_txt_for_badge) || !!(card as any).grindable;
    } catch (e) {
      isGrindTextLocal = /grind|5-0|50-50|tailslide|bluntslide|lipslide|boardslide|smith|nose\s?grind|feeble|crooked|dark\s?slide/i.test(_txt_for_badge);
      isGrindableTextLocal = /grindable|grind|ledge|rail|flatbar|kicker|hip/i.test(_txt_for_badge) || !!(card as any).grindable;
    }
    try {
      const mm = _txt_for_badge.match(/\bX\s*([23])\b|\bX([23])\s*MULTIPLIER\b/i);
      if (mm) multiplierLocal = parseInt(mm[1] || mm[2], 10) || 0;
    } catch (e) { multiplierLocal = 0; }
    // attach to card for other uses
    (card as any).__isGrind = isGrindTextLocal;
    (card as any).__isGrindable = isGrindableTextLocal;
    (card as any).__multiplier = multiplierLocal;

    return (
      <>
        {typeof countBadge === "number" && countBadge > 0 && (
          <button
            onClick={() => { try { if (onBadgeClick) onBadgeClick(); } catch {} }}
            className="absolute right-1 w-6 h-6 rounded-full bg-black/90 text-white text-[10px] font-bold grid place-items-center"
            style={{ top: '0.2rem', zIndex: 2000, border: '1px solid rgba(255,255,255,0.08)' }}
            aria-label="Card badge"
          >
            {countBadge}
          </button>
        )}


        <div className={ucn("bg-white text-black px-1 py-0.5 rounded-t-[6px] text-center leading-tight max-h-[56px] overflow-visible relative z-30", cls.title)} style={ textScale !== 1 ? { fontSize: `${textScale}em` } : undefined }>
          {String(card.name).replace(/\uFFFD/g, '?').toUpperCase()}
        </div>

        <div className="px-2 py-1 flex flex-col items-center justify-center">
          { (card as any).imageUrl && !(IS_MOBILE_VIEW && sz === 'sm' && compactHandLocal) ? (
            <div className={`${imageClass} overflow-hidden rounded-sm border bg-white grid place-items-center mt-1 relative`}>
              <img
                src={(card as any).imageUrl}
                alt={String(card.name)}
                decoding="async"
                loading="lazy"
                className="w-full h-full object-cover object-center"
                onError={(e) => { try { (e.target as HTMLImageElement).src = '/placeholder.svg'; } catch (err) {} }}
              />
              {/* Grindable G badge (top-left) for obstacles */}
              {card.type === 'obstacle' && (card as any).__isGrindable ? (
                <div className={ucn('absolute left-1 top-1 z-40 bg-white text-black rounded-full', cls.badge)}>G</div>
              ) : null}
              {/* Unsearchable U badge (top-right) - only for non-skater cards */}
              {(card.type !== 'skater' && String(card.effect || '').toUpperCase().includes('UNSEARCHABLE')) ? (
                <div className={ucn('absolute right-1 top-1 z-40 bg-white text-black rounded-full', cls.badge)}>U</div>
              ) : null}
            </div>
          ) : (
            <div className="leading-none"><IconEl /></div>
          ) }

          {(() => {
            const txt = String(card.name || '') + ' ' + String(card.effect || '');
            try {
              const { isGrindText, isGrindableText } = require('../../lib/skate/grind');
              (card as any).__isGrind = isGrindText(txt);
              (card as any).__isGrindable = isGrindableText(txt) || !!(card as any).grindable;
            } catch (e) {
              (card as any).__isGrind = /grind|5-0|50-50|tailslide|bluntslide|lipslide|boardslide|smith|nose\s?grind|feeble|crooked|dark\s?slide/i.test(txt);
              (card as any).__isGrindable = /grindable|grind|ledge|rail|flatbar|kicker|hip/i.test(txt) || !!(card as any).grindable;
            }
            return null;
          })()}


          <div className={cls.middle} style={ textScale !== 1 ? { fontSize: `${textScale}em` } : undefined }>
            {card.type === 'skater' ? (
              (() => {
                const styleName = getStyleName(card.style);
                const title = styleName ? `${styleName} SKATER` : 'SKATER';
                const tPts = String(card.currentPoints ?? (card as any).points ?? 0);
                const bPts = String(card.currentBail ?? (card as any).bail ?? 0);
                return (
                  <div className="w-full flex items-center justify-center gap-2 px-2">
                    <div className={ucn('bg-white text-black rounded-full font-serif flex items-center justify-center', cls.badge)} style={{ fontFamily: 'Georgia, Times, serif', transform: badgeTransformLeft }}>{tPts + 'T'}</div>
                    <div className="flex flex-col items-center">
                      <div className={cls.skaterMiddle + ' text-center truncate font-semibold'} style={{ lineHeight: '1' }}>{styleName ? styleName.toUpperCase() : ''}</div>
                    </div>
                    <div className={ucn('bg-white text-black rounded-full font-serif flex items-center justify-center', cls.badge)} style={{ fontFamily: 'Georgia, Times, serif', transform: badgeTransformRight }}>{bPts + 'B'}</div>
                  </div>
                );
              })()
            ) : card.type === 'trick' ? (
              (() => {
                const styleName = card.style ? ` - ${String(card.style).toUpperCase()}` : '';
                const pts = String((card as any).points ?? 0);
                const flips = String((card as any).flips ?? 0);
                const midLabel = (card as any).__isGrind ? 'GRIND TRICK' : ((card as any).trickType ? String((card as any).trickType).toUpperCase() : 'TRICK');
                const mid = midLabel + styleName;
                return (
                  <div className="w-full flex items-center justify-center gap-2 px-2">
                    <div className={ucn('bg-white text-black rounded-full font-serif flex items-center justify-center', cls.badge)} style={{ fontFamily: 'Georgia, Times, serif', transform: badgeTransformLeft }}>{pts + 'P'}</div>
                    <div className="text-center truncate">{mid}</div>
                    <div className={ucn('bg-white text-black rounded-full font-serif flex items-center justify-center', cls.badge)} style={{ fontFamily: 'Georgia, Times, serif', transform: badgeTransformRight }}>{flips + 'F'}</div>
                  </div>
                );
              })()
            ) : card.type === 'bail' ? (
              <div className="w-full flex flex-col items-center justify-center px-2">
                <div className={ucn('font-bold uppercase', cls.middle)} style={{ lineHeight: 1 }}>{isInstantPlayable(card) ? 'INSTANT BAIL' : 'BAIL'}</div>
              </div>
            ) : card.type === 'search' ? (
              <div className="w-full flex flex-col items-center justify-center px-2">
                <div className={ucn('uppercase font-semibold', cls.middle)} style={{ lineHeight: 1 }}>SEARCH</div>
              </div>
            ) : (
              <div className="w-full flex flex-col items-center justify-center px-2">
                <div className="w-full flex items-center justify-center gap-2">
                  {(String(card.style || '').split(/[^A-Za-z0-9]+/).filter(Boolean) || []).map((s, si) => (
                    <div key={si} className={ucn('bg-white text-black rounded-full font-serif flex items-center justify-center', cls.badge)} style={{ fontFamily: 'Georgia, Times, serif' }}>{String(s).toUpperCase()}</div>
                  ))}
                  {(card as any).__multiplier ? (
                    <div className={ucn('bg-white text-black rounded font-bold flex items-center justify-center', cls.badge)}>{'X' + (card as any).__multiplier}</div>
                  ) : null}
                </div>
                <div className="text-xs text-slate-600">{(()=>{ const first = (String(card.effect||'').split(/\n+/).map(l=>l.trim()).filter(Boolean)[0]||'').toUpperCase(); if (/^(UNSEARCHABLE|(X\d+(\s*MULTIPLIER)?))$/i.test(first)) return ''; return first; })()}</div>
              </div>
            )}
          </div>
        </div>

        <div
          className={ucn(
            "px-1.5 py-1 bg-white text-black mx-1 rounded break-words leading-tight min-h-0 text-center whitespace-pre-wrap box-border relative z-10 overflow-auto pb-2",
            card.type === 'search' ? 'mt-auto' : undefined
          )}
          style={ (card.type === 'obstacle') ? (card.name === 'FDR Park' ? { marginTop: '-0.12rem', paddingTop: '0.25rem' } : { marginTop: '-0.2rem' }) : undefined }
        >
          {(() => {
            const rawLines = String(card.effect || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
            // On mobile keep keywords visible in the effect text (we show badges too).
            // On desktop, remove tokens shown as badges for a cleaner look, but preserve the word "UNSEARCHABLE"
            // when it appears as part of a larger search effect (e.g., "Search your deck for a skater and unsearchable card").
            // If a card's effect is simply the single token "UNSEARCHABLE", hide it from the effect box
            // so only the U badge displays.
            let lines: string[];
            // Always hide the singular GRINDABLE token from the effect text (we show 'G' badge instead)
            const baseParts = ['INSTANT', 'GRINDABLE', 'X\\d+\\s*MULTIPLIER', 'X\\d+'];
            // Only strip the UNSEARCHABLE token for non-search cards; for search cards we want to keep it when it
            // occurs inside a longer line. However, if the line is exactly "UNSEARCHABLE" we still hide it.
            if (card.type !== 'search') baseParts.push('UNSEARCHABLE');
            const re = new RegExp('\\\b(' + baseParts.join('|') + ')\\\b', 'ig');

            lines = rawLines.map(l => {
              if (/^UNSEARCHABLE$/i.test(l)) return '';
              return l.replace(re, '').replace(/\s+/g, ' ').trim();
            }).filter(Boolean);
            // Use uniform effect box for all cards (match New Trick Unlocked) and dynamically size text to fit
            // IMPORTANT: Do NOT apply hover scale to the inline/main card to avoid layout flicker. Only apply
            // overrideEffectScale (passed by portals/zoom views) or the default effectScale prop.
            const localScale = (overrideEffectScale ?? (effectScale ?? 1));
            return <EffectBox lines={lines.length ? lines : ['']} sz={sz} localScale={localScale} />;
          })()}
        </div>

        {/* Crown indicator for PRO skaters */}
        {(card as any).isPro && (
          <>
            <div className="pro-badge">PRO</div>
            <div className="crown-wrapper" aria-hidden>
              <svg className="crown-svg" viewBox="0 0 64 40" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Pro crown">
                <defs>
                  <linearGradient id="g1" x1="0%" x2="100%" y1="0%" y2="100%">
                    <stop offset="0%" stopColor="#FFD54A" />
                    <stop offset="100%" stopColor="#FFB300" />
                  </linearGradient>
                  <linearGradient id="g2" x1="0%" x2="100%" y1="0%" y2="100%">
                    <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.8" />
                    <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.15" />
                  </linearGradient>
                </defs>
                <path d="M4 28 L12 12 L24 26 L32 8 L40 26 L52 12 L60 28 Z" fill="url(#g1)" stroke="#B78400" strokeWidth="1.6" />
                <circle cx="12" cy="12" r="3" fill="#FFF3C4" />
                <circle cx="32" cy="8" r="3" fill="#FFF3C4" />
                <circle cx="52" cy="12" r="3" fill="#FFF3C4" />
                <path d="M6 26 C20 20, 44 20, 58 26" fill="none" stroke="url(#g2)" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </div>
          </>
        )}
      </>
    );
  }

  const touchProps: any = allowTouchHandlers ? { onTouchStart: handleTouchStart, onTouchEnd: handleTouchEnd, onTouchCancel: handleTouchCancel } : {};

  // On touch/mobile devices render a compact "sm" card (unless explicitly requested lg)
  const effectiveSize: 'sm' | 'md' | 'lg' = (IS_MOBILE_VIEW && size !== 'lg') ? 'sm' : size;

  // Compute hover scale: for small cards (sm) in pick/search grids, scale to match md (hand) size so zoomed small cards equal hand cards.
  const parsePixelWidth = (s: string) => {
    try {
      const m = String(s).match(/w-\[([0-9]+)px\]/);
      if (m) return Number(m[1]);
    } catch (e) {}
    return null;
  };
  const smW = parsePixelWidth(SIZE_MAP['sm'].outer);
  const mdW = parsePixelWidth(SIZE_MAP['md'].outer);
  const smToMd = (smW && mdW) ? (mdW / smW) : HOVER_SCALE;
  const computedHoverScale = (!isTouchDevice && hovering)
    ? (effectiveSize === 'sm' ? smToMd : (effectiveSize === 'lg' ? 1 : HOVER_SCALE))
    : 1;

  return (
    <>
      <div
        ref={cardRef}
        onClick={(e:any) => {
          try {
            const blockUntil = (window as any).__card_tap_block_until__ || 0;
            if (Date.now() < blockUntil) { try { e.preventDefault(); e.stopPropagation(); } catch (err) {} return; }
          } catch (err) {}
          try { if (onClick) onClick(); } catch (e) {}
        } }
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        {...touchProps}
        className={ucn(
          classNamesFor(effectiveSize, desktopStyle).outerText,
          "relative group inline-flex m-1 align-top select-none flex-col overflow-hidden ring-1 ring-black/60",
          SIZE_MAP[effectiveSize ?? 'md'].outer,
          "rounded-lg border-2 cursor-pointer transition-transform duration-200 ease-out origin-center border-black/20",
          // If not a 'No Effect' trick card, use the standard gradient classes
          (!isNoEffectCard ? 'bg-gradient-to-br ' + (typeStyle[card.type] || '') : ''),
          // lift card above neighbors on hover (desktop only)
          (!isTouchDevice && hovering) ? 'z-[99999]' : ''
        )}
        style={{
          ...(isNoEffectCard && card.type === 'trick' ? { background: 'linear-gradient(135deg,#FFFDE6,#F2D77A)' } : undefined),
          // Keep main card size stable to avoid layout shifts; show hover preview via portal instead.
          transform: 'translateZ(0)',
          zIndex: (!isTouchDevice && hovering) ? 99999 : undefined,
          transition: 'transform 120ms ease-out',
          willChange: 'opacity, color',
          WebkitBackfaceVisibility: 'hidden',
          backfaceVisibility: 'hidden'
        }}
      >
        {renderInner(effectiveSize, desktopStyle, compactHand)}
      </div>

      {hovering && hoverRect && !isTouchDevice && typeof document !== 'undefined' && createPortal(
        <div
          style={{
            position: 'fixed',
            left: Math.max(8, hoverRect.left - (computedHoverScale - 1) * hoverRect.width / 2),
            top: Math.max(8, hoverRect.top - (computedHoverScale - 1) * hoverRect.height / 2),
            width: hoverRect.width,
            height: hoverRect.height,
            transform: `scale(${computedHoverScale})`,
            transformOrigin: 'center',
            zIndex: 2000000,
            pointerEvents: 'none',
            transition: 'transform 120ms ease-out',
          }}
          className="rounded-lg border-2"
        >
          <div className={ucn("w-full h-full rounded-lg overflow-visible", !isNoEffectCard ? ('bg-gradient-to-br ' + (typeStyle[card.type] || '')) : '')} style={isNoEffectCard && card.type === 'trick' ? { background: 'linear-gradient(135deg,#FFFDE6,#F2D77A)' } : undefined}>
            <div style={{width: '100%', height: '100%'}}>
              {renderInner(effectiveSize, desktopStyle, compactHand, computedHoverScale)}
            </div>
          </div>
        </div>, document.body
      )}

      {/* Touch zoom portal for mobile long-press */}
      {touchZoom && typeof document !== 'undefined' && createPortal(
        <div style={{ position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: 1000001, pointerEvents: 'auto' }}>
          <div
            className={ucn(`rounded-lg border-2 overflow-hidden`, !isNoEffectCard ? ('bg-gradient-to-br ' + (typeStyle[card.type] || '')) : '')}
            style={{
              background: (isNoEffectCard && card.type === 'trick') ? 'linear-gradient(135deg,#FFFDE6,#F2D77A)' : undefined,
              width: 'min(92vw, 420px)',
              height: 'min(88vh, 560px)',
              boxSizing: 'border-box',
              borderRadius: '12px',
              border: '2px solid rgba(0,0,0,0.12)',
              overflow: 'hidden'
            }}
          >
            <div style={{ width: '100%', height: '100%', padding: 8, boxSizing: 'border-box', display: 'flex', alignItems: 'stretch', justifyContent: 'center' }}>
              <div style={{ width: '100%', height: '100%', transform: 'scale(0.92)', transformOrigin: 'center', fontSize: '1.2em', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxSizing: 'border-box' }}>
                {renderInner('lg', false, false, (effectScale ?? 1) * 1.6)}
              </div>
            </div>
          </div>
        </div>, document.body
      )}
    </>
  );
}
