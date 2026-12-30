// Brings GitHub's messages to this computer:  npm run github
//
// GitHub can only send to a public address. While Forge runs on your computer, that
// is a channel at smee.io. This program listens there and hands every message to the
// gateway. A real server has its own public address and does not need this.

import { SmeeClient } from "smee-client";

try {
  process.loadEnvFile("../deploy/.env");
} catch {
  // The variable may also be set in another way.
}
const source = process.env.GITHUB_WEBHOOK_URL;
if (!source) {
  console.error("GitHub is not connected yet. In tracker/, run:  go run ./cmd/github-setup");
  process.exit(1);
}
const gateway = process.env.GATEWAY_URL ?? `http://127.0.0.1:${process.env.GATEWAY_PORT ?? 8080}`;
const target = `${gateway}/webhooks/github`;
await new SmeeClient({ source, target }).start();
console.log("Leave this open. Messages that arrive while it is closed are not repeated.");
