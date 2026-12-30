// Everything about the database of Chat.

import { readdir, readFile } from "node:fs/promises";

import { Pool, type PoolClient, type PoolConfig } from "pg";

export type RoomKind = "project" | "task" | "direct";

export interface Room {
  id: string;
  kind: RoomKind;
  key: string;
  title: string;
}

export interface RoomSummary extends Room {
  /** Messages from others that this person has not read. Counted up to 100. */
  unread: number;
  /** One of them mentions this person. */
  mentioned: boolean;
  lastAt: Date | null;
}

export interface Message {
  id: number;
  roomId: string;
  authorId: string;
  text: string;
  clientId: string;
  at: Date;
}

export const PAGE = 50;
const MIGRATIONS = new URL("./migrations/", import.meta.url);

const messageColumns = `id::float8 AS id, room_id AS "roomId", author_id AS "authorId", text,
                        client_id AS "clientId", created_at AS at`;

export class Store {
  #pool: Pool;

  private constructor(pool: Pool) {
    this.#pool = pool;
  }

  static async open(config: PoolConfig): Promise<Store> {
    const pool = new Pool(config);
    pool.on("error", () => {}); // an idle connection broke. The pool makes a new one.
    const store = new Store(pool);
    await store.#migrate();
    return store;
  }

  close = (): Promise<void> => this.#pool.end();

