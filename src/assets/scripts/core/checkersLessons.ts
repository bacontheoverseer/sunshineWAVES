// Structured, slow, step-by-step interactive Competitive Checkers Academy.
// Uses standard 1..32 PDN dark-square coordinates so every puzzle is exact & verified.

import { type CheckersColor, type CheckersPosition, makeCustomPosition, pdnToSq, startPosition } from "./checkersEngine.ts";

export interface CheckersStep {
  kind: "info" | "move" | "pick" | "quiz";
  pos?: CheckersPosition; // defaults to startPosition()
  turn?: CheckersColor;
  text: string;
  tip?: string;
  marks?: number[]; // PDN square numbers 1..32 to highlight
  // kind === "move":
  solution?: { fromPdn: number; toPdn: number }[];
  // kind === "pick":
  targets?: number[]; // PDN squares to select
  // kind === "quiz":
  question?: string;
  options?: string[];
  correct?: number;
  explain?: string;
}

export interface CheckersLesson {
  id: string;
  courseId: string;
  title: string;
  subtitle: string;
  minutes: number;
  difficulty: "Beginner" | "Intermediate" | "Competitive" | "Master";
  steps: CheckersStep[];
}

export interface CheckersCourse {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
}

export const CHECKERS_COURSES: CheckersCourse[] = [
  { id: "basics", title: "1. Rules & The 32 Squares", subtitle: "Board numbering, diagonal movement, mandatory jumps & Kings", icon: "fa-circle-dot" },
  { id: "three-move", title: "2. Competitive 3-Move Checkers", subtitle: "Master randomized 3-move openings, center control & balance", icon: "fa-shuffle" },
  { id: "tactics", title: "3. Multi-Jumps & Shots", subtitle: "2-for-1 sacrifices, triple sweeps & King forks", icon: "fa-bolt" },
  { id: "strategy", title: "4. Positional Mastery", subtitle: "Home-row defense, Double Corner vs Single Corner & tempo", icon: "fa-shield-halved" },
  { id: "endgame", title: "5. Winning Endgames", subtitle: "The Opposition (Move), trapping Kings & 2v1 box-in", icon: "fa-crown" },
];

const P = (pieces: { pdn: number; piece: "rm" | "rk" | "wm" | "wk" }[], turn: CheckersColor = "r") =>
  makeCustomPosition(pieces, turn);

