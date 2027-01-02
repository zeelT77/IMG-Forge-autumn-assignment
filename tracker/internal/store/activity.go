package store

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Change describes one thing that happened to a task, for its timeline.
type Change struct {
	Type string
	Data map[string]string
	Link string // may be empty
	// Who should get a notification about it.
	Notify []Notice
}

// Notice asks for a notification. The person who made the change never gets one.
type Notice struct {
	MemberID uuid.UUID
	Type     string
	Text     string
}

// Activity is one saved line of a timeline.
type Activity struct {
	ID         uuid.UUID
	Type       string
	Actor      *Person
	Data       map[string]string
	FromPerson *Person // handoffs only
	ToPerson   *Person // handoffs only
	LinkURL    *string
	CreatedAt  time.Time
}

// Comment is one comment on a task.
type Comment struct {
	ID         uuid.UUID
	Author     Person
	Body       string
	Visibility string
	Mentions   []Person
	CreatedAt  time.Time
}

// addActivity is called inside the transaction that makes the change, so the
// timeline can never disagree with the task.
// The actor is uuid.Nil if no member did it, but GitHub.
func addActivity(ctx context.Context, tx pgx.Tx, taskID, actorID uuid.UUID, c Change) error {
	data := c.Data
	if data == nil {
		data = map[string]string{}
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO activity_events (task_id, actor_id, type, data, link_url)
		VALUES ($1, $2, $3, $4, NULLIF($5, ''))`, taskID, idOrNull(actorID), c.Type, data, c.Link)
	if err != nil {
		return err
	}
	if err := announce(ctx, tx, taskID, actorID, c); err != nil {
		return err
	}
	return notify(ctx, tx, taskID, actorID, c.Notify)
}

func idOrNull(id uuid.UUID) *uuid.UUID {
	if id == uuid.Nil {
		return nil
	}
	return &id
}

// Timeline lists what happened to a task, oldest first.
func (s *Store) Timeline(ctx context.Context, taskID uuid.UUID) ([]Activity, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT e.id, e.type, e.data, e.link_url, e.created_at,
		       e.actor_id, COALESCE(a.name, ''), a.avatar_url,
		       (e.data->>'from_id')::uuid, COALESCE(f.name, ''), f.avatar_url,
		       (e.data->>'to_id')::uuid, COALESCE(t.name, ''), t.avatar_url
		FROM activity_events e
		LEFT JOIN member_cache a ON a.member_id = e.actor_id
		LEFT JOIN member_cache f ON f.member_id = (e.data->>'from_id')::uuid
		LEFT JOIN member_cache t ON t.member_id = (e.data->>'to_id')::uuid
		WHERE e.task_id = $1
		ORDER BY e.created_at, e.id`, taskID)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Activity, error) {
		var activity Activity
		var actorID, fromID, toID *uuid.UUID
		var actor, from, to Person
		err := row.Scan(&activity.ID, &activity.Type, &activity.Data, &activity.LinkURL, &activity.CreatedAt,
			&actorID, &actor.Name, &actor.AvatarURL,
			&fromID, &from.Name, &from.AvatarURL,
			&toID, &to.Name, &to.AvatarURL)
		activity.Actor = personOrNil(actorID, actor)
		activity.FromPerson = personOrNil(fromID, from)
		activity.ToPerson = personOrNil(toID, to)
		// The people are returned as people, so their IDs are not needed twice.
		delete(activity.Data, "from_id")
		delete(activity.Data, "to_id")
		return activity, err
	})
}

func personOrNil(id *uuid.UUID, p Person) *Person {
	if id == nil {
		return nil
	}
	p.ID = *id
	return &p
}

// AddComment saves a comment.
func (s *Store) AddComment(
	ctx context.Context, taskID, authorID uuid.UUID, body, visibility string, mentioned []uuid.UUID,
	notices []Notice,
) (Comment, error) {
	if mentioned == nil {
		mentioned = []uuid.UUID{}
	}
	var id uuid.UUID
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO comments (task_id, author_id, body, visibility, mentioned_ids)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id`, taskID, authorID, body, visibility, mentioned).Scan(&id)
		if err != nil {
			return err
		}
		return notify(ctx, tx, taskID, authorID, notices)
	})
	if err != nil {
		return Comment{}, err
	}
	comments, err := s.comments(ctx, "c.id = $1", id)
	if err != nil {
		return Comment{}, err
	}
	return comments[0], nil
}

// Comments lists a task's comments, oldest first.
func (s *Store) Comments(ctx context.Context, taskID uuid.UUID, withInternal bool) ([]Comment, error) {
	if withInternal {
		return s.comments(ctx, "c.task_id = $1", taskID)
	}
	return s.comments(ctx, "c.task_id = $1 AND c.visibility = 'public'", taskID)
}

// comments runs the query for both functions above. The condition is always
// text from this file, never from a user.
func (s *Store) comments(ctx context.Context, condition string, id uuid.UUID) ([]Comment, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT c.id, c.body, c.visibility, c.created_at,
		       c.author_id, COALESCE(a.name, ''), a.avatar_url, c.mentioned_ids,
		       ARRAY(SELECT COALESCE(m.name, '')
		             FROM unnest(c.mentioned_ids) WITH ORDINALITY AS x (id, position)
		             LEFT JOIN member_cache m ON m.member_id = x.id
		             ORDER BY x.position)
		FROM comments c
		LEFT JOIN member_cache a ON a.member_id = c.author_id
		WHERE `+condition+`
		ORDER BY c.created_at, c.id`, id)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Comment, error) {
		var c Comment
		var mentionedIDs []uuid.UUID
		var mentionedNames []string
		err := row.Scan(&c.ID, &c.Body, &c.Visibility, &c.CreatedAt,
			&c.Author.ID, &c.Author.Name, &c.Author.AvatarURL, &mentionedIDs, &mentionedNames)
		for i, id := range mentionedIDs {
			c.Mentions = append(c.Mentions, Person{ID: id, Name: mentionedNames[i]})
		}
		return c, err
	})
}
