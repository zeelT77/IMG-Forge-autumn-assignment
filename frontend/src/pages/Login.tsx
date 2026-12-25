import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import { api } from "../api.ts";
import { Sparks } from "../components/Sparks.tsx";
import { forgetEverything } from "../data.ts";

export function Login() {
  const client = useQueryClient();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSending(true);
    setProblem("");
    try {
      const { member } = await api.login(String(form.get("email")), String(form.get("password")));
      forgetEverything(client);
      client.setQueryData(["me"], member);
    } catch (error) {
      setProblem((error as Error).message);
      setSending(false);
    }
  }

  return (
    <main className="login">
      <Sparks />
      <form className="stack" onSubmit={login}>
        <img src="/icon.svg" alt="" width="40" height="40" />
        <h1>Log in to IMG Forge</h1>
        <label>
          Email
          <input name="email" type="email" required autoFocus autoComplete="username" />
        </label>
        <label>
          Password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className="button primary" disabled={sending}>
          {sending ? "Logging in…" : "Log in"}
        </button>
      </form>
    </main>
  );
}