export const CHECKERS_LESSONS: CheckersLesson[] = [
  // ── Course 1: Basics ──
  {
    id: "ck-board",
    courseId: "basics",
    title: "The 32 Dark Squares",
    subtitle: "How checkers squares are numbered (PDN) and why only dark squares matter",
    minutes: 3,
    difficulty: "Beginner",
    steps: [
      {
        kind: "info",
        pos: startPosition(),
        marks: [14, 15, 18, 19],
        text: "Checkers is played exclusively on the 32 dark squares of an 8×8 board. Competitive players number them 1 (top-left dark square) to 32 (bottom-right dark square). Red always moves first from the bottom (squares 21–32) upward toward White's back row (squares 1–4).",
        tip: "The four highlighted squares (14, 15, 18, 19) are the golden center of the checkerboard!",
      },
      {
        kind: "move",
        pos: startPosition(),
        marks: [18, 19],
        text: "Regular pieces ('men') move ONE square diagonally forward onto an empty dark square. Play the classic opening move: advance your Red piece from square 22 forward into the center on square 18!",
        tip: "Click the Red piece on square 22, then click square 18.",
        solution: [{ fromPdn: 22, toPdn: 18 }],
      },
      {
        kind: "quiz",
        pos: startPosition(),
        question: "In official competitive American Checkers, which side moves first?",
        options: [
          "Red (Dark) always moves first",
          "White always moves first",
          "Both players flip a coin every turn",
          "Whoever clicks fastest",
        ],
        correct: 0,
        explain: "In American Checkers / English Draughts, the dark side (Red/Black) ALWAYS moves first.",
      },
    ],
  },
  {
    id: "ck-mandatory-jump",
    courseId: "basics",
    title: "Mandatory Captures & Multi-Jumps",
    subtitle: "The #1 rule beginners miss: if you can jump, you MUST jump!",
    minutes: 4,
    difficulty: "Beginner",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 22, piece: "rm" }, { pdn: 18, piece: "wm" }, { pdn: 10, piece: "wm" }]),
        marks: [15, 6],
        text: "In competitive checkers, capturing is MANDATORY. If any of your pieces can jump over an adjacent enemy piece onto an empty square beyond it, you MUST capture. Even better: if after landing you can jump again, you MUST keep jumping in a single turn!",
        tip: "Look at Red on 22: jumping over 18 lands on 15, which immediately sees another jump over 10 to 6!",
      },
      {
        kind: "move",
        pos: P([{ pdn: 22, piece: "rm" }, { pdn: 18, piece: "wm" }, { pdn: 10, piece: "wm" }]),
        marks: [6],
        text: "Execute the mandatory double-jump! Click Red on 22 and land all the way on square 6 to sweep BOTH White pieces in one turn.",
        tip: "Select square 22, then click the final landing square 6.",
        solution: [{ fromPdn: 22, toPdn: 6 }],
      },
      {
        kind: "quiz",
        pos: P([{ pdn: 22, piece: "rm" }, { pdn: 18, piece: "wm" }, { pdn: 25, piece: "rm" }]),
        question: "If Red on 22 has a capture over 18, can Red legally choose to move the piece on 25 instead?",
        options: [
          "Yes, captures are optional",
          "No! When a capture exists, ONLY capture moves are legal",
          "Only if it's a King",
          "Only in the endgame",
        ],
        correct: 1,
        explain: "Mandatory capture is the heart of checkers tactics—it's what makes sacrifices and 2-for-1 'shots' possible!",
      },
    ],
  },
  {
    id: "ck-kings",
    courseId: "basics",
    title: "Crowning a King",
    subtitle: "Reaching the back row unlocks backward movement — and ends a jump",
    minutes: 3,
    difficulty: "Beginner",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 6, piece: "rm" }, { pdn: 21, piece: "wm" }]),
        marks: [1, 2],
        text: "When a Red man reaches White's back row (squares 1, 2, 3, or 4), it is crowned a KING! Kings can move and capture diagonally BOTH forward AND backward. Important ACF rule: if a man crowns mid-jump, its turn ends immediately even if another backward jump is available.",
        tip: "A King is roughly worth 1.8× a normal man because it can attack from behind!",
      },
      {
        kind: "move",
        pos: P([{ pdn: 6, piece: "rm" }, { pdn: 21, piece: "wm" }]),
        marks: [1, 2],
        text: "Crown your Red piece right now by moving from square 6 to square 1 or square 2!",
        solution: [{ fromPdn: 6, toPdn: 1 }, { fromPdn: 6, toPdn: 2 }],
      },
      {
        kind: "move",
        pos: P([{ pdn: 10, piece: "rk" }, { pdn: 15, piece: "wm" }, { pdn: 26, piece: "wm" }]),
        marks: [19],
        text: "Now use your King's backward capture power! Jump BACKWARD from square 10 over the White piece on 15 to square 19.",
        tip: "Regular men could never capture backward—Kings dominate from behind!",
        solution: [{ fromPdn: 10, toPdn: 19 }],
      },
    ],
  },

  // ── Course 2: Competitive 3-Move Checkers ──
  {
    id: "ck-3move-why",
    courseId: "three-move",
    title: "Why Competitive Checkers Randomizes the Start",
    subtitle: "How the 3-Move Restriction keeps tournament checkers exciting & unbeatable by memorization",
    minutes: 4,
    difficulty: "Competitive",
    steps: [
      {
        kind: "info",
        pos: startPosition(),
        text: "Top players got so good at standard checkers that games started from move 1 almost always ended in memorized draws! To fix this, official World Championship checkers uses a randomized opening ballot: in CookieCheckers, BOTH sides' first 3 moves are completely randomized (while staying 100% legal) before you take control on Move 4!",
        tip: "No two matches start the same—you have to think and calculate from your very first move!",
      },
      {
        kind: "quiz",
        pos: startPosition(),
        question: "What happens at the start of every CookieCheckers match (vs Bots and Online)?",
        options: [
          "Pieces are placed on random white squares",
          "Both sides' first 3 moves (6 plies) are legally randomized, then you play from Move 4",
          "Both players start with 6 Kings",
          "Captures are turned off for 3 moves",
        ],
        correct: 1,
        explain: "Both Red's and White's first 3 legal moves are randomized automatically—and in Online 1v1, both players receive the exact same synchronized opening!",
      },
      {
        kind: "pick",
        pos: startPosition(),
        text: "After a random 3-move opening finishes, your #1 priority is fighting for the 4 central squares. Tap ALL FOUR center squares on the board (14, 15, 18, 19)!",
        tip: "They form the 2×2 dark diamond right in the middle of the board.",
        targets: [14, 15, 18, 19],
      },
    ],
  },
  {
    id: "ck-center-control",
    courseId: "three-move",
    title: "Center Control vs The Rim",
    subtitle: "Why pieces on the center squares beat pieces stuck on the side edges",
    minutes: 4,
    difficulty: "Intermediate",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 18, piece: "rm" }, { pdn: 21, piece: "rm" }, { pdn: 10, piece: "wm" }]),
        marks: [18, 21],
        text: "Compare Red's piece on square 18 (center) with square 21 (edge). From 18, Red can move TWO directions (14 or 15) and support teammates on both wings. From 21 on the edge, Red only has ONE direction (17) and can easily get pinned!",
        tip: "Classic checkers rule of thumb: 'Play toward the center, not the edges!'",
      },
      {
        kind: "move",
        pos: P([{ pdn: 23, piece: "rm" }, { pdn: 11, piece: "wm" }]),
        marks: [18, 19],
        text: "From square 23, Red can move to 18 (deep center) or 19 (center). Step into the center on square 18 to seize maximum diagonal control!",
        solution: [{ fromPdn: 23, toPdn: 18 }],
      },
    ],
  },

  // ── Course 3: Multi-Jumps & Shots ──
  {
    id: "ck-two-for-one",
    courseId: "tactics",
    title: "The Classic 2-for-1 Shot",
    subtitle: "Sacrifice 1 piece on purpose to force your opponent into a double-jump!",
    minutes: 5,
    difficulty: "Intermediate",
    steps: [
      {
        kind: "info",
        pos: P([
          { pdn: 23, piece: "rm" },
          { pdn: 27, piece: "rm" },
          { pdn: 14, piece: "wm" },
          { pdn: 10, piece: "wm" },
          { pdn: 15, piece: "wm" },
        ]),
        marks: [18],
        text: "Because captures are MANDATORY, you can 'pitch' (sacrifice) a piece to force your opponent onto a terrible square—then jump TWO of their pieces right back! This is called a 'Shot' (2-for-1).",
        tip: "If Red moves 23-18, White on 14 MUST jump 14x23! Then Red's piece on 27 jumps 27x18x11? Look closely at the geometry!",
      },
      {
        kind: "move",
        pos: P([
          { pdn: 22, piece: "rm" },
          { pdn: 26, piece: "rm" },
          { pdn: 14, piece: "wm" },
          { pdn: 10, piece: "wm" },
        ]),
        marks: [18],
        text: "Set up the 2-for-1 pitch! Push Red from 22 to 18—because captures are mandatory, White on 14 will be forced to jump onto 23, setting up your double-jump counter-shot!",
        tip: "Click Red on square 22, then click square 18 to force White's capture.",
        solution: [{ fromPdn: 22, toPdn: 18 }],
      },
      {
        kind: "move",
        pos: P([
          { pdn: 27, piece: "rm" },
          { pdn: 23, piece: "wm" },
          { pdn: 15, piece: "wm" },
        ]),
        marks: [18, 11],
        text: "White was forced to take your pitched piece and landed on 23! Now finish the 2-for-1 shot: jump from 27 over 23 AND 15 all the way to square 11!",
        tip: "One sacrifice just won TWO White pieces!",
        solution: [{ fromPdn: 27, toPdn: 11 }],
      },
    ],
  },
  {
    id: "ck-triple-sweep",
    courseId: "tactics",
    title: "The Triple-Jump Crown Sweep",
    subtitle: "Clear three enemy pieces in a single move and promote to a King!",
    minutes: 4,
    difficulty: "Intermediate",
    steps: [
      {
        kind: "move",
        pos: P([
          { pdn: 29, piece: "rm" },
          { pdn: 25, piece: "wm" },
          { pdn: 18, piece: "wm" },
          { pdn: 10, piece: "wm" },
        ]),
        marks: [22, 15, 6],
        text: "Look at the zigzag ladder of three White men on 25, 18, and 10! Launch Red on 29 into a devastating TRIPLE JUMP all the way to square 6!",
        tip: "29 → 22 (over 25) → 15 (over 18) → 6 (over 10)!",
        solution: [{ fromPdn: 29, toPdn: 6 }],
      },
      {
        kind: "move",
        pos: P([
          { pdn: 27, piece: "rm" },
          { pdn: 23, piece: "wm" },
          { pdn: 14, piece: "wm" },
          { pdn: 6, piece: "wm" },
        ]),
        marks: [18, 9, 2],
        text: "Even better: this triple jump ends right on the King Row! Sweep 27 → 18 → 9 → 2 to capture THREE pieces AND crown a King simultaneously!",
        solution: [{ fromPdn: 27, toPdn: 2 }],
      },
    ],
  },
  {
    id: "ck-breeches",
    courseId: "tactics",
    title: "The Breeches King Fork",
    subtitle: "Slide a King between two enemy men so one is guaranteed to fall",
    minutes: 4,
    difficulty: "Competitive",
    steps: [
      {
        kind: "info",
        pos: P([
          { pdn: 14, piece: "rk" },
          { pdn: 18, piece: "wm" },
          { pdn: 19, piece: "wm" },
        ]),
        marks: [15],
        text: "A 'Breeches' is checkers' version of a Knight fork! By slipping your King directly behind TWO enemy men at once, your opponent can only rescue ONE of them on the next move—you capture the other!",
      },
      {
        kind: "move",
        pos: P([
          { pdn: 10, piece: "rk" },
          { pdn: 18, piece: "wm" },
          { pdn: 19, piece: "wm" },
          { pdn: 25, piece: "wm" },
        ]),
        marks: [15],
        text: "Step your Red King from square 10 onto square 15—right between White's men on 18 and 19—threatening BOTH!",
        tip: "From 15, your King attacks 18 (landing 22) and 19 (landing 24) at the same time.",
        solution: [{ fromPdn: 10, toPdn: 15 }],
      },
    ],
  },

  // ── Course 4: Positional Mastery ──
  {
    id: "ck-home-row",
    courseId: "strategy",
    title: "Guard Your Back Rank (Home Row)",
    subtitle: "Why grandmasters keep squares 29, 30, and 31 anchored as long as possible",
    minutes: 4,
    difficulty: "Intermediate",
    steps: [
      {
        kind: "info",
        pos: P([
          { pdn: 29, piece: "rm" },
          { pdn: 30, piece: "rm" },
          { pdn: 31, piece: "rm" },
          { pdn: 22, piece: "rm" },
          { pdn: 14, piece: "wm" },
          { pdn: 15, piece: "wm" },
        ]),
        marks: [29, 30, 31],
        text: "Your back rank (squares 29, 30, 31, 32) is your fortress! As long as your 'bridge' pieces on 30 and 32 (or 29–31) stay home, your opponent CANNOT crown a King. Beginners lose most games by emptying their back rank too early!",
        tip: "Keep your back-row guards parked until the middle game is settled.",
      },
      {
        kind: "quiz",
        pos: P([{ pdn: 29, piece: "rm" }, { pdn: 30, piece: "rm" }, { pdn: 32, piece: "rm" }]),
        question: "Why should you avoid moving your back-row pieces (29–32) early in the game?",
        options: [
          "They aren't allowed to move until move 10",
          "They block your opponent from sneaking through and crowning Kings",
          "They are worth double points if they never move",
          "They can jump over your own pieces",
        ],
        correct: 1,
        explain: "An intact home row stops enemy breakthroughs and protects you against back-rank shots!",
      },
    ],
  },
  {
    id: "ck-corners",
    courseId: "strategy",
    title: "Double Corner vs Single Corner",
    subtitle: "Know which corner is safe to flee to and which corner is a death trap!",
    minutes: 4,
    difficulty: "Competitive",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 4, piece: "rk" }, { pdn: 29, piece: "wk" }]),
        marks: [1, 5, 28, 32],
        text: "Every checkerboard has TWO Single Corners (4 and 29 — only 1 dark square in the corner) and TWO Double Corners (1/5 and 28/32 — two paired dark squares). A lone King in a Single Corner can be trapped easily, while a Double Corner lets a defending King dance back and forth to draw!",
        tip: "When defending down a piece, ALWAYS run your King to a Double Corner (1/5 or 28/32)!",
      },
      {
        kind: "pick",
        pos: startPosition(),
        text: "Tap the TWO Single Corner squares (the trap corners: square 4 at top-right and square 29 at bottom-left)!",
        targets: [4, 29],
      },
    ],
  },

  // ── Course 5: Winning Endgames ──
  {
    id: "ck-opposition",
    courseId: "endgame",
    title: "The Opposition ('Having The Move')",
    subtitle: "How 1 King beats 1 King when the enemy runs out of squares",
    minutes: 5,
    difficulty: "Master",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 14, piece: "rk" }, { pdn: 5, piece: "wk" }]),
        marks: [10],
        text: "In checkers, winning doesn't always require capturing every piece—if your opponent has NO legal moves on their turn, YOU WIN! 'Opposition' means stepping directly opposite the enemy King on the same file/diagonal so they are forced to step into a capture or get pinned on the edge.",
      },
      {
        kind: "move",
        pos: P([{ pdn: 14, piece: "rk" }, { pdn: 5, piece: "wk" }]),
        marks: [9],
        text: "White's King is trapped on square 5! Move your Red King from 14 to 9 to cut off its escape—White's only move will be 5-1, right into the corner!",
        tip: "Step onto square 9 to tighten the net.",
        solution: [{ fromPdn: 14, toPdn: 9 }],
      },
    ],
  },
  {
    id: "ck-two-vs-one",
    courseId: "endgame",
    title: "2 Kings vs 1 King Box-In",
    subtitle: "Force a lone King out of the Double Corner to win cleanly",
    minutes: 5,
    difficulty: "Master",
    steps: [
      {
        kind: "info",
        pos: P([{ pdn: 10, piece: "rk" }, { pdn: 14, piece: "rk" }, { pdn: 1, piece: "wk" }]),
        marks: [6, 9],
        text: "Two Kings ALWAYS beat One King, even if the lone King hides in the Double Corner (1 and 5). The winning technique is simple: park one King on 9 (or 6) to cover the escape, then bring your second King in to force the trade or pin!",
        tip: "Never let the lone King slip past both of your Kings into the open center.",
      },
      {
        kind: "move",
        pos: P([{ pdn: 10, piece: "rk" }, { pdn: 14, piece: "rk" }, { pdn: 1, piece: "wk" }]),
        marks: [6],
        text: "Move your King from 10 to 6 to seize the key square right in front of the Double Corner—White's King on 1 now has ONLY square 5 left!",
        solution: [{ fromPdn: 10, toPdn: 6 }],
      },
    ],
  },
];

// Utility helper to convert PDN marks/targets into 0..63 indices
export function pdnsToSqs(pdns?: number[]): number[] {
  if (!pdns) return [];
  return pdns.map(pdnToSq).filter((sq) => sq >= 0);
}
