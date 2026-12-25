// Your own settings, one section at a time.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import { Link, Navigate, NavLink, useOutletContext, useParams } from "react-router";

import { api, type Me } from "../api.ts";
import { Icon, type IconName } from "../components/icons.tsx";
import { GitHubLink } from "../components/PersonCard.tsx";
import { Avatar, ConfirmButton, copy, Loading } from "../components/small.tsx";
import { toast } from "../components/Toasts.tsx";
import { useAction, useMembers, useProjects } from "../data.ts";
import { type Accent, setLook, type Theme, useLook } from "../prefs.ts";
import { roleNames, toneOf, when } from "../rules.ts";

const MCP_ADDRESS = "http://127.0.0.1:8000/mcp";

const SECTIONS: Record<string, { name: string; icon: IconName; Content: (props: { me: Me }) => ReactNode }> = {
  profile: { name: "Profile", icon: "person", Content: Profile },
  appearance: { name: "Appearance", icon: "sun", Content: Appearance },
  tokens: { name: "Access tokens", icon: "key", Content: Tokens },
  password: { name: "Password", icon: "lock", Content: Password },
};

export function Settings() {
  const me = useOutletContext<Me>();
  const section = SECTIONS[useParams().section ?? ""];
  if (!section) return <Navigate replace to="/settings/profile" />;
  const { Content } = section;
  return (
    <div className="page settings-page">
      <header className="who">
        <Avatar large person={{ id: me.id, name: me.name ?? "You", avatarUrl: me.avatarUrl }} />
        <div>
          <h1>{me.name ?? "You"}</h1>
          <p className="quiet">
            {me.isAdmin ? "Admin of IMG Forge" : "Member of IMG Forge"}
            {me.githubUsername && (
              <>
                , <GitHubLink name={me.githubUsername} />
              </>
            )}
          </p>
          {me.bio && <p>{me.bio}</p>}
        </div>
      </header>
      <nav className="sections" aria-label="Settings">
        {Object.entries(SECTIONS).map(([path, { name, icon }]) => (
          <NavLink key={path} to={`/settings/${path}`}>
            <Icon name={icon} /> {name}
          </NavLink>
        ))}
      </nav>
      <div key={section.name} className="section">
        <Content me={me} />
      </div>
    </div>
  );
}

function Profile({ me }: { me: Me }) {
  // Without Identity we don't know what is saved, and must not save over it.
  if (me.name === null) return <p className="panel">Your profile can't be loaded right now. Try again in a minute.</p>;
  return (
    <>
      <ProfileForm me={me} />
      <Projects me={me} />
    </>
  );
}

const MAX_BIO = 160; // Identity checks it too

