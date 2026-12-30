// Who may see which conversation? Tracker knows who is in a project. Chat asks it,
// and remembers the answer for a short time.

import type { Caller } from "./auth.ts";
import { ProjectStatus } from "../gen/forge/tracker/v1/project_pb.js";
import { asCaller, isDown, type Services } from "./services.ts";
import type { Room } from "./store.ts";

const FRESH_FOR = 30_000;

export interface Project {
  name: string;
  archived: boolean;
}
type Projects = Map<string, Project>;

export class Access {
  #tracker: Services["tracker"];
  #known = new Map<string, { projects: Projects; at: number }>();

  constructor(tracker: Services["tracker"]) {
    this.#tracker = tracker;
  }

  /** The caller's projects. If Tracker is down, the last answer still counts. */
  async projects(caller: Caller, correlationId: string): Promise<Projects> {
    const known = this.#known.get(caller.memberId);
    if (known && Date.now() - known.at < FRESH_FOR) return known.projects;
    try {
      const response = await this.#tracker.listProjects({}, asCaller(caller, correlationId));
      const projects: Projects = new Map(
        response.projects.map((p) => [p.key, { name: p.name, archived: p.status === ProjectStatus.ARCHIVED }]),
      );
      this.#known.set(caller.memberId, { projects, at: Date.now() });
      return projects;
    } catch (error) {
      if (known && isDown(error)) return known.projects;
      throw error;
    }
  }

  /** The members of a direct conversation come from its key, everything else from Tracker. */
  async maySee(caller: Caller, room: Pick<Room, "kind" | "key">, correlationId: string): Promise<boolean> {
    if (room.kind === "direct") return membersOf(room.key).includes(caller.memberId);
    return (await this.projects(caller, correlationId)).has(projectOf(room.key));
  }
}

/** CHK-142 belongs to CHK, and so does CHK itself. */
export const projectOf = (key: string): string => key.split("-", 1)[0]!;

export const directKey = (a: string, b: string): string => [a, b].sort().join(":");
export const membersOf = (key: string): string[] => key.split(":");