  /** Finds the room or makes it. The title is refreshed if we know a newer one. */
  async room(kind: RoomKind, key: string, title = ""): Promise<Room> {
    const { rows } = await this.#pool.query<Room>(
      `INSERT INTO rooms AS old (kind, key, title) VALUES ($1, $2, $3)
       ON CONFLICT (kind, key) DO UPDATE SET title = COALESCE(NULLIF(excluded.title, ''), old.title)
       RETURNING id, kind, key, title`,
      [kind, key, title],
    );
    return rows[0]!;
  }

  async roomById(id: string): Promise<Room | undefined> {
    const { rows } = await this.#pool.query<Room>("SELECT id, kind, key, title FROM rooms WHERE id = $1", [id]);
    return rows[0];
  }

  /** The rooms of these projects, the tasks that the person follows, and their direct
   *  conversations. The newest message comes first. */
  async roomsOf(memberId: string, projects: string[]): Promise<RoomSummary[]> {
    const { rows } = await this.#pool.query<RoomSummary>(
      `SELECT r.id, r.kind, r.key, r.title, last.at AS "lastAt",
              COALESCE(new.count, 0)::int AS unread, COALESCE(new.mentioned, false) AS mentioned
       FROM rooms r
       LEFT JOIN read_marks mark ON mark.room_id = r.id AND mark.member_id = $1
       LEFT JOIN LATERAL (
           SELECT created_at AS at FROM messages WHERE room_id = r.id ORDER BY id DESC LIMIT 1
       ) last ON true
       LEFT JOIN LATERAL (
           SELECT count(*) AS count, bool_or(mentioned) AS mentioned
           FROM (SELECT EXISTS (SELECT FROM mentions n WHERE n.message_id = m.id AND n.member_id = $1) AS mentioned
                 FROM messages m
                 WHERE m.room_id = r.id AND m.id > COALESCE(mark.last_read_id, 0) AND m.author_id <> $1
                 ORDER BY m.id DESC LIMIT 100) unread
       ) new ON true
       WHERE (r.kind = 'project' AND r.key = ANY ($2))
          OR (r.kind = 'task' AND mark.member_id IS NOT NULL AND split_part(r.key, '-', 1) = ANY ($2)
              AND last.at IS NOT NULL)
          OR (r.kind = 'direct' AND $1::text = ANY (string_to_array(r.key, ':')) AND last.at IS NOT NULL)
       ORDER BY last.at DESC NULLS LAST, r.key`,
      [memberId, projects],
    );
    return rows;
  }

  /** One page, the oldest first. It ends before the given message. */
  async messages(roomId: string, before?: number): Promise<{ messages: Message[]; more: boolean }> {
    const { rows } = await this.#pool.query<Message>(
      `SELECT ${messageColumns} FROM messages
       WHERE room_id = $1 AND ($2::bigint IS NULL OR id < $2)
       ORDER BY messages.id DESC LIMIT ${PAGE + 1}`,
      [roomId, before ?? null],
    );
    return { messages: rows.slice(0, PAGE).reverse(), more: rows.length > PAGE };
  }

  async lastRead(roomId: string, memberId: string): Promise<number> {
    const { rows } = await this.#pool.query<{ id: number }>(
      "SELECT last_read_id::float8 AS id FROM read_marks WHERE room_id = $1 AND member_id = $2",
      [roomId, memberId],
    );
    return rows[0]?.id ?? 0;
  }

  /** Saves a message. Returns isNew = false if the browser sent the same one before. */
  async addMessage(message: {
    roomId: string;
    authorId: string;
    text: string;
    clientId: string;
    mentions: string[];
    /** They follow the room from now on, so they see that something is unread. */
    followers: string[];
  }): Promise<{ message: Message; isNew: boolean }> {
    const { roomId, authorId, text, clientId, mentions, followers } = message;
    return this.#inTransaction(async (client) => {
      // One message after the other in each room, so their numbers are in the right order.
      await client.query("SELECT FROM rooms WHERE id = $1 FOR UPDATE", [roomId]);
      const added = await client.query<Message>(
        `INSERT INTO messages (room_id, author_id, text, client_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (author_id, client_id) DO NOTHING RETURNING ${messageColumns}`,
        [roomId, authorId, text, clientId],
      );
      if (!added.rows[0]) {
        const { rows } = await client.query<Message>(
          `SELECT ${messageColumns} FROM messages WHERE author_id = $1 AND client_id = $2`,
          [authorId, clientId],
        );
        return { message: rows[0]!, isNew: false };
      }
      const saved = added.rows[0];
      await client.query("INSERT INTO mentions (message_id, member_id) SELECT $1, unnest($2::uuid[])", [
        saved.id,
        mentions,
      ]);
      await client.query(
        `INSERT INTO read_marks (room_id, member_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [roomId, [...new Set([...mentions, ...followers])]],
      );
      await setMark(client, roomId, authorId, saved.id); // whoever answers has read the rest
      return { message: saved, isNew: true };
    });
  }

  /** Moves the mark forward, never back. Only looking at a task does not make
   *  someone follow it. */
  async markRead(room: Room, memberId: string, messageId: number): Promise<void> {
    if (room.kind !== "task") return setMark(this.#pool, room.id, memberId, messageId);
    await this.#pool.query(
      `UPDATE read_marks SET last_read_id = GREATEST(last_read_id, $3) WHERE room_id = $1 AND member_id = $2`,
      [room.id, memberId, messageId],
    );
  }

  async followersOf(roomId: string): Promise<Set<string>> {
    const { rows } = await this.#pool.query<{ id: string }>(
      "SELECT member_id AS id FROM read_marks WHERE room_id = $1",
      [roomId],
    );
    return new Set(rows.map((row) => row.id));
  }

  async #inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Runs the files in migrations/ that have not run yet, in order of their names. */
  async #migrate(): Promise<void> {
    const files = (await readdir(MIGRATIONS)).filter((name) => name.endsWith(".sql")).sort();
    await this.#inTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('chat migrations'))");
      await client.query("CREATE TABLE IF NOT EXISTS migrations (name varchar PRIMARY KEY)");
      for (const name of files) {
        const done = await client.query("SELECT FROM migrations WHERE name = $1", [name]);
        if (done.rowCount) continue;
        await client.query(await readFile(new URL(name, MIGRATIONS), "utf8"));
        await client.query("INSERT INTO migrations (name) VALUES ($1)", [name]);
      }
    });
  }
}

async function setMark(db: Pick<Pool, "query">, roomId: string, memberId: string, messageId: number): Promise<void> {
  await db.query(
    `INSERT INTO read_marks AS old (room_id, member_id, last_read_id) VALUES ($1, $2, $3)
     ON CONFLICT (room_id, member_id) DO UPDATE SET last_read_id = GREATEST(old.last_read_id, excluded.last_read_id)`,
    [roomId, memberId, messageId],
  );
}