function ProfileForm({ me }: { me: Me }) {
  const client = useQueryClient();
  const action = useAction();
  const [name, setName] = useState(me.name ?? "");
  const [avatarUrl, setAvatarUrl] = useState(me.avatarUrl ?? "");
  const [bio, setBio] = useState(me.bio);
  const [githubUsername, setGithubUsername] = useState(me.githubUsername ?? "");
  const changed =
    name.trim() !== me.name ||
    avatarUrl.trim() !== (me.avatarUrl ?? "") ||
    bio.trim() !== me.bio ||
    githubUsername.trim().replace("@", "") !== (me.githubUsername ?? "");

  function save(event: FormEvent) {
    event.preventDefault();
    action.mutate(
      {
        run: () => api.updateMe({ name, avatarUrl, bio, githubUsername }),
        // The other screens show a copy of the name, which follows a moment later.
        refresh: [["members"], ["person"], ["directory"], ["task"], ["tasks"]],
        done: "Profile saved",
      },
      { onSuccess: (saved: Me) => client.setQueryData(["me"], saved) },
    );
  }

  return (
      <section className="panel">
        <h2>Profile</h2>
        <p className="quiet">Others see this when they point at your name.</p>
        <form className="photo-row" onSubmit={save}>
          <div className="photo">
            <Avatar large person={{ id: me.id, name: name || "?", avatarUrl: avatarUrl.trim() || null }} />
            <small>{changed ? "Not saved yet" : "Your photo"}</small>
          </div>
          <div className="stack">
            <label>
              Name
              <input value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
            </label>
            <label>
              About you
              <textarea
                rows={2}
                value={bio}
                maxLength={MAX_BIO}
                placeholder="Second year, likes Go and good error messages"
                onChange={(event) => setBio(event.target.value)}
              />
              <small>
                {bio.length} of {MAX_BIO} letters
              </small>
            </label>
            <label>
              GitHub username
              <input
                value={githubUsername}
                maxLength={40}
                autoCapitalize="off"
                autoComplete="off"
                spellCheck={false}
                pattern="\s*@?[A-Za-z0-9](-?[A-Za-z0-9])*\s*"
                title="Only the name, without https://github.com/"
                onChange={(event) => setGithubUsername(event.target.value)}
              />
            </label>
            <label>
              Photo address
              <input
                type="url"
                value={avatarUrl}
                placeholder="https://github.com/your-name.png"
                pattern="https://.*"
                title="An address that starts with https://"
                onChange={(event) => setAvatarUrl(event.target.value)}
              />
              <small>Any picture on the web. Your GitHub photo is at https://github.com/your-name.png</small>
            </label>
            <div className="actions">
              <button type="submit" className="button primary" disabled={!changed || action.isPending}>
                Save profile
              </button>
            </div>
          </div>
        </form>
      </section>
  );
}

