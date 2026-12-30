// Sample messages for local development:  npm run seed
// Start Identity and Tracker first, and make their sample data. Safe to run more
// than once: each message has a fixed ID.

import { directKey } from "../src/access.ts";
import { databaseConfig } from "../src/config.ts";
import { connectServices } from "../src/services.ts";
import { type Room, Store } from "../src/store.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [asha, ravi, meera] = [id(1), id(2), id(3)];

const { identity, tracker } = connectServices();
const { session } = await identity.loginEmail({ email: "ravi@example.com", password: "forge-dev" });
const asRavi = { headers: { authorization: `Bearer ${session!.accessToken}` } };
const project = (await tracker.listProjects({}, asRavi)).projects.find((p) => p.key === "CHK");
if (!project) throw new Error("there is no project CHK. In tracker/, run:  go run ./cmd/demo");
const task = (await tracker.listTasks({ projectKey: "CHK" }, asRavi)).tasks.at(-1);

const store = await Store.open(databaseConfig());
let count = 0;
async function say(room: Room, authorId: string, text: string, mentions: string[] = []): Promise<void> {
  count += 1;
  await store.addMessage({ roomId: room.id, authorId, text, mentions, followers: [ravi, meera], clientId: id(900 + count) });
}

const everyone = await store.room("project", "CHK", project.name);
await say(everyone, asha, "Welcome to the Chakra room! Questions that everybody should see go here.");
await say(everyone, ravi, "The demo is on 5 January. Please keep your tasks up to date until then.");
await say(everyone, meera, "Will do. Who looks at pull requests this week?");
await say(everyone, ravi, "I do. @Meera, just move the task to In review and I'll see it.", [meera]);

if (task) {
  const thread = await store.room("task", task.key, task.title);
  await say(thread, meera, "Should the choice also be saved on the server, or only in the browser?");
  await say(thread, ravi, "Only in the browser for now. That is enough for the acceptance criteria.");
}

const direct = await store.room("direct", directKey(ravi, meera));
await say(direct, ravi, "Hi Meera, how is your first week going?");
await say(direct, meera, "Good! I understand the Tracker code now. The chat is next.");

await store.close();
console.log(`${count} sample messages are ready`);
