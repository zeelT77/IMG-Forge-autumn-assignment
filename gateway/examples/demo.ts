// Uses the gateway the way a browser does. With all services running:
//   npm run demo

const BASE = "http://127.0.0.1:8080/api";

/** A tiny browser: it keeps the login cookie and sends it with every request. */
class Browser {
  cookie = "";

  async send(method: string, path: string, body?: unknown): Promise<any> {
    const response = await fetch(BASE + path, {
      method,
      headers: { cookie: this.cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    const json = await response.json();
    const id = response.headers.get("x-correlation-id");
    console.log(`${response.status} ${method} ${path}   correlation id ${id}`);
    if (json.error) console.log(`    ${json.error.code}: ${json.error.message}`);
    return json;
  }
}

const ravi = new Browser();
await ravi.send("GET", "/projects"); // refused: not logged in
await ravi.send("POST", "/login", { email: "ravi@example.com", password: "forge-dev" });
const { member } = await ravi.send("GET", "/me");
console.log(`    hello ${member.name}`);

const { members } = await ravi.send("GET", "/projects/CHK/members");
const developer = members.find((m: any) => m.roles.includes("developer"));

const { task } = await ravi.send("POST", "/projects/CHK/tasks", {
  title: "Show the board",
  acceptanceCriteria: "- One column for each state",
  priority: "high",
});
console.log(`    created ${task.key}, version ${task.version}`);

const path = `/tasks/${task.key}`;
await ravi.send("POST", `${path}/handoff`, {
  expectedVersion: task.version,
  assigneeId: developer.id,
  note: "Start with the columns",
});
// The handoff made version 2, so a change based on version 1 is refused.
await ravi.send("PATCH", path, { expectedVersion: task.version, priority: "low" });

const details = await ravi.send("GET", path);
console.log(`    ${details.task.key} is assigned to ${details.task.assignee.name}`);
for (const line of details.timeline) {
  console.log(`    ${line.type} by ${line.actor.name}${line.to ? ` to ${line.to.name}` : ""}`);
}
