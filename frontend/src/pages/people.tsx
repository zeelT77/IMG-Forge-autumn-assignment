// The members of a project, and everyone in Forge.

import { type FormEvent } from "react";
import { Link, useOutletContext, useParams } from "react-router";

import { api, type Me, type MemberStatus, type Role } from "../api.ts";
import { PersonName } from "../components/PersonCard.tsx";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { ConfirmButton, Loading, PageBar, Problem } from "../components/small.tsx";
import { useAction, useDirectory, useEveryone, useMembers, useProjects } from "../data.ts";
import { ROLES } from "../rules.ts";

export function Members() {
  const project = useParams().project!;
  const me = useOutletContext<Me>();
  const members = useMembers(project);
  const lead = useProjects().data?.find((p) => p.key === project)?.lead;
  const action = useAction();
  if (members.error && !members.data) return <Problem error={members.error} retry={members.refetch} />;

  return (
    <>
      <ProjectHeader project={project} page="Members" canCreate={false} />
      {me.isAdmin && <AddMember project={project} />}
      {!members.data ? (
        <Loading />
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Tasks</th>
              </tr>
            </thead>
            <tbody>
              {members.data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <PersonName person={m} />
                  </td>
                  <td>
                    {m.roles.map((role) => (
                      <span key={role} className="role">
                        {role === "mentor" && m.id === lead?.id ? "Mentor, lead" : ROLES[role]}
                        {me.isAdmin && !(role === "mentor" && m.id === lead?.id) && (
                          <ConfirmButton
                            label="Remove"
                            sure={`Yes, ${m.name} is no longer a ${role}`}
                            onConfirm={() =>
                              action.mutate({
                                run: () => api.removeMember(project, m.id, role),
                                refresh: [["members", project], ["tasks", project]],
                                done: "Role removed",
                              })
                            }
                          />
                        )}
                      </span>
                    ))}
                  </td>
                  <td>
                    {m.roles.includes("developer") && (
                      <Link className="plain" to={`/projects/${project}/list?assignee=${m.id}`}>
                        Show tasks
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function AddMember({ project }: { project: string }) {
  const people = useDirectory().data?.filter((m) => m.status === "active") ?? [];
  const action = useAction();

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const person = people.find((m) => m.id === data.get("member"));
    const role = data.get("role") as Role;
    if (!person) return;
    action.mutate(
      {
        run: () => api.addMember(project, person.id, role),
        refresh: [["members", project]],
        done: `${person.name} is now a ${role}`,
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <form className="inline-form" onSubmit={add}>
      <h2>Add someone</h2>
      <select name="member" aria-label="Person" required defaultValue="">
        <option value="" disabled>
          Choose a person
        </option>
        {people.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <select name="role" aria-label="Role" defaultValue="developer">
        <option value="developer">Developer</option>
        <option value="mentor">Mentor</option>
      </select>
      <button type="submit" className="button" disabled={action.isPending}>
        Add
      </button>
    </form>
  );
}

const STATUS: Record<MemberStatus, string> = { active: "Active", graduated: "Graduated", deactivated: "Deactivated" };

/** Only admins get here. Identity checks that too. */
export function People() {
  const me = useOutletContext<Me>();
  const people = useEveryone();
  const action = useAction();
  if (people.error && !people.data) return <Problem error={people.error} retry={people.refetch} />;

  const set = (id: string, name: string, status: MemberStatus) =>
    action.mutate({
      run: () => api.setStatus(id, status),
      refresh: [["directory"], ["members"], ["tasks"]],
      done: `${name}: ${STATUS[status].toLowerCase()}`,
    });
  return (
    <>
      <PageBar title="People" />
      {!people.data ? (
        <Loading />
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {people.data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <PersonName person={m} /> {m.isAdmin && <small>Admin</small>} {m.isBot && <small>AI agents</small>}
                  </td>
                  <td>{STATUS[m.status]}</td>
                  <td>
                    {m.id === me.id ? (
                      <span className="quiet">This is you</span>
                    ) : m.status === "active" ? (
                      <span className="role">
                        {!m.isBot && (
                          <ConfirmButton
                            label="Graduated"
                            sure="Yes, they have graduated"
                            onConfirm={() => set(m.id, m.name, "graduated")}
                          />
                        )}
                        <ConfirmButton
                          label="Deactivate"
                          sure={m.isBot ? "Yes, switch all AI agents off" : "Yes, stop them logging in"}
                          onConfirm={() => set(m.id, m.name, "deactivated")}
                        />
                      </span>
                    ) : (
                      <button type="button" className="link" onClick={() => set(m.id, m.name, "active")}>
                        Make active again
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            People who graduated or were deactivated cannot log in. Their open tasks stay, marked “Has left”, until a
            mentor hands them to someone else.
          </p>
        </div>
      )}
    </>
  );
}
