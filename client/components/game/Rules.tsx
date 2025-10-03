import { CardView } from './Card';
import { ALL_CARDS, createCard } from '@/lib/skate/cards';

function MiniCard({ label, color }: { label: string; color?: string }) {
  return (
    <div className={`inline-flex flex-col items-center justify-center rounded-md px-2 py-1 mr-2 mb-2`} style={{ backgroundColor: color || '#fff', color: '#000', minWidth: 84 }}>
      <div style={{ fontSize: 12, fontWeight: 700 }}>{label}</div>
    </div>
  );
}

function MiniSample({ cardId }: { cardId: number }) {
  const c = ALL_CARDS.find((x) => x.id === cardId);
  if (!c) return null;
  const runtime = createCard(c as any);
  return <div className="w-[96px] mr-2"><CardView card={runtime} size="sm" /></div>;
}

export default function Rules() {
  return (
    <div className="rounded-xl border-2 p-6 bg-white text-black">
      <h2 className="text-2xl font-bold mb-4">Quick Rules — Play vs Bot</h2>

      <div className="mb-3">
        <strong>Goal:</strong>
        <ul className="list-disc list-inside ml-4 mt-1">
          <li>Get 3 PRO skaters on your board to win.</li>
        </ul>
      </div>

      <div className="mb-3">
        <strong>Your turn (easy) — numbered:</strong>
        <ol className="list-decimal list-inside ml-4 mt-1">
          <li>Play up to 1 Skater from your hand. (Only one skater per turn.)</li>
          <li>Play up to 1 Obstacle from your hand. (Only one obstacle per turn.)</li>
          <li>Add Tricks from your hand to the Trick Line (order matters).</li>
          <li>You can activate Bail or Search cards at any time during your turn — except while a Trick Line is actively resolving.</li>
          <li>When ready, resolve the Trick Line: flip coins for each trick, apply results, then total points and apply the obstacle multiplier.</li>
        </ol>

        <div className="mt-2 text-sm">
          Notes:
          <ul className="list-disc list-inside ml-4 mt-1">
            <li>Turning a Skater PRO: 25 trick points.</li>
            <li>Knocking a Skater out (KO): 15 bail points.</li>
            <li>Instant Bail cards: playable during an opponent's line to interrupt (these are labeled INSTANT).</li>
          </ul>
        </div>
      </div>

      <div className="mb-3">
        <strong>Obstacles:</strong>
        <div className="mt-1">Obstacles multiply the points from your trick line when scoring. Think of it like real life: doing tricks on harder objects earns bigger rewards — even basic tricks can score highly on big ramps.</div>
      </div>

      <div className="mb-3">
        <strong>Card type examples:</strong>
        <div className="mt-2 flex items-center">
          <div className="flex flex-col items-center mr-4">
            <MiniSample cardId={78} />
            <MiniCard label="Trick" />
          </div>
          <div className="flex flex-col items-center mr-4">
            <MiniSample cardId={51} />
            <MiniCard label="Bail" />
          </div>
          <div className="flex flex-col items-center mr-4">
            <MiniSample cardId={126} />
            <MiniCard label="Obstacle" />
          </div>
          <div className="flex flex-col items-center mr-4">
            <MiniSample cardId={1} />
            <MiniCard label="Skater" />
          </div>
          <div className="flex flex-col items-center mr-4">
            <MiniSample cardId={40} />
            <MiniCard label="Search" />
          </div>
        </div>
        <div className="text-sm text-slate-600 mt-2">Shown: Trick, Bail, Obstacle, Skater, Search — these cover the main card types. Tricks are attempted in lines to score points; Bails are instant or played to inflict/suffer effects; Obstacles modify scoring or provide once-per-turn effects; Skaters are your performers; Search cards let you fetch or manipulate cards.</div>
      </div>

      <div className="mb-3">
        <strong>Resolve (short):</strong>
        <ul className="list-decimal list-inside ml-4 mt-1">
          <li>Pick which skater performs and which obstacle applies.</li>
          <li>Flip each trick's coins in order; landed tricks add points, failed may add bail or end the line.</li>
          <li>Sum landed trick points, then apply obstacle multiplier to get final points. Move landed tricks to discard.</li>
        </ul>
      </div>

      <div className="mt-4">
        <strong>Need more help?</strong>
        <div className="text-sm mt-2">Ask me to show an example turn or to highlight the Trick Line step-by-step. I can also make printable cheat-sheets or add color/size options to make reading easier.</div>
      </div>
    </div>
  );
}