function Projects({ me }: { me: Me }) {
  const projects = useProjects().data ?? [];
  return (
    <section className="panel">
      <h2>Your projects</h2>
      {me.isAdmin && <p className="quiet">You are an admin, so you can manage every project.</p>}
      {projects.length ? (
        <ul className="roles">
          {projects.map((p) => (
            <li key={p.key}>
              <Link to={`/projects/${p.key}/board`}>
                <span className={`project-key ${toneOf(p.key)}`}>{p.key}</span>
                <strong>{p.name}</strong>
                <Role me={me} project={p.key} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">You are not in a project yet.</p>
      )}
    </section>
  );
}

function Role({ me, project }: { me: Me; project: string }) {
  const roles = useMembers(project).data?.find((m) => m.id === me.id)?.roles ?? [];
  return <span className="quiet">{roleNames(roles)}</span>;
}

const THEMES: Record<Theme, [name: string, hint: string]> = {
  light: ["Light", "Bright, for daytime"],
  dark: ["Dark", "Easier on the eyes at night"],
  system: ["Same as my computer", "Changes when your computer does"],
};

const ACCENTS: Record<Accent, string> = { teal: "Teal", blue: "Blue", purple: "Purple", orange: "Orange" };

function Appearance() {
  const { theme, accent } = useLook();
  return (
    <section className="panel">
      <h2>Appearance</h2>
      <p className="quiet">Choose how Forge looks in this browser.</p>
      <fieldset className="themes">
        <legend className="sr">Theme</legend>
        {(Object.keys(THEMES) as Theme[]).map((t) => (
          <label key={t} className={theme === t ? "theme chosen" : "theme"}>
            <span className={`preview ${t}`} aria-hidden="true">
              <i />
              <i />
            </span>
            <span className="theme-name">
              <input type="radio" name="theme" checked={theme === t} onChange={() => setLook({ theme: t })} />
              <span>
                {THEMES[t][0]}
                <small>{THEMES[t][1]}</small>
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="accents">
        <legend>Color of buttons and links</legend>
        {(Object.keys(ACCENTS) as Accent[]).map((a) => (
          // data-accent gives each choice its own color.
          <label key={a} data-accent={a} className={accent === a ? "accent chosen" : "accent"}>
            <input type="radio" name="accent" checked={accent === a} onChange={() => setLook({ accent: a })} />
            {ACCENTS[a]}
          </label>
        ))}
      </fieldset>
    </section>
  );
}

function Tokens() {
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: api.tokens });
  const action = useAction();
  const [secret, setSecret] = useState("");

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const scopes = data.getAll("scope").map(String);
    if (!scopes.length) {
      toast("Choose what the token may do.", "problem");
      return;
    }
    const token = { name: String(data.get("name")).trim(), scopes, expiresInDays: Number(data.get("days")) };
    action.mutate(
      { run: () => api.createToken(token), refresh: [["tokens"]] },
      {
        onSuccess: (created: { secret: string }) => {
          setSecret(created.secret);
          form.reset();
        },
      },
    );
  }

  const command = `claude mcp add --transport http forge ${MCP_ADDRESS} --header "Authorization: Bearer ${secret}"`;
  return (
    <>
      <section className="panel stack">
        <h2>Access tokens</h2>
        <p className="quiet">
          A token lets a program such as Claude Code work in Forge as you. It can never approve a task. Treat it like a
          password.
        </p>
        {secret && (
          <div className="secret" role="status">
            <strong>Copy your new token now. Forge will not show it again.</strong>
            <code>{secret}</code>
            <div className="actions">
              <button type="button" className="button" onClick={() => copy(secret, "Token")}>
                Copy token
              </button>
              <button type="button" className="button" onClick={() => copy(command, "Command")}>
                Copy the Claude Code command
              </button>
              <button type="button" className="button" onClick={() => setSecret("")}>
                Done
              </button>
            </div>
          </div>
        )}
        {tokens.error ? (
          <p className="problem">{tokens.error.message}</p>
        ) : !tokens.data ? (
          <Loading />
        ) : tokens.data.length === 0 ? (
          <p>You have no tokens yet.</p>
        ) : (
          <ul className="list">
            {tokens.data.map((t) => (
              <li key={t.id}>
                <div>
                  <strong>{t.name}</strong>
                  <small>
                    {t.scopes.includes("tasks:write") ? "Can read and change tasks" : "Can only read tasks"}. Works
                    until {when(t.expiresAt)}. {t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : "Never used"}.
                  </small>
                </div>
                <ConfirmButton
                  label="Cancel"
                  sure="Yes, stop it working"
                  onConfirm={() =>
                    action.mutate({ run: () => api.revokeToken(t.id), refresh: [["tokens"]], done: "Token cancelled" })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <h2>New token</h2>
        <form className="stack" onSubmit={create}>
          <div className="row">
            <label>
              Name
              <input name="name" required autoComplete="off" placeholder="Claude Code on my laptop" />
            </label>
            <label>
              Works for
              <select name="days" defaultValue="30">
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
              </select>
            </label>
          </div>
          <fieldset className="choices">
            <legend>It may</legend>
            <label>
              <input type="checkbox" name="scope" value="tasks:read" defaultChecked /> Read projects and tasks
            </label>
            <label>
              <input type="checkbox" name="scope" value="tasks:write" /> Create, change and hand off tasks
            </label>
          </fieldset>
          <div className="actions">
            <button type="submit" className="button primary" disabled={action.isPending}>
              Create token
            </button>
          </div>
        </form>
      </section>
    </>
  );
}

function Password() {
  const action = useAction();
  const [problem, setProblem] = useState("");

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("new"));
    if (next !== data.get("again")) {
      setProblem("The two new passwords are different.");
      return;
    }
    setProblem("");
    action.mutate(
      { run: () => api.changePassword(String(data.get("current")), next), refresh: [], done: "Password changed" },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <section className="panel">
      <h2>Password</h2>
      <p className="quiet">Use at least 8 characters, and a password that you don't use anywhere else.</p>
      <form className="stack" onSubmit={save}>
        <label>
          Current password
          <input type="password" name="current" required autoComplete="current-password" />
        </label>
        <div className="row">
          <label>
            New password
            <input type="password" name="new" required minLength={8} autoComplete="new-password" />
          </label>
          <label>
            New password again
            <input type="password" name="again" required minLength={8} autoComplete="new-password" />
          </label>
        </div>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="button primary" disabled={action.isPending}>
            Change password
          </button>
        </div>
      </form>
    </section>
  );
}
