# contracts

Shared Protocol Buffers definitions: the only thing shared between services.
Each service generates its own types from these files; no service imports another's code.

```
proto/forge/
  identity/v1/member.proto            Member, MemberStatus, MemberKind
  identity/v1/identity_service.proto  IdentityService: GetMember, BatchGetMembers, GetSigningKeys, LoginEmail, PATs
  tracker/v1/project.proto            Project, Person, ProjectRole
  tracker/v1/task.proto               Task, TaskState, TaskPriority, TaskType
  tracker/v1/activity.proto           Comment, Activity (the timeline)
  tracker/v1/tracker_service.proto    TrackerService: projects, tasks, search, review, handoff, comments
  events/v1/envelope.proto            EventEnvelope wrapping every RabbitMQ message
  events/v1/member_events.proto       MemberChanged (member.created / updated / deactivated)
```

Coming next: `forge/chat/v1`, and project/task events.

## Commands (run from `contracts/`)

```bash
buf lint        # style and correctness rules
buf format -w   # auto-format the .proto files
buf build       # check everything compiles
```

## Rules

- Packages are versioned (`forge.identity.v1`). A breaking change means a new `v2` package.
- Never reuse or renumber a field. Add new fields with new numbers; `reserved` removed ones.
- Every enum starts with `*_UNSPECIFIED = 0`.
- Each RPC has its own `XxxRequest` / `XxxResponse` messages so they can grow independently.
