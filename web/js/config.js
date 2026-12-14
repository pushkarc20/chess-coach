// Site settings. Empty values switch the feature off.
export const CONFIG = {
  // Free coach relay (worker/). Set after `npx wrangler deploy` prints the address, e.g.
  // "https://chess-coach-relay.<your-subdomain>.workers.dev"
  RELAY_URL: "https://chess-coach-relay.telegram-capture-pushkar.workers.dev",
  // GoatCounter code for cookie-free counting of visits and button use, e.g. "chesscoach-pushkar"
  GOATCOUNTER_CODE: "chesscoach-pushkar",
  // Who built it (About footer)
  AUTHOR: "Pushkar Choudhary",
  LINKEDIN_URL: "https://www.linkedin.com/in/pushkarchoudhary/",
  GITHUB_URL: "https://github.com/pushkarc20/chess-coach",
};
