# Frontend

The IMG Forge website: React and TypeScript, built with Vite. It talks only to the [gateway](../gateway/README.md).

## Run it

Start Docker (Postgres and RabbitMQ), Identity, Tracker and the gateway first. Then, in this folder:

```
npm ci
npm run dev
```

Open http://127.0.0.1:5173 and log in with a sample account (see the [Identity README](../identity/README.md)).

`npm ci` is needed only the first time and after `package-lock.json` changes.

## Check it

| Command | What it does |
|---|---|
| `npm run check` | Looks for type errors |
| `npm test` | Runs the tests with a pretend gateway, so no other service is needed |
| `npm run build` | Makes the files for deployment in `dist/` |

## Screens

| Screen | What it is for |
|---|---|
| Today | What to do now, with the next step for each task. The bar on the right has the calendar: due dates and milestones of all your projects, and your reminders |
| Inbox | Handoffs, comments, mentions and decisions about your tasks |
| Board, Task list | A project's tasks, with filters that stay in the address |
| Task | Everything about one task, and the buttons you may use |
| Members | Who is in a project. Admins add and remove people here |
| Progress | A project's milestones, and what was finished lately |
| Project settings | Labels and milestones (mentors), the project itself (admins) |
| Top bar | Search, the inbox (the bell), and the menu under your photo |
| Settings | Your profile, appearance, access tokens and password, each on its own page |
| People | Everyone in Forge (admins) |

## Where things are

| File | What it does |
|---|---|
| `src/api.ts` | Every request to the gateway, and the shape of every answer |
| `src/data.ts` | Keeps answers in memory and asks again every few seconds |
| `src/rules.ts` | Who sees which button, dates, branch names, and how things are worded |
| `src/shortcuts.ts` | Keyboard shortcuts |
| `src/prefs.ts` | What this browser remembers: the theme, the color and unfinished comments |
| `src/motion.ts` | Cards that glide to their new place. The other movement is at the end of `styles.css` |
| `src/pages/` | The screens |
| `src/components/` | Parts that the screens share |

## Good to know

- Hiding a button is only a convenience. Tracker checks every permission itself.
- The login is in an httpOnly cookie, so the code in this folder can never read it.
- Vite sends `/api` to the gateway on port 8080, so the browser sees one address. A deployment must do the same.
- Every change sends the version of the task that was on the screen. If someone else changed the task first, the change is refused and nothing is lost.
- Text sizes follow the `font-size` at the top of `src/styles.css`. Change that one number to make all text bigger or smaller.
- Pointing at a photo or a name shows a card about the person (`src/components/PersonCard.tsx`). It lists only projects that you may see too.
- All colors are at the top of `src/styles.css`: a set for each choice in Appearance, one color for each state, and eight for people and projects.
- Reminders are private and saved in Tracker. When the time comes they pop up on any page (`src/components/ReminderAlerts.tsx`), but only while Forge is open in a browser. If it was closed, they pop up when you open it.
- People who switched off animations on their computer get none.
- Tracker already counts points, levels and badges (`GET /api/me/progress`), but no screen shows them yet.
- Unfinished comments stay in this browser until they are sent, or until you log out.

## Keyboard

Press `?` anywhere to see all shortcuts. The most useful ones:

| Key | What it does |
|---|---|
| `Ctrl K` | Search, jump to a task, or do something |
| `g` then `t`, `i`, `b` or `l` | Go to Today, the inbox, the board or the list |
| `r` | New reminder |
| `j`, `k` | Next or previous task |
| `c` | New task (mentors) |
| `m` | Only my tasks, on the board, the list and the calendar |
| `y` | Copy the branch name of a task |
| `Ctrl Enter` | Send |
