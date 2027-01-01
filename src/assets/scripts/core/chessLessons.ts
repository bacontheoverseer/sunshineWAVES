export interface LessonStep {
  fen: string;
  text: string;
  goal?: { from: string; to: string };
  highlight?: string[];
  success?: string;
}

export interface Lesson {
  id: string;
  title: string;
  icon: string;
  blurb: string;
  steps: LessonStep[];
}

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const LESSONS: Lesson[] = [
  {
    id: "board",
    title: "The Board & Pieces",
    icon: "♟",
    blurb: "Meet the board and the army you command.",
    steps: [
      {
        fen: START,
        text: "Chess is played on an 8×8 board of 64 squares. Each player starts with 16 pieces: 1 king, 1 queen, 2 rooks, 2 bishops, 2 knights and 8 pawns. White always moves first.",
      },
      {
        fen: START,
        highlight: ["e4"],
        text: "Columns are called files (a–h) and rows are called ranks (1–8). Every square has a name made from its file and rank — the highlighted square is e4. Notice the bottom-right corner square is always light.",
      },
      {
        fen: START,
        highlight: ["e1", "e8"],
        text: "The kings are the most important pieces. If a king is trapped and can't escape attack, that's checkmate and the game is over. The queen always starts on her own color: white queen on a light square, black queen on a dark square.",
      },
    ],
  },
  {
    id: "pawn",
    title: "The Pawn",
    icon: "♙",
    blurb: "Small but mighty — pawns are the soul of chess.",
    steps: [
      {
        fen: "8/8/8/8/8/8/4P3/8 w - - 0 1",
        text: "Pawns move straight forward one square. From their starting square they may move two squares in a single move. Try it: move the pawn from e2 to e4.",
        goal: { from: "e2", to: "e4" },
        highlight: ["e2"],
        success: "Nice! A pawn can jump two squares on its very first move.",
      },
      {
        fen: "8/8/8/3p4/4P3/8/8/8 w - - 0 1",
        text: "Pawns capture differently: one square diagonally forward. Capture the black pawn on d5 with your pawn on e4.",
        goal: { from: "e4", to: "d5" },
        highlight: ["d5"],
        success: "Exactly! Pawns move forward but capture diagonally.",
      },
      {
        fen: "8/4P3/8/8/8/8/8/8 w - - 0 1",
        text: "When a pawn reaches the far end of the board it promotes — it becomes any piece you like (usually a queen!). Push the pawn from e7 to e8.",
        goal: { from: "e7", to: "e8" },
        highlight: ["e8"],
        success: "Promotion! Your pawn became a powerful queen.",
      },
    ],
  },
  {
    id: "rook",
    title: "The Rook",
    icon: "♖",
    blurb: "Straight lines, as far as you can go.",
    steps: [
      {
        fen: "8/8/8/8/3R4/8/8/8 w - - 0 1",
        text: "Rooks move any number of squares in a straight line — up, down, left or right. Slide the rook from d4 all the way to d8.",
        goal: { from: "d4", to: "d8" },
        highlight: ["d8"],
        success: "Rooks love open files and ranks.",
      },
      {
        fen: "8/8/8/3p4/8/8/8/3R4 w - - 0 1",
        text: "Rooks capture by landing on an enemy piece. They can't jump over pieces. Capture the pawn on d5.",
        goal: { from: "d1", to: "d5" },
        highlight: ["d5"],
        success: "Captured! Rooks are worth about 5 pawns.",
      },
    ],
  },
  {
    id: "bishop",
    title: "The Bishop",
    icon: "♗",
    blurb: "Diagonal sniper that never changes color.",
    steps: [
      {
        fen: "8/8/8/8/3B4/8/8/8 w - - 0 1",
        text: "Bishops move any number of squares diagonally. Because of this, a bishop always stays on the same color squares it started on. Move the bishop from d4 to g7.",
        goal: { from: "d4", to: "g7" },
        highlight: ["g7"],
        success: "Great! Each side has one light-squared and one dark-squared bishop.",
      },
      {
        fen: "8/8/5p2/8/8/2B5/8/8 w - - 0 1",
        text: "Capture the black pawn on f6 with your bishop.",
        goal: { from: "c3", to: "f6" },
        highlight: ["f6"],
        success: "Bishops are worth about 3 pawns.",
      },
    ],
  },
  {
    id: "knight",
    title: "The Knight",
    icon: "♘",
    blurb: "The only piece that can jump.",
    steps: [
      {
        fen: "8/8/8/8/4N3/8/8/8 w - - 0 1",
        text: "Knights move in an 'L' shape: two squares in one direction and then one square sideways. Move the knight from e4 to f6.",
        goal: { from: "e4", to: "f6" },
        highlight: ["f6"],
        success: "That's the L-shape! Knights are worth about 3 pawns.",
      },
      {
        fen: "8/8/8/8/8/8/PPPPPPPP/1N6 w - - 0 1",
        text: "Knights are the only pieces that can jump over other pieces. Hop the knight from b1 over the pawns to c3.",
        goal: { from: "b1", to: "c3" },
        highlight: ["c3"],
        success: "Knights can develop before your pawns move — handy in the opening!",
      },
    ],
  },
  {
    id: "queen",
    title: "The Queen",
    icon: "♕",
    blurb: "The strongest piece on the board.",
    steps: [
      {
        fen: "8/8/8/8/3Q4/8/8/8 w - - 0 1",
        text: "The queen combines the powers of a rook and a bishop: any number of squares in a straight line or diagonal. Move the queen from d4 to a7.",
        goal: { from: "d4", to: "a7" },
        highlight: ["a7"],
        success: "Queens are worth about 9 pawns — protect yours!",
      },
    ],
  },
  {
    id: "king",
    title: "The King",
    icon: "♔",
    blurb: "Slow but priceless.",
    steps: [
      {
        fen: "8/8/8/8/4K3/8/8/8 w - - 0 1",
        text: "The king moves just one square in any direction. He can never move into a square attacked by an enemy piece. Step the king from e4 to e5.",
        goal: { from: "e4", to: "e5" },
        highlight: ["e5"],
        success: "The king is priceless — you can never capture him, only checkmate him.",
      },
    ],
  },
  {
    id: "check",
    title: "Check & Checkmate",
    icon: "♚",
    blurb: "How games are actually won.",
    steps: [
      {
        fen: "4k3/8/8/8/8/8/8/R5K1 w - - 0 1",
        text: "When a king is attacked, it's in check. The player must immediately get out of check. Give check by moving your rook from a1 to a8!",
        goal: { from: "a1", to: "a8" },
        highlight: ["a8"],
        success: "Check! The black king is under attack and must respond.",
      },
      {
        fen: "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1",
        text: "If a king is in check and has no way to escape, that is checkmate — the game ends. The black king is boxed in by its own pawns. Deliver checkmate with Ra8#.",
        goal: { from: "a1", to: "a8" },
        highlight: ["a8"],
        success: "Checkmate! This is the famous 'back-rank mate'.",
      },
    ],
  },
  {
    id: "special",
    title: "Special Moves",
    icon: "✨",
    blurb: "Castling, en passant and more.",
    steps: [
      {
        fen: "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1",
        text: "Castling protects your king and activates a rook in one move. Move the king two squares toward a rook (e1 to g1) and the rook hops over to the other side. You can't castle through check or after moving the king or that rook.",
        goal: { from: "e1", to: "g1" },
        highlight: ["g1"],
        success: "Castled! King safe, rook developed.",
      },
      {
        fen: "8/8/8/3pP3/8/8/8/8 w - d6 0 1",
        text: "En passant: if an enemy pawn jumps two squares and lands right beside your pawn, you may capture it as if it had moved only one square — but only immediately. Black just played d7–d5. Capture it en passant: e5 takes d6.",
        goal: { from: "e5", to: "d6" },
        highlight: ["d6"],
        success: "That's en passant — French for 'in passing'.",
      },
    ],
  },
  {
    id: "tactics",
    title: "Tactics & Opening Tips",
    icon: "🎯",
    blurb: "Forks and the golden rules of the opening.",
    steps: [
      {
        fen: "r3k3/8/4N3/8/8/8/8/4K3 w - - 0 1",
        text: "A fork attacks two pieces at once. Knights are great at it. Find the move that attacks both the king and the rook: Nc7+!",
        goal: { from: "e6", to: "c7" },
        highlight: ["c7"],
        success: "Fork! Black must save the king and White wins the rook.",
      },
      {
        fen: START,
        highlight: ["e4", "d4", "e5", "d5"],
        text: "Opening tips: 1) Control the center with pawns (e4/d4). 2) Develop knights and bishops early. 3) Castle to protect your king. 4) Don't move the same piece twice without a reason. 5) Don't bring your queen out too early.",
      },
      {
        fen: START,
        text: "That's the basics! Now put it into practice — play a bot from Play Bots, and track your progress in Stats. Good luck!",
      },
    ],
  },
];
