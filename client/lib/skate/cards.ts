export type CardType = "skater" | "obstacle" | "trick" | "bail" | "search";

import { isGrindableText } from "./grind";

export type BaseCard = {
  id: number;
  name: string;
  type: CardType;
  style?: string; // e.g. "S", "F", "V", or combined "S/F"
  effect?: string;
  imageUrl?: string; // optional artwork URL for the card
};

export type SkaterCard = BaseCard & {
  type: "skater";
};

export type ObstacleCard = BaseCard & {
  type: "obstacle";
  grindable?: boolean;
};

export type TrickCard = BaseCard & {
  type: "trick";
  flips: number; // number of coin flips to attempt
  points: number; // base points on land
  trickType?: string;
};

export type BailCard = BaseCard & {
  type: "bail";
  bailDamage: number;
};

export type SearchCard = BaseCard & {
  type: "search";
};

export type AnyCard = SkaterCard | ObstacleCard | TrickCard | BailCard | SearchCard;

export type RuntimeCard = AnyCard & {
  uniqueId: string;
  currentPoints?: number; // for skaters only
  currentBail?: number; // for skaters only
};

let __uid_counter = 0;
export const createCard = (card: AnyCard): RuntimeCard => ({
  ...card,
  uniqueId: `${Date.now().toString(36)}-${++__uid_counter}-${Math.random().toString(36).slice(2,10)}`,
  currentPoints: card.type === "skater" ? 0 : undefined,
  currentBail: card.type === "skater" ? 0 : undefined,
});

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Card database (adapted to the provided images)
export const ALL_CARDS: AnyCard[] = [
  // SKATERS (updated to match provided images)
  { id: 1, name: "TONY HAWK", type: "skater", style: "V", effect: "WHEN PLAYED: ADD 1 SKATER FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 UNSEARCHABLE CARD FROM DECK OR DISCARD TO HAND" },
    { id: 2, name: "NYJAH HOUSTON", type: "skater", style: "P", effect: "WHEN PLAYED: ADD 1 TRICK FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 UNSEARCHABLE CARD FROM DECK OR DISCARD TO HAND" },
    { id: 3, name: "CHRIS JOSLIN", type: "skater", style: "S", effect: "WHEN PLAYED: ADD 1 OBSTACLE FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 UNSEARCHABLE CARD FROM DECK OR DISCARD TO HAND" },
    { id: 4, name: "YUTO HORIGOME", type: "skater", style: "P", effect: "WHEN PLAYED: ADD 1 OBSTACLE FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 SKATER FROM DECK OR DISCARD TO HAND\n(OR: ADD 3 TRICK CARDS FROM DECK OR DISCARD TO HAND INSTEAD)" },
    { id: 5, name: "RILEY HAWK", type: "skater", style: "S", effect: "WHEN PLAYED: ADD 1 TRICK FROM DECK OR DISCARD TO HAND\nTHEN: RETURN 1 SKATER FROM YOUR DISCARD TO THE FIELD WITH 10 TRICK POINTS AND 5 BAIL POINTS" },
    { id: 6, name: "RODNEY MULLEN", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 1 UNSEARCHABLE CARD FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 SEARCH CARD FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 SKATER FROM DECK OR DISCARD TO HAND" },
    { id: 7, name: "MARK GONZALES", type: "skater", style: "P", effect: "When played, add 1 Bail Card, 1 Obstacle Card, and 1 Trick Card all from Deck or Discard to hand." },
    { id: 8, name: "JAKE BROWN", type: "skater", style: "V", effect: "WHEN PLAYED: ADD 1 BAIL CARD, 1 TRICK CARD AND 1 OBSTACLE CARD FROM DECK OR DISCARD TO HAND" },
    { id: 9, name: "JONNY GEIGER", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 1 SKATER FROM DECK OR DISCARD TO HAND\nTHEN: DRAW 1 CARD\nTHEN: OPPONENT DISCARDS 1 CARD" },
    { id: 10, name: "KAREEM CAMPBELL", type: "skater", style: "S", effect: "WHEN PLAYED: ADD 1 SKATER FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 TRICK FROM DECK OR DISCARD TO HAND\nTHEN: RETURN UP TO 5 CARDS FROM YOUR DISCARD PILE TO YOUR DECK (YOU CHOOSE)" },
    { id: 11, name: "BOB BURNQUIST", type: "skater", style: "V", effect: "WHEN PLAYED: SEARCH YOUR DECK OR DISCARD FOR UP TO 2 CARDS AND ADD TO HAND" },
    { id: 12, name: "JAMIE THOMAS", type: "skater", style: "S", effect: "WHEN PLAYED: REMOVE ALL BAIL POINTS FROM 1 SKATER\nTHEN: ADD 1 SKATER FROM DECK OR DISCARD TO HAND" },
    { id: 13, name: "JAMIE FOY", type: "skater", style: "S", effect: "WHEN PLAYED: ADD 1 OBSTACLE FROM DECK OR DISCARD TO HAND\nTHEN: ADD 2 CARDS FROM DECK OR DISCARD TO HAND (NOT UNSEARCHABLE)" },
    { id: 14, name: "ISAMU YAMAMOTO", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 1 OBSTACLE FROM DECK OR DISCARD TO HAND\nTHEN: ADD 2 TRICKS FROM DECK OR DISCARD TO HAND" },
    { id: 15, name: "RAYESSA LEAL", type: "skater", style: "P", effect: "WHEN PLAYED: DRAW 2 CARDS\nTHEN: RETURN UP TO 3 CARDS FROM YOUR DISCARD PILE TO YOUR DECK (YOU CHOOSE)" },
    { id: 16, name: "CHLOE COVELL", type: "skater", style: "P", effect: "WHEN PLAYED: ADD 2 TRICKS FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 SEARCH CARD FROM DECK OR DISCARD TO HAND" },
    { id: 17, name: "PAUL RODRIGUEZ", type: "skater", style: "P", effect: "WHEN PLAYED: ADD 2 TRICKS AND 1 OBSTACLE FROM DECK OR DISCARD TO HAND." },
    { id: 18, name: "SHANE O'NEILL", type: "skater", style: "S", effect: "WHEN PLAYED: ADD 1 BAIL CARD FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 SEARCH CARD FROM DECK OR DISCARD TO HAND\nTHEN: REMOVE 3 BAIL POINTS FROM ALL YOUR SKATERS" },
    { id: 19, name: "ANDY ANDERSON", type: "skater", style: "P", effect: "WHEN PLAYED: ADD 1 UNSEARCHABLE CARD FROM DECK OR DISCARD TO HAND\nTHEN: OPPONENT DISCARDS 1 CARD" },
    { id: 20, name: "ERIC KOSTON", type: "skater", style: "S", effect: "WHEN PLAYED: DRAW 2 CARDS\nTHEN: ADD 1 OBSTACLE FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 TRICK FROM DECK OR DISCARD TO HAND" },
    { id: 21, name: "KEVIN HARRIS", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 2 TRICKS FROM DECK OR DISCARD TO HAND\nTHEN: ADD 1 BAIL CARD FROM DECK OR DISCARD TO HAND" },
    { id: 22, name: "PER WELINDER", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 1 TRICK AND 1 OBSTACLE CARD TO HAND" },
    { id: 23, name: "STEVE CABALLERO", type: "skater", style: "V", effect: "WHEN PLAYED, ADD ALL TO HAND: 1 TRICK, 1 OBSTACLE, AND 1 SEARCH CARD." },
    { id: 24, name: "BAM MARGERA", type: "skater", style: "P", effect: "WHEN PLAYED, ADD 1 BAIL AND 1 SKATER CARD TO HAND. IF DISCARDED, ADD BAM BACK TO THE HAND." },
    { id: 25, name: "GUI KHURY", type: "skater", style: "V", effect: "WHEN PLAYED: ADD 2 TRICKS FROM DECK OR DISCARD TO HAND\nTHEN: DRAW 1 CARD\nTHEN: OPPONENT DISCARDS 1 CARD" },
    { id: 26, name: "BUCKY LASEK", type: "skater", style: "V", effect: "WHEN PLAYED: ADD 2 BAIL CARDS FROM DECK OR DISCARD TO HAND\nTHEN: INFLICT 4 BAIL DAMAGE TO EACH OPPOSING SKATER" },
    { id: 27, name: "GUENTER MOKULYS", type: "skater", style: "F", effect: "WHEN PLAYED: ADD 1 CARD FROM DECK OR DISCARD TO HAND\nTHEN: DRAW 2 CARDS." },

  // OBSTACLES (keep as previously defined from images)
  { id: 116, name: "Flatground", type: "obstacle", style: "F", effect: "UNSEARCHABLE\nX3 MULTIPLIER\nONCE PER TURN: ADD 1 CARD FROM DECK OR DISCARD PILE TO HAND" },
    { id: 117, name: "Vert", type: "obstacle", style: "V", grindable: true, effect: "UNSEARCHABLE\nX3 MULTIPLIER\nONCE PER TURN: DRAW 1 CARD" },
    { id: 118, name: "Mini Ramp", type: "obstacle", style: "P/V", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: DEAL 1 BAIL DAMAGE TO 1 SKATER EQUAL TO YOUR ROSTER SIZE" },
    { id: 119, name: "Flatbar", type: "obstacle", style: "F/S", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: ADD 1 GRIND TRICK FROM DECK OR DISCARD PILE TO HAND" },
    { id: 120, name: "Hubba", type: "obstacle", style: "S/P", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: DRAW 1 CARD" },
    { id: 121, name: "Kicker", type: "obstacle", style: "F/S/V", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: ADD 1 TRICK FROM DECK OR DISCARD PILE TO HAND" },
    { id: 122, name: "The Hip", type: "obstacle", style: "S/P", effect: "X2 MULTIPLIER\nONCE PER TURN: SEARCH DECK OR DISCARD PILE FOR 1 BAIL OR SEARCH CARD" },
    { id: 123, name: "Small Ledge", type: "obstacle", style: "F/S/P", effect: "X2 MULTIPLIER\nIF 3 TRICKS LANDED IN A LINE ON THIS OBSTACLE, DRAW 2 CARDS" },
    { id: 124, name: "12 Stair with a Rail", type: "obstacle", style: "S", effect: "UNSEARCHABLE\nX2 MULTIPLIER\nONCE PER TURN: SEARCH YOUR DISCARD PILE FOR 1 CARD" },
    { id: 125, name: "Jenky Street Spot", type: "obstacle", style: "F/S/P/V", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: ADD 2 BAIL POINTS TO 1 SKATER" },
    { id: 126, name: "Flat on a Vert Ramp", type: "obstacle", style: "F/V", effect: "X2 MULTIPLIER\nONCE PER TURN: DRAW 1 CARD AND SEND UP TO 5 CARDS FROM YOUR DISCARD PILE BACK TO YOUR DECK" },
    { id: 127, name: "El Toro", type: "obstacle", style: "P", grindable: true, effect: "UNSEARCHABLE\nX3 MULTIPLIER\nONCE PER TURN: SEARCH YOUR DECK FOR 1 CARD AND ADD TO HAND" },
    { id: 128, name: "Love Park", type: "obstacle", style: "F/S/P", grindable: true, effect: "X2 MULTIPLIER\nONCE PER TURN: SEARCH YOUR DECK OR DISCARD FOR 1 BAIL AND 1 TRICK AND ADD TO HAND" },
    { id: 129, name: "FDR Park", type: "obstacle", style: "P/V", grindable: true, effect: "X3 MULTIPLIER\nONCE PER TURN: YOU CAN FLIP A COIN 1 EXTRA TIME FOR A TRICK" },
    { id: 130, name: "DIY Wooden Ramp", type: "obstacle", style: "F/S/P/V", grindable: true, effect: "X3 MULTIPLIER\nSEND TO DISCARD AFTER 5 TRICKS ATTEMPTED ON THIS OBSTACLE" },
    { id: 131, name: "The Lyon 25", type: "obstacle", style: "S/P", effect: "UNSEARCHABLE\nX3 MULTIPLIER\nADD 1 EXTRA POINT TO THE LINE AFTER MULTIPLIERS FOR EVERY TRICK LANDED ON THIS OBSTACLE" },
    // New obstacle: The Driveway (replaces Hubba in default decks)
    { id: 132, name: "The Driveway", type: "obstacle", style: "F/S/P/V", effect: "X3 MULTIPLIER\nONLY 3 TRICKS PER TURN ON THIS OBSTACLE" },
    // New Obstacle: Mega Ramp - Vert only, powerful multiplier but limited tricks per turn
    { id: 133, name: "Mega Ramp", type: "obstacle", style: "V", grindable: true, effect: "UNSEARCHABLE\nX4 MULTIPLIER\nONCE PER TURN: SEARCH YOUR DECK FOR 1 CARD AND ADD IT TO YOUR HAND" },

  // BAIL and SEARCH/BAIL combo cards (exactly as in images)
  { id: 40, name: "New Trucks", type: "search", effect: "DRAW 3 CARDS, AND THEN DISCARD 2" },
  { id: 41, name: "Slam!", type: "search", effect: "ADD 1 BAIL CARD AND 1 TRICK CARD TO YOUR HAND FROM DECK OR DISCARD" },
  { id: 42, name: "Recharge", type: "search", effect: "ADD 1 BAIL CARD AND 1 TRICK CARD TO YOUR HAND" },
  { id: 43, name: "Close Call", type: "search", effect: "DRAW 2 CARDS" },
  { id: 44, name: "Water Break", type: "search", effect: "DRAW 1 CARD\nYOU MAY SWAP IT WITH THE TOP CARD OF YOUR DECK, WITHOUT CHECKING THAT CARD" },
  { id: 45, name: "I'm Done For The Day", type: "search", effect: "DISCARD 1 CARD\nYOUR OPPONENT DISCARDS 1 CARD (YOU CHOOSE RANDOMLY)" },
  { id: 46, name: "New Deck", type: "search", effect: "SEARCH YOUR DECK FOR 1 CARD" },
  { id: 47, name: "New Trick Unlocked", type: "search", effect: "SEARCH YOUR DECK FOR EITHER: 2 TRICK CARDS OR 1 OBSTACLE AND 1 SKATER" },

  // Bail cards from images
  { id: 48, name: "Hospital Trip", type: "bail", bailDamage: 3, effect: "ADD 3 BAIL POINTS TO UP TO 2 SKATERS" },
  { id: 49, name: "Shinner", type: "bail", bailDamage: 4, effect: "ADD 4 BAIL POINTS TO 2 SKATERS" },
  { id: 50, name: "Swelbow", type: "bail", bailDamage: 0, effect: "INFLICT 2 BAIL POINTS TO A TARGET SKATER FOR EACH SKATER ON YOUR FIELD" },
  { id: 51, name: "Speed Wobbles", type: "bail", bailDamage: 5, effect: "DISCARD 1 CARD: THEN: INFLICT 5 BAIL POINTS TO 1 SKATER" },
  { id: 52, name: "Collision", type: "bail", bailDamage: 0, effect: "ROLL THE DICE, ADD THAT MANY BAIL POINTS TO UP TO 2 SKATERS" },
  { id: 53, name: "Athlete's Foot", type: "bail", bailDamage: 3, effect: "ADD 3 BAIL POINTS TO 1 SKATER" },
  { id: 54, name: "Hit Up The Homie", type: "bail", bailDamage: 0, effect: "DISCARD 1 CARD: SEARCH YOUR DECK OR DISCARD PILE FOR 1 SKATER AND ADD IT TO YOUR HAND. THEN, CHOOSE A SKATER (YOURS OR OPPONENT) TO TAKE 2 BAIL DAMAGE." },
  { id: 55, name: "Chipped Board", type: "bail", bailDamage: 0, effect: "INSTANT\nFLIP A COIN; IF HEADS, DISCARD THE LAST TRICK OF YOUR OPPONENT'S CURRENT LINE" },
  { id: 56, name: "Broken Axel", type: "bail", bailDamage: 0, effect: "INSTANT\nDISCARD 1 CARD: CHOOSE 1 TRICK FROM YOUR OPPONENT'S CURRENT LINE AND REMOVE IT." },
  { id: 57, name: "Session Ender", type: "bail", bailDamage: 0, effect: "UNSEARCHABLE\nFLIP A COIN; IF HEADS, END YOUR OPPONENT'S CURRENT LINE" },
  { id: 58, name: "Cracked Coping", type: "bail", bailDamage: 3, effect: "ADD 3 BAIL POINTS TO 1 OF YOUR SKATERS\nADD 6 BAIL POINTS TO AN OPPOSING SKATER" },
  { id: 59, name: "Pebble", type: "bail", bailDamage: 0, effect: "UNSEARCHABLE\nINSTANT\nDISCARD 2 CARDS FROM YOUR HAND: END YOUR OPPONENT'S CURRENT LINE" },
  { id: 60, name: "Broken Femur", type: "bail", bailDamage: 5, effect: "DISCARD 1 CARD: THEN INFLICT 5 POINTS OF BAIL DAMAGE TO 1 SKATER (YOUR CHOICE)." },
  { id: 61, name: "Sacked", type: "bail", bailDamage: 0, effect: "UNSEARCHABLE\nINSTANT\nSUBTRACT 1 COIN FLIP FROM EACH TRICK OF THE OPPONENT'S LINE" },
  { id: 62, name: "Broken Teeth", type: "bail", bailDamage: 4, effect: "DISCARD 1 CARD; ADD 4 BAIL POINTS TO 1 SKATER" },

  // Protection/instant bail cards
  { id: 63, name: "Bail Shield", type: "bail", bailDamage: 0, effect: "INSTANT\nPREVENT THE NEXT BAIL DAMAGE TO ONE OF YOUR SKATERS. YOU MUST DISCARD 1 CARD." },
  { id: 201, name: "Ankle Roll", type: "bail", bailDamage: 0, imageUrl: "https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F90992be20c9149a3a161d93a6c196693?format=webp&width=800", effect: "INSTANT\nWHEN 3+ BAIL DAMAGE IS DONE TO ONE OF YOUR SKATERS, DRAW 2 CARDS" },
  { id: 64, name: "Board!", type: "bail", bailDamage: 0, effect: "INSTANT\nPREVENT THE NEXT BAIL DAMAGE TO ONE OF YOUR SKATERS. OR DISCARD 1 CARD: PREVENT ALL BAIL DAMAGE TO YOUR SKATERS THIS TURN." },
  { id: 65, name: "Hardened Pads", type: "bail", bailDamage: 0, effect: "REDUCE 1 OF YOUR OWN SKATER'S BAIL POINTS BY 3." },
  { id: 66, name: "Quick Bandage", type: "bail", bailDamage: 0, effect: "INSTANT\nDISCARD 1 CARD: PREVENT THE CURRENT BAIL DAMAGE TO ONE OF YOUR SKATERS." },
  { id: 67, name: "Wrist Guards", type: "bail", bailDamage: 0, effect: "REDUCE ALL OF YOUR CURRENT SKATERS' BAIL POINTS BY 2. THEN: DRAW 1 CARD." },
  { id: 68, name: "Reinforced Helmet", type: "bail", bailDamage: 0, effect: "INSTANT\nREDUCE THE NEXT BAIL DAMAGE TO A SKATER BY 3. DISCARD 1 CARD TO REDUCE BY 5." },

  // TRICKS (kept as-is; trimmed to representative set)
  { id: 70, name: "Backside Boardslide", type: "trick", flips: 3, points: 1, effect: "A very basic grind" },
  { id: 71, name: "Double Lazer Flip", type: "trick", flips: 1, points: 2, trickType: "Flip Trick", effect: "If landed, add 1 card from your deck to hand" },
  { id: 72, name: "Kickflip", type: "trick", flips: 3, points: 1, trickType: "Flip Trick", effect: "Do a kickflip!" },
  { id: 73, name: "Pop Shove It", type: "trick", flips: 3, points: 1, trickType: "Other Trick", effect: "One of the most basic tricks" },
  { id: 74, name: "Varial Kickflip", type: "trick", flips: 2, points: 2, trickType: "Flip Trick", effect: "If landed, add 1 bail point to 1 skater" },
  { id: 75, name: "Heelflip", type: "trick", flips: 3, points: 1, trickType: "Flip Trick", effect: "The opposite flip direction of a kickflip" },
  { id: 76, name: "Lipslide", type: "trick", flips: 2, points: 2, effect: "A standard in contests" },
  { id: 77, name: "Crooked Grind", type: "trick", flips: 2, points: 1, effect: "If 2 heads landed, add 1 trick from your deck or discard pile to hand" },
  { id: 78, name: "360 Flip", type: "trick", flips: 2, points: 2, trickType: "Flip Trick", effect: "If 2 heads, you may search your deck for 1 trick card and add it to the end of this line" },
  { id: 79, name: "Manual", type: "trick", flips: 2, points: 2, trickType: "Other Trick", effect: "If you land a trick before and after the manual, add 2 special points to the line, after multipliers" },
  { id: 80, name: "Kickflip - Late Shove", type: "trick", flips: 1, points: 1, trickType: "Flip Trick", effect: "If landed, you may add a kickflip and a pop shove it from deck or discard pile to hand" },
  { id: 81, name: "Dolphin Flip", type: "trick", flips: 2, points: 3, trickType: "Flip Trick", effect: "Similar to a varial flip, but harder" },
  { id: 82, name: "Backside 180", type: "trick", flips: 3, points: 1, trickType: "Other Trick", effect: "If 3 heads, add 1 card from your deck or discard pile to hand." },
  { id: 83, name: "Backside Tailslide", type: "trick", flips: 1, points: 2, effect: "If landed, add 2 bail points to an opponents skater" },
  { id: 84, name: "50-50", type: "trick", flips: 3, points: 1, effect: "If 3 heads, draw 2 cards" },
  { id: 85, name: "Bluntslide", type: "trick", flips: 1, points: 2, effect: "If landed, add 1 bail point to each of your opponents skaters" },
  { id: 86, name: "Impossible", type: "trick", flips: 2, points: 2, trickType: "Other Trick", effect: "If 2 heads landed, search your deck for 1 obstacle card and add it to hand" },
  { id: 87, name: "Inward Heelflip", type: "trick", flips: 2, points: 1, trickType: "Flip Trick", effect: "If 1 heads landed, add 1 bail points to 1 skater. If 2 heads, draw 1 card as well" },
  { id: 88, name: "Double Kickflip", type: "trick", flips: 2, points: 2, trickType: "Flip Trick", effect: "If 2 heads, add 1 trick point to the line, before multipliers" },
  { id: 89, name: "Stalefish", type: "trick", flips: 1, points: 2, trickType: "Grab Trick", effect: "If landed, search your deck or discard pile for 1 bail or 1 search card" },
  { id: 90, name: "Boneless", type: "trick", flips: 2, points: 2, trickType: "Grab Trick", effect: "If 2 heads, add 1 card from deck or disc. pile to hand" },
  { id: 91, name: "Handstand Grind", type: "trick", flips: 1, points: 3, effect: "If landed, add 1 card from deck or discard pile to hand" },
  { id: 92, name: "Frontside Flip", type: "trick", flips: 2, points: 2, trickType: "Flip Trick", effect: "If 2 heads landed, add 1 obstacle from your deck or discard pile to hand" },
  { id: 93, name: "Japan Air", type: "trick", flips: 1, points: 2, trickType: "Grab Trick", effect: "If landed, add 1 trick from deck to hand" },
  { id: 94, name: "Indy Grab", type: "trick", flips: 3, points: 1, trickType: "Grab Trick", effect: "If 3 heads landed, add 1 trick from deck or disc. pile to hand. It can be played at the end of this line" },
  { id: 95, name: "5-0", type: "trick", flips: 3, points: 1, effect: "If 3 heads are landed, add 2 bail points to an opposing skater" },
  { id: 96, name: "Dark Slide", type: "trick", flips: 1, points: 2, effect: "If landed, add 1 card from your deck or discard pile to hand" },
  // New Trick: Big Air
  { id: 97, name: "Big Air", type: "trick", flips: 1, points: 4, trickType: "Grab Trick", effect: "NO EXTRA FLIPS" },

  // Custom card: Knee Capped - discard 4 cards to rip a pro status from an opponent.
  // Activation: DISCARD 4 CARDS: Choose 1 opponent PRO skater. Return that PRO to opposing field with 10 trick points.
  { id: 99, name: "Knee Capped", type: "bail", bailDamage: 0, effect: "UNSEARCHABLE\nDISCARD 4 CARDS: CHOOSE 1 OPPONENT PRO SKATER. RETURN THAT PRO TO THE FIELD WITH HALF THE PRO TRICK POINTS AND HALF THE BAIL POINTS IT HAD WHEN IT TURNED PRO." },
  { id: 100, name: "Sledge Hammer", type: "bail", bailDamage: 0, effect: "UNSEARCHABLE\nINSTANT\nDISCARD 1 CARD: DESTROY 1 OPPONENT OBSTACLE." },
  { id: 101, name: "Massive Toe Drag", type: "bail", bailDamage: 0, effect: "INSTANT\nWHEN YOU BAILED A TRICK DURING YOUR TURN: YOU MAY PLAY THIS FROM HAND TO REFLIP ALL COINS FOR THAT TRICK (ONE-TIME)" },
];

// Map of skater artwork URLs (one-to-one mapping by card id).
export function findSkaterByName(name: string) {
  return ALL_CARDS.find((c) => c.type === 'skater' && String(c.name).toUpperCase() === String(name || '').toUpperCase());
}

export const SKATER_IMAGE_MAP: Record<number, string> = {
  1: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fe501d920e48841388ec4700effc92e70?format=webp&width=800', // TONY HAWK
  2: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc54a231ad53947e0a57e91cb09678dff?format=webp&width=800', // NYJAH HOUSTON
  3: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F92203129f2914da28050fac82584efd2?format=webp&width=800', // CHRIS JOSLIN
  4: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F554cf7a663c2429fa107eec506de3f4f?format=webp&width=800', // YUTO HORIGOME
  5: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8b69b426a352413cacbdd7d960d4edbd?format=webp&width=800', // RILEY HAWK
  6: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F31c6ddcf9cc34bc3bba3bb4562667c5f?format=webp&width=800', // RODNEY MULLEN
  7: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F7598d4b07c4a437ab21b5ceae8ba622c?format=webp&width=800', // MARK GONZALES
  8: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8a7b350b5e7f4bca9b2dfe16badda9b1?format=webp&width=800', // JAKE BROWN
  9: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fce6428797f914ddbb7dc8fb8954806af?format=webp&width=800', // JONNY GEIGER
  10: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8af141373bdf479c8f643317f85a270b?format=webp&width=800', // KAREEM CAMPBELL
  11: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F9c5e9b71f48c416e8a5ff562f5e31be1?format=webp&width=800', // BOB BURNQUIST
  12: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F6131d00f0d6940129cb107ebf12b18aa?format=webp&width=800', // JAMIE THOMAS
  13: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F92b3e0a853cd4048b7ae7813eba67ed4?format=webp&width=800', // JAMIE FOY
  14: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F4b4e3a26663d41a5a957cfb805e37af1?format=webp&width=800', // ISAMU YAMAMOTO
  15: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F1e9784b687654a1db1dbd30d11d4fd6d?format=webp&width=800', // RAYESSA LEAL
  16: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F45a5d8fe70204bfd8e258a7ed460e554?format=webp&width=800', // CHLOE COVELL
  17: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fa84795de560443a78856cfcfd7ff61cd?format=webp&width=800', // PAUL RODRIGUEZ
  18: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F82cde611cf5e4870983a923817254c87?format=webp&width=800', // SHANE O'NEILL
  19: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F56e759624ca444e4a5264c4f761974d2?format=webp&width=800', // ANDY ANDERSON
  20: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc697d1049f7a4faaa21f0931eb8e9dc1?format=webp&width=800', // ERIC KOSTON
  21: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F5297366594e14bdb9a470a7641b59f79?format=webp&width=800', // KEVIN HARRIS
  22: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fea9992cdd780423f8e57e1523c247d08?format=webp&width=800', // PER WELINDER
  23: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fb8181fd3b724433797c14d5d5a9010e7?format=webp&width=800', // STEVE CABALLERO
  24: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F237c54e63bb5474ca050cf48944852c6?format=webp&width=800', // BAM MARGERA
  25: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fa39d4748b02a4a52885161a47dcc942a?format=webp&width=800', // GUI KHURY
  26: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fa3054796f51b4cb78f9c18e5b1c79d14?format=webp&width=800', // BUCKY LASEK
  27: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F17f301c5991044c0ae11fcaa7f323b10?format=webp&width=800', // GUENTER MOKULYS
};

// Map of obstacle artwork URLs by card id.
const OBSTACLE_IMAGE_MAP: Record<number, string> = {
  116: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F4b3af579c1314c1fbf974da294b69c97?format=webp&width=800', // FLATGROUND (id 116)
  117: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F92711c2358fe41ee98ab1c3cc69f37a0?format=webp&width=800', // VERT (117)
  118: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ff2896e60949447959bf8c89c9b8f42b7?format=webp&width=800', // MINI RAMP (118)
  119: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F7700ac8c1dc549f58036cb541fabcca7?format=webp&width=800', // FLATBAR (119)
  120: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F37b0c6b779a34ab885e19294534fc805?format=webp&width=800', // HUBBA (120)
  121: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F2a2daf98107a4a2299bb25cd0c2016e5?format=webp&width=800', // KICKER (121)
  122: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ff368c1b123b74e5ea5801e57b716c7b9?format=webp&width=800', // THE HIP (122)
  123: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fda7e0ae2f6dc434aaae74053b5fee52f?format=webp&width=800', // SMALL LEDGE (123)
  124: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fb5d07c54a5b3494e98df7dfe752ac545?format=webp&width=800', // 12 STAIR WITH A RAIL (124)
  125: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F1993d78389da41afb552a439da7e53f7?format=webp&width=800', // JENKY STREET SPOT (125)
  126: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F481b17b830a4438584b26ffad5cf9d17?format=webp&width=800', // FLATGROUND ON A VERT RAMP (126)
  127: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F7ad4b8cb70a848b88737eb909fc84d83?format=webp&width=800', // EL TORO (127)
  128: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F0b8eb8d49484424e9c6a63a5c9a1ffae?format=webp&width=800', // LOVE PARK (128)
  129: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F17af29eebd784af2bf76f2222927d77c?format=webp&width=800', // FDR PARK (129)
  130: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F5a167e82cba14aba8ae08fa8c4886dcd?format=webp&width=800', // DIY WOODEN RAMP (130)
  131: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc41da25c9a10402893a19c87a1888f59?format=webp&width=800', // THE LYON 25 (131)
  132: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F458da8f9ded84c349fa6890215de3112?format=webp&width=800', // THE DRIVEWAY (132)
  133: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ff87512e98d4f4b11b1f577b5e9b05e28?format=webp&width=800', // MEGA RAMP (133) - user-provided
};

// Map of search card artwork (ids 40-47)
const SEARCH_IMAGE_MAP: Record<number, string> = {
  40: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F6349457ce08f4f92a5ffc50db17b9f6e?format=webp&width=800', // New Trucks
  41: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F941c99daff4345eab2003e43c0ff3345?format=webp&width=800', // Slam!
  42: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F1fb6a5938ff84a2f84b0d8dc8855bf4e?format=webp&width=800', // Recharge
  43: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fc983b0a2ca0542b084904e3a59b9c011?format=webp&width=800', // Close Call
  44: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3465906471254816af9bd8632afbe875?format=webp&width=800', // Water Break
  45: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F1fb7a0eefab64a69a3c1e80c5824f6be?format=webp&width=800', // I'm Done For The Day
  46: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fad015e9fdf1740d29f2ede01275ca32a?format=webp&width=800', // New Deck
  47: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F061a875c9b25448f9f9b18562caecaae?format=webp&width=800', // New Trick Unlocked
  102: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F4b6831b282ed41369e42a670c31c77b1?format=webp&width=800', // Mid Life Crisis (user-provided)
  103: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F85f347db3a9540c7a8cd11702f7ff01a?format=webp&width=800', // Second Wind (user-provided)
};

// Map of bail artwork (ids 48-62)
const BAIL_IMAGE_MAP: Record<number, string> = {
  48: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F9b4cd1f8ee2a48fdbf687ecf6b8c61e2?format=webp&width=800', // Hospital Trip
  49: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fd79fafef90dd47338c8dc47db82d66aa?format=webp&width=800', // Shinner
  50: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F63c55c58904443e6b2f60f4a5890625a?format=webp&width=800', // Swelbow
  51: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F98d1d675cc654e62984ffa7b33dacec1?format=webp&width=800', // Speed Wobbles
  52: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F68e90295840e42a0afdbf14f5fb3d689?format=webp&width=800', // Collision
  53: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F55a56b380c2f4ee8a21e0587f696bddf?format=webp&width=800', // Athlete's Foot
  54: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fb04d19eadcbe407583dc16cad84d80de?format=webp&width=800', // Hit Up The Homie
  55: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ff88e9196055b483fac508e1550359fb6?format=webp&width=800', // Chipped Board
  56: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fcb67218e8de2434e9420a82850ff6641?format=webp&width=800', // Broken Axel
  57: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3536c72c0f60481ba2f2ef96cf21ac97?format=webp&width=800', // Session Ender
  58: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F84a6a3a9d4a04b41849ecc9df9a61717?format=webp&width=800', // Cracked Coping
  59: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fd7d85d96a16c44779ade9c630ef0b5dc?format=webp&width=800', // Pebble
  60: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F4c06ba7c144c422cb9a0096a1106821d?format=webp&width=800', // Broken Femur
  61: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F87b75053a69b4f7babd4f9170079b758?format=webp&width=800', // Sacked
  62: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F7f397db07af9445e93e5f30ecf592300?format=webp&width=800', // Broken Teeth
  63: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F47840b424ea141f4ba9f5617b505c8dc?format=webp&width=800', // Bail Shield (provided)
  64: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F86fd22a924f9493fac45cca178fb32a9?format=webp&width=800', // Board! (provided)
  65: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fe9ed604a7dc747ec873f07996f68274f?format=webp&width=800', // Hardened Pads (provided)
  66: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fead661f569834bc78d5728b02bfac883?format=webp&width=800', // Quick Bandage (provided)
  67: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fa475ea4f796b46a4910acdc18f2f3ceb?format=webp&width=800', // Wrist Guards (provided)
  68: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fe83e7ff3c3934473a4086c072ed36113?format=webp&width=800', // Reinforced Helmet (provided)
  99: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3359cdaad128443e8f8ef5b370e8bcc3?format=webp&width=800', // Knee Capped (custom)
  100: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F28164dba77a94cb2b415c4b459191969?format=webp&width=800', // Sledge Hammer (provided)
  101: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fce7a0074ddeb4cd180236f8ce372f9e9?format=webp&width=800', // Massive Toe Drag (provided)
};

// Map of trick artwork URLs by card id.
const TRICK_IMAGE_MAP: Record<number, string> = {
  70: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Feeee58fdde5f4bc48997a79965494ac0?format=webp&width=800', // Backside Boardslide
  71: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3114ce2807ae43bd8751892ded9e3880?format=webp&width=800', // Double Lazer Flip
  72: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F9470cfa40e7b47399f95d7ca1b8533e6?format=webp&width=800', // Kickflip
  73: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F15f69ade0d6c48e29f82873029930063?format=webp&width=800', // Pop Shove It
  74: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F70b35c5ce6e64590b4b7d8640c6877e7?format=webp&width=800', // Varial Kickflip
  75: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ffafe119542584057bcc5c05788a9e71d?format=webp&width=800', // Heelflip
  76: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F92b570f4aaf248a0a7c985b0f76c1750?format=webp&width=800', // Lipslide
  77: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F1a8216b85f8d4e71aa81802d8f6a56bd?format=webp&width=800', // Crooked Grind
  78: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8a2a8bbe5ba34e17ae72924895d09596?format=webp&width=800', // 360 Flip
  79: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fe97a9f23fc5e4c0dac1201b633805216?format=webp&width=800', // Manual
  80: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3321dbf34cc14195a27027fc40af6230?format=webp&width=800', // Kickflip - Late Shove
  81: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F919f92b7fd4840e794afb8f3bacf24a5?format=webp&width=800', // Dolphin Flip
  82: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F4db4d0b4bf9047a68f69ca7af992dc47?format=webp&width=800', // Backside 180
  83: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Ff4458c583fba43d7a5c2a3e714c6904e?format=webp&width=800', // Backside Tailslide
  84: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F2864b3a4ed704d71a7902cdba2d38dcb?format=webp&width=800', // 50-50
  85: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F426724786fa242999c4342f014a2d1f0?format=webp&width=800', // Bluntslide
  86: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F5608c49cc63345638ffadbf99b0f14ba?format=webp&width=800', // Impossible
  87: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F5ec854c29a884381b58b9a5321a35890?format=webp&width=800', // Inward Heelflip
  88: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8210ac6e55744af7bfbeb29a374db1be?format=webp&width=800', // Double Kickflip
  89: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F3a648511a07441e7b840ddbfd2cabf1f?format=webp&width=800', // Stalefish
  90: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F692d6211e0384ad4b86184e4b05343bc?format=webp&width=800', // Boneless
  91: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F2c59dafc85c5435eb1942d515e422603?format=webp&width=800', // Handstand Grind
  92: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F87d24d922fb9419fa1b88a8e376c0a06?format=webp&width=800', // Frontside Flip
  93: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F126dccec4cc24fc1a6ec893fff370f26?format=webp&width=800', // Japan Air
  94: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F33a19fcd045b4b4c8e6b9540e4efff0b?format=webp&width=800', // Indy Grab
  95: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F9bc95591731547fbb114e94fbd4bf007?format=webp&width=800', // 5-0
  96: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2Fb00f71c2da304a09bf458dbf72586c21?format=webp&width=800', // Dark Slide
  97: 'https://cdn.builder.io/api/v1/image/assets%2F99d159038b9d45ab8f72730367c1abf4%2F8e0c1ffb569f451ab91c4a9652b0e34e?format=webp&width=800', // Big Air (97) - user-provided
};

// Ensure custom search cards (like Mid Life Crisis) are present before we assign mapped URLs.
ALL_CARDS.push({ id: 102, name: "Mid Life Crisis", type: "search", effect: "RETURN 1 SKATER KO'D BY BAIL FROM YOUR DISCARD TO FIELD WITH 5 BAIL AND 10 TRICK POINTS" });
// Custom Search: Second Wind — return up to 5 cards from your discard pile back into your deck (shuffle)
ALL_CARDS.push({ id: 103, name: "Second Wind", type: "search", effect: "RETURN UP TO 5 CARDS FROM YOUR DISCARD PILE TO YOUR DECK. SHUFFLE." });

// Assign the mapped URLs onto the skater and obstacle cards
for (let i = 0; i < ALL_CARDS.length; i++) {
  const c = ALL_CARDS[i] as AnyCard & { imageUrl?: string };
  if (c.type === 'skater') {
    const url = SKATER_IMAGE_MAP[c.id as number];
    if (url) c.imageUrl = url;
  }
  if (c.type === 'obstacle') {
    // obstacle ids were migrated to the 100+ range (e.g. 116..132)
    const url = OBSTACLE_IMAGE_MAP[c.id as number];
    if (url) c.imageUrl = url;
  }
  if (c.type === 'search') {
    const url = SEARCH_IMAGE_MAP[c.id as number];
    if (url) c.imageUrl = url;
  }
  if (c.type === 'bail') {
    const url = BAIL_IMAGE_MAP[c.id as number];
    if (url) c.imageUrl = url;
  }
  if (c.type === 'trick') {
    const url = TRICK_IMAGE_MAP[c.id as number];
    if (url) c.imageUrl = url;
  }
}

export function buildPresetAnyByStyle(styleChar: 'F'|'S'|'P'|'V'): AnyCard[] {
  try {
    const chosen: AnyCard[] = [];
    // 1) Skaters: exactly 6 of that discipline (randomly chosen if more exist)
    let skatersAll = ALL_CARDS.filter((c) => c.type === 'skater' && ((c.style || '').includes(styleChar)));
    skatersAll = shuffle(skatersAll);
    chosen.push(...skatersAll.slice(0, 6));

    // 2) Obstacles: exactly 8 that work with the discipline (randomly chosen from compatible set)
    let obsPool = ALL_CARDS.filter((c) => c.type === 'obstacle' && ((c.style || '').includes(styleChar)));
    const multiplierRegex = /\bX\s*[2-4]\b/i;
    if (styleChar === 'P') {
      const parkMult = obsPool.filter((c) => multiplierRegex.test(String(c.effect || '')));
      if (parkMult.length >= 8) obsPool = parkMult;
    }
    obsPool = shuffle(obsPool);
    // If still not enough, fallback to other obstacles
    if (obsPool.length < 8) {
      const fallback = ALL_CARDS.filter((c) => c.type === 'obstacle' && ((c.style || '').includes(styleChar)));
      obsPool = shuffle([...obsPool, ...fallback]);
    }
    chosen.push(...obsPool.slice(0, 8));

    // 3) Search cards: exactly 8 (random selection but keep useful ones present if possible)
    const searchesAll = ALL_CARDS.filter((c) => c.type === 'search');
    // Ensure key search cards are present in presets. Add any new custom search cards here so they appear in random decks.
    const mustIncludeIds = [46,47,40,41,42,43,44,102,103];
    const searchesChosen: AnyCard[] = [];
    for (const id of mustIncludeIds) {
      const f = searchesAll.find((s) => s.id === id);
      if (f && !searchesChosen.find((x) => x.id === f.id)) searchesChosen.push(f);
    }
    const remainingSearches = searchesAll.filter((s) => !searchesChosen.find(x => x.id === s.id));
    const shuffledSearches = shuffle(remainingSearches);
    for (const s of shuffledSearches) {
      if (searchesChosen.length >= 8) break;
      searchesChosen.push(s);
    }
    chosen.push(...searchesChosen.slice(0,8));

    // 4) Tricks: exactly 25 (random selection but favor higher-point ones by weighting)
    const tricksAll = ALL_CARDS.filter((c) => c.type === 'trick');
    // weighted shuffle: replicate higher-point tricks slightly more
    const weightPool: AnyCard[] = [];
    for (const t of tricksAll) {
      const weight = Math.max(1, (t as any).points ?? 1);
      for (let i=0;i<weight;i++) weightPool.push(t);
    }
    const tricksShuffled = shuffle(weightPool).filter((v, i, a) => a.findIndex(x => x.id === v.id) === i);
    const trickChosen: AnyCard[] = [];
    for (const t of tricksShuffled) {
      if (trickChosen.length >= 25) break;
      if (!chosen.find((x) => x.id === t.id) && !trickChosen.find((x) => x.id === t.id)) trickChosen.push(t);
    }
    // If not enough unique tricks, fill from available tricks
    if (trickChosen.length < 25) {
      const extras = tricksAll.filter(t => !trickChosen.find(x=>x.id===t.id) && !chosen.find(x=>x.id===t.id));
      const sExtras = shuffle(extras);
      for (const e of sExtras) { if (trickChosen.length>=25) break; trickChosen.push(e); }
    }
    chosen.push(...trickChosen);

    // 5) Bail cards: exactly 13 (random selection, aim to include some instants)
    const bailsAll = shuffle(ALL_CARDS.filter((c) => c.type === 'bail'));
    const instantBails = bailsAll.filter((b) => String(b.effect||'').toUpperCase().includes('INSTANT'));
    const bailChosen: AnyCard[] = [];
    // include up to 4 instants if available
    bailChosen.push(...instantBails.slice(0, Math.min(4, instantBails.length)));
    for (const b of bailsAll) {
      if (bailChosen.length >= 13) break;
      if (!bailChosen.find((x) => x.id === b.id)) bailChosen.push(b);
    }
    chosen.push(...bailChosen.slice(0,13));

    // Ensure uniqueness and pad if necessary
    const unique: AnyCard[] = [];
    const seen = new Set<number>();
    for (const c of chosen) {
      if (!seen.has(c.id)) { unique.push(c); seen.add(c.id); }
    }

    let idx = 0;
    const padPool = [...tricksAll.filter((t) => !seen.has(t.id)), ...bailsAll.filter((b) => !seen.has(b.id)), ...searchesAll.filter((s) => !seen.has(s.id))];
    while (unique.length < 60 && padPool.length > 0) {
      const cand = padPool[idx++ % padPool.length];
      if (!seen.has(cand.id)) { unique.push(cand); seen.add(cand.id); }
      if (idx > 1000) break;
    }

    // Ensure at least one UNSEARCHABLE card present
    const hasUnsearchable = unique.some((c) => String(c.effect||'').toUpperCase().includes('UNSEARCHABLE'));
    if (!hasUnsearchable) {
      const un = ALL_CARDS.find((c) => String(c.effect||'').toUpperCase().includes('UNSEARCHABLE'));
      if (un && !seen.has(un.id)) { unique[0] = un; seen.add(un.id); }
    }

    return unique.slice(0, 60);
  } catch (err) {
    console.error('buildPresetAnyByStyle error', err);
    return [] as AnyCard[];
  }
}
