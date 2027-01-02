import { Link, Navigate, Route, Routes } from "react-router";

import { Shell } from "./components/Shell.tsx";
import { Loading, Problem } from "./components/small.tsx";
import { Toasts } from "./components/Toasts.tsx";
import { useMe } from "./data.ts";
import { Agents } from "./pages/Agents.tsx";
import { Board } from "./pages/Board.tsx";
import { Chat } from "./pages/Chat.tsx";
import { Inbox } from "./pages/Inbox.tsx";
import { Login } from "./pages/Login.tsx";
import { Members, People } from "./pages/people.tsx";
import { ProjectProgress } from "./pages/Progress.tsx";
import { ProjectSettings } from "./pages/ProjectSettings.tsx";
import { Settings } from "./pages/Settings.tsx";
import { TaskList } from "./pages/TaskList.tsx";
import { TaskPage } from "./pages/TaskPage.tsx";
import { Today } from "./pages/Today.tsx";

export function App() {
  return (
    <>
      <Screens />
      <Toasts />
    </>
  );
}

function Screens() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.error && !me.data) return <Problem error={me.error} retry={me.refetch} />;
  // The address stays the same, so after logging in you see what you asked for.
  if (!me.data) return <Login />;

  return (
    <Routes>
      <Route element={<Shell me={me.data} />}>
        <Route index element={<Today />} />
        <Route path="inbox" element={<Inbox />} />
        <Route path="chat" element={<Chat />} />
        <Route path="chat/:kind/:key" element={<Chat />} />
        <Route path="settings" element={<Navigate replace to="/settings/profile" />} />
        <Route path="settings/:section" element={<Settings />} />
        <Route path="people" element={<People />} />
        <Route path="projects/:project/board" element={<Board />} />
        <Route path="projects/:project/list" element={<TaskList />} />
        <Route path="projects/:project/members" element={<Members />} />
        <Route path="projects/:project/progress" element={<ProjectProgress />} />
        <Route path="projects/:project/agents" element={<Agents />} />
        <Route path="projects/:project/settings" element={<ProjectSettings />} />
        <Route path="tasks/:task" element={<TaskPage />} />
        <Route
          path="*"
          element={
            <div className="empty">
              <p>There is no page at this address.</p>
              <Link to="/">Go to Today</Link>
            </div>
          }
        />
      </Route>
    </Routes>
  );
}
